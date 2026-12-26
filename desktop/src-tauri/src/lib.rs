use std::str::FromStr;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

mod gaming_mode;
mod native_capture;
mod tray;
mod voice_overlay;
mod windows_prefs;

fn normalize_shortcut(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mapped = trimmed
        .split('+')
        .map(|part| match part.trim() {
            "ControlLeft" | "ControlRight" => "Control",
            "ShiftLeft" | "ShiftRight" => "Shift",
            "AltLeft" | "AltRight" => "Alt",
            "MetaLeft" | "MetaRight" => "Super",
            other => other,
        })
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("+");

    if mapped.is_empty() {
        None
    } else {
        Some(mapped)
    }
}

fn parse_optional_shortcut(
    raw: Option<String>,
    label: &str,
) -> Result<Option<(String, Shortcut)>, String> {
    let Some(raw_str) = raw else {
        return Ok(None);
    };
    let Some(normalized) = normalize_shortcut(&raw_str) else {
        return Ok(None);
    };
    let parsed = Shortcut::from_str(&normalized).map_err(|err| {
        format!("Phím tắt {label} không hợp lệ ('{normalized}'): {err}")
    })?;
    Ok(Some((normalized, parsed)))
}

#[cfg(target_os = "windows")]
struct ShareBarEnumContext {
    zephord_pids: std::collections::HashSet<u32>,
    hidden_any: bool,
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn enum_share_bar_callback(
    hwnd: windows_sys::Win32::Foundation::HWND,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::BOOL {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
        ShowWindow, SW_HIDE,
    };

    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }

    let ctx_ptr = lparam as *mut ShareBarEnumContext;
    if ctx_ptr.is_null() {
        return 0;
    }
    let ctx = &mut *ctx_ptr;

    let mut pid: u32 = 0;
    let _ = GetWindowThreadProcessId(hwnd, &mut pid);
    if !ctx.zephord_pids.contains(&pid) {
        return 1;
    }

    let mut title_buf = [0u16; 512];
    let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
    if title_len <= 0 {
        return 1;
    }

    let title = String::from_utf16_lossy(&title_buf[..title_len as usize]);
    let title_lower = title.to_lowercase();
    let is_share_bar_title = title_lower.contains("is sharing your screen")
        || title_lower.contains("is sharing a window")
        || title_lower.contains("sharing your screen");
    if !is_share_bar_title || title_lower.contains("zephord") {
        return 1;
    }

    let mut class_buf = [0u16; 256];
    let class_len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
    if class_len > 0 {
        let class_name = String::from_utf16_lossy(&class_buf[..class_len as usize]);
        if class_name == "Shell_TrayWnd" {
            return 1;
        }
    }

    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if GetWindowRect(hwnd, &mut rect) == 0 {
        return 1;
    }
    let height = rect.bottom - rect.top;
    if height <= 0 || height >= 120 {
        return 1;
    }

    ShowWindow(hwnd, SW_HIDE);
    ctx.hidden_any = true;
    1
}

#[tauri::command]
fn hide_screen_share_bar() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::LPARAM;
        use windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows;

        let mut ctx = ShareBarEnumContext {
            zephord_pids: gaming_mode::get_zephord_tree_pids(),
            hidden_any: false,
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_share_bar_callback),
                (&mut ctx as *mut ShareBarEnumContext) as LPARAM,
            );
        }
        ctx.hidden_any
    }

    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
fn update_global_shortcuts(
    app: AppHandle,
    ptt_key: Option<String>,
    mute_key: Option<String>,
    deafen_key: Option<String>,
) -> Result<(), String> {
    let parsed_ptt = parse_optional_shortcut(ptt_key, "Push-to-Talk")?;
    let parsed_mute = parse_optional_shortcut(mute_key, "Bật/Tắt Mic")?;
    let parsed_deafen = parse_optional_shortcut(deafen_key, "Tắt/Mở Loa")?;

    let active_list: Vec<(&str, &Shortcut)> = [
        parsed_ptt.as_ref().map(|(_, s)| ("Push-to-Talk", s)),
        parsed_mute.as_ref().map(|(_, s)| ("Bật/Tắt Mic", s)),
        parsed_deafen.as_ref().map(|(_, s)| ("Tắt/Mở Loa", s)),
    ]
    .into_iter()
    .flatten()
    .collect();

    for i in 0..active_list.len() {
        for j in (i + 1)..active_list.len() {
            if active_list[i].1 == active_list[j].1 {
                return Err("Các phím tắt không được trùng nhau.".to_string());
            }
        }
    }

    let manager = app.global_shortcut();
    manager
        .unregister_all()
        .map_err(|err| format!("Không thể hủy phím tắt cũ: {err}"))?;

    if let Some((label, shortcut)) = parsed_ptt {
        manager
            .on_shortcut(shortcut, |app, _sc, event| match event.state() {
                ShortcutState::Pressed => {
                    let _ = app.emit("global-ptt-state", true);
                }
                ShortcutState::Released => {
                    let _ = app.emit("global-ptt-state", false);
                }
            })
            .map_err(|err| {
                format!(
                    "Không thể đăng ký phím tắt Push-to-Talk '{label}': {err}. Có thể phím này đang được ứng dụng khác sử dụng."
                )
            })?;
    }

    if let Some((label, shortcut)) = parsed_mute {
        manager
            .on_shortcut(shortcut, |app, _sc, event| {
                if event.state() == ShortcutState::Pressed {
                    let _ = app.emit("global-toggle-mute", ());
                }
            })
            .map_err(|err| {
                format!(
                    "Không thể đăng ký phím tắt Bật/Tắt Mic '{label}': {err}. Có thể phím này đang được ứng dụng khác sử dụng."
                )
            })?;
    }

    if let Some((label, shortcut)) = parsed_deafen {
        manager
            .on_shortcut(shortcut, |app, _sc, event| {
                if event.state() == ShortcutState::Pressed {
                    let _ = app.emit("global-toggle-deafen", ());
                }
            })
            .map_err(|err| {
                format!(
                    "Không thể đăng ký phím tắt Tắt/Mở Loa '{label}': {err}. Có thể phím này đang được ứng dụng khác sử dụng."
                )
            })?;
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|arg| arg == "--autostart") {
                return;
            }
            tray::show_main_window(app);
        }))
        .manage(windows_prefs::WindowsPrefsState::default())
        .manage(tray::TrayState::default())
        .manage(gaming_mode::GamingModeState::default())
        .manage(voice_overlay::VoiceOverlayState::default())
        .manage(native_capture::publisher::NativeCaptureState::default())
        .manage(native_capture::audio::ProcessLoopbackState::default())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let loaded_prefs = windows_prefs::load_prefs_from_disk(app.handle());
            if let Ok(mut guard) = app.state::<windows_prefs::WindowsPrefsState>().0.write() {
                *guard = loaded_prefs.clone();
            }

            let launched_by_autostart = std::env::args().any(|arg| arg == "--autostart");
            if !launched_by_autostart || !loaded_prefs.start_minimized {
                if let Some(main_window) = app.get_webview_window("main") {
                    let _ = main_window.show();
                    let _ = main_window.set_focus();
                }
            } else {
                // Khởi động ẩn: chỉ hạ mức RAM WebView2 về LOW, bỏ qua ép trim ngay lúc mới khởi tạo
                gaming_mode::sync_webview_memory_mode(app.handle());
            }

            tray::init_tray(app)?;

            #[cfg(target_os = "windows")]
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.with_webview(|webview| unsafe {
                    if let Ok(core) = webview.controller().CoreWebView2() {
                        if let Ok(settings) = core.Settings() {
                            let _ = settings.SetAreDefaultContextMenusEnabled(false);
                            #[cfg(not(debug_assertions))]
                            {
                                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                                use windows_core::Interface;
                                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                                    let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                                }
                            }
                        }
                    }
                });
            }

            gaming_mode::start_gaming_mode_monitor(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                let close_to_tray = window
                    .state::<windows_prefs::WindowsPrefsState>()
                    .0
                    .read()
                    .map(|p| p.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("window-hidden-to-tray", ());
                    gaming_mode::apply_tray_hidden_memory_mode(window.app_handle().clone());
                } else {
                    voice_overlay::destroy_overlay_window(window.app_handle());
                    if let Some(loopback_state) =
                        window.try_state::<native_capture::audio::ProcessLoopbackState>()
                    {
                        native_capture::audio::stop_process_loopback_sync(&loopback_state);
                    }
                }
            }
            WindowEvent::Focused(true) if window.label() == "main" => {
                gaming_mode::sync_webview_memory_mode(window.app_handle());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            update_global_shortcuts,
            hide_screen_share_bar,
            voice_overlay::sync_voice_overlay,
            voice_overlay::get_voice_overlay_payload,
            voice_overlay::close_voice_overlay,
            tray::update_tray_state,
            windows_prefs::get_windows_prefs,
            windows_prefs::update_windows_prefs,
            gaming_mode::get_gaming_mode_status,
            gaming_mode::update_gaming_mode_config,
            gaming_mode::list_running_user_apps,
            gaming_mode::trigger_ram_trim_now,
            native_capture::sources::list_capture_sources,
            native_capture::sources::list_capture_sources_fast,
            native_capture::sources::capture_source_thumbnails,
            native_capture::publisher::start_native_screen_share,
            native_capture::publisher::stop_native_screen_share,
            native_capture::audio::check_process_loopback_support,
            native_capture::audio::start_process_loopback_capture,
            native_capture::audio::stop_process_loopback_capture
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                voice_overlay::destroy_overlay_window(app_handle);
                if let Some(loopback_state) =
                    app_handle.try_state::<native_capture::audio::ProcessLoopbackState>()
                {
                    native_capture::audio::stop_process_loopback_sync(&loopback_state);
                }
                let capture_state = app_handle
                    .state::<native_capture::publisher::NativeCaptureState>()
                    .0
                    .clone();
                let _ = tauri::async_runtime::block_on(async move {
                    tokio::time::timeout(
                        std::time::Duration::from_secs(2),
                        native_capture::publisher::stop_session(&capture_state),
                    )
                    .await
                });
            }
        });
}
