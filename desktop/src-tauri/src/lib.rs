use std::{
    str::FromStr,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

mod gaming_mode;
mod native_capture;

struct AppSettingsState {
    minimize_to_tray: AtomicBool,
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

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

#[tauri::command]
fn set_minimize_to_tray(state: State<'_, AppSettingsState>, enabled: bool) {
    state.minimize_to_tray.store(enabled, Ordering::Relaxed);
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn enum_share_bar_callback(
    hwnd: windows_sys::Win32::Foundation::HWND,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::BOOL {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowRect, GetWindowTextW, IsWindowVisible, ShowWindow, SW_HIDE,
    };

    if IsWindowVisible(hwnd) == 0 {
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
    let hidden_ptr = lparam as *mut bool;
    if !hidden_ptr.is_null() {
        *hidden_ptr = true;
    }
    1
}

#[tauri::command]
fn hide_screen_share_bar() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::LPARAM;
        use windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows;

        let mut hidden_any = false;
        unsafe {
            let _ = EnumWindows(
                Some(enum_share_bar_callback),
                (&mut hidden_any as *mut bool) as LPARAM,
            );
        }
        return hidden_any;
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
        .manage(AppSettingsState {
            minimize_to_tray: AtomicBool::new(true),
        })
        .manage(gaming_mode::GamingModeState::default())
        .manage(native_capture::publisher::NativeCaptureState::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let open_item = MenuItem::with_id(app, "tray_open", "Mở Zephord", true, None::<&str>)?;
            let mute_item =
                MenuItem::with_id(app, "tray_mute", "Bật / Tắt Mic", true, None::<&str>)?;
            let deafen_item =
                MenuItem::with_id(app, "tray_deafen", "Tắt / Mở Loa", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "tray_quit", "Thoát hẳn Zephord", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[&open_item, &mute_item, &deafen_item, &separator, &quit_item],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("zephord-tray")
                .tooltip("Zephord")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_open" => show_main_window(app),
                    "tray_mute" => {
                        let _ = app.emit("tray-toggle-mute", ());
                    }
                    "tray_deafen" => {
                        let _ = app.emit("tray-toggle-deafen", ());
                    }
                    "tray_quit" => {
                        let capture_state = app
                            .state::<native_capture::publisher::NativeCaptureState>()
                            .0
                            .clone();
                        tauri::async_runtime::block_on(
                            native_capture::publisher::stop_session(&capture_state),
                        );
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            tray_builder.build(app)?;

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
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let minimize = window
                        .state::<AppSettingsState>()
                        .minimize_to_tray
                        .load(Ordering::Relaxed);
                    if minimize {
                        api.prevent_close();
                        let _ = window.hide();
                        let _ = window.app_handle().emit("window-hidden-to-tray", ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_minimize_to_tray,
            update_global_shortcuts,
            hide_screen_share_bar,
            gaming_mode::get_gaming_mode_status,
            gaming_mode::update_gaming_mode_config,
            gaming_mode::list_running_user_apps,
            gaming_mode::trigger_ram_trim_now,
            native_capture::sources::list_capture_sources,
            native_capture::sources::list_capture_sources_fast,
            native_capture::sources::capture_source_thumbnails,
            native_capture::publisher::start_native_screen_share,
            native_capture::publisher::stop_native_screen_share
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let capture_state = app_handle
                    .state::<native_capture::publisher::NativeCaptureState>()
                    .0
                    .clone();
                tauri::async_runtime::block_on(
                    native_capture::publisher::stop_session(&capture_state),
                );
            }
        });
}
