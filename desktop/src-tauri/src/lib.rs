use std::{
    str::FromStr,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    window::Color,
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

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

fn close_voice_overlay_if_open(app: &AppHandle) {
    if let Some(overlay) = app.get_webview_window("voice-overlay") {
        let _ = overlay.hide();
        if overlay.destroy().is_err() {
            let _ = overlay.close();
        }
    }
    let _ = app.emit("voice-overlay-closed", ());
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

#[tauri::command]
fn is_voice_overlay_open(app: AppHandle) -> bool {
    app.get_webview_window("voice-overlay").is_some()
}

#[tauri::command]
fn close_voice_overlay(app: AppHandle) -> Result<(), String> {
    close_voice_overlay_if_open(&app);
    Ok(())
}

#[tauri::command]
fn toggle_voice_overlay(app: AppHandle, open: bool) -> Result<bool, String> {
    if !open {
        close_voice_overlay_if_open(&app);
        return Ok(false);
    }

    if let Some(overlay) = app.get_webview_window("voice-overlay") {
        let _ = overlay.show();
        let _ = overlay.set_always_on_top(true);
        return Ok(true);
    }

    let mut builder = WebviewWindowBuilder::new(&app, "voice-overlay", WebviewUrl::default())
        .title("Zephord Voice Overlay")
        .initialization_script("window.__ZEPHORD_OVERLAY__ = true;")
        .background_color(Color(18, 19, 22, 255))
        .inner_size(270.0, 200.0)
        .min_inner_size(220.0, 140.0)
        .max_inner_size(420.0, 460.0)
        .resizable(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false);

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    builder
        .build()
        .map_err(|err| format!("Không thể mở Mini Voice Overlay: {err}"))?;

    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppSettingsState {
            minimize_to_tray: AtomicBool::new(true),
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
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
                        close_voice_overlay_if_open(app);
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
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                let minimize = window
                    .state::<AppSettingsState>()
                    .minimize_to_tray
                    .load(Ordering::Relaxed);
                if minimize {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("window-hidden-to-tray", ());
                } else {
                    close_voice_overlay_if_open(window.app_handle());
                }
            }
            WindowEvent::Destroyed if window.label() == "voice-overlay" => {
                let _ = window.app_handle().emit("voice-overlay-closed", ());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            set_minimize_to_tray,
            update_global_shortcuts,
            toggle_voice_overlay,
            close_voice_overlay,
            is_voice_overlay_open
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
