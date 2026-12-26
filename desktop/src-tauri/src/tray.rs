use std::sync::Mutex;

use serde::Deserialize;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};

use crate::{gaming_mode, native_capture};

const TRAY_ID: &str = "zephord-tray";
const ID_OPEN: &str = "tray_open";
const ID_MUTE: &str = "tray_mute";
const ID_DEAFEN: &str = "tray_deafen";
const ID_STATUS_SUBMENU: &str = "tray_status_submenu";
const ID_STATUS_ONLINE: &str = "tray_status_online";
const ID_STATUS_IDLE: &str = "tray_status_idle";
const ID_STATUS_DND: &str = "tray_status_dnd";
const ID_STATUS_INVISIBLE: &str = "tray_status_invisible";
const ID_QUIT: &str = "tray_quit";

#[derive(Debug, Clone, Deserialize)]
pub struct TrayStateUpdate {
    pub unread_count: u32,
    pub is_in_voice: bool,
    pub is_muted: bool,
    pub is_deafened: bool,
    pub user_status: String,
    pub voice_label: Option<String>,
}

struct TrayHandles {
    tray: TrayIcon,
    base_icon: Option<Image<'static>>,
    badge_icon: Option<Image<'static>>,
    mute_item: MenuItem<tauri::Wry>,
    deafen_item: MenuItem<tauri::Wry>,
    status_online: CheckMenuItem<tauri::Wry>,
    status_idle: CheckMenuItem<tauri::Wry>,
    status_dnd: CheckMenuItem<tauri::Wry>,
    status_invisible: CheckMenuItem<tauri::Wry>,
    has_unread_badge: bool,
}

#[derive(Default)]
pub struct TrayState(Mutex<Option<TrayHandles>>);

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    gaming_mode::restore_tray_memory_mode(app.clone());
}

fn blend_pixel(rgba: &mut [u8], idx: usize, r: u8, g: u8, b: u8, alpha: f32) {
    let a = alpha.clamp(0.0, 1.0);
    if a <= 0.0 {
        return;
    }
    let dst_r = rgba[idx] as f32;
    let dst_g = rgba[idx + 1] as f32;
    let dst_b = rgba[idx + 2] as f32;
    let dst_a = rgba[idx + 3] as f32 / 255.0;

    let out_a = a + dst_a * (1.0 - a);
    if out_a <= 0.0001 {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        return;
    }

    let out_r = (r as f32 * a + dst_r * dst_a * (1.0 - a)) / out_a;
    let out_g = (g as f32 * a + dst_g * dst_a * (1.0 - a)) / out_a;
    let out_b = (b as f32 * a + dst_b * dst_a * (1.0 - a)) / out_a;

    rgba[idx] = out_r.round().clamp(0.0, 255.0) as u8;
    rgba[idx + 1] = out_g.round().clamp(0.0, 255.0) as u8;
    rgba[idx + 2] = out_b.round().clamp(0.0, 255.0) as u8;
    rgba[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// Tạo biến thể icon có chấm thông báo màu `#f43f5e` với viền tối 1px ở góc trên bên phải.
fn build_badge_icon(base: &Image<'static>) -> Image<'static> {
    let w = base.width();
    let h = base.height();
    let mut rgba = base.rgba().to_vec();

    if w > 0 && h > 0 && rgba.len() >= (w as usize * h as usize * 4) {
        let min_dim = w.min(h) as f32;
        let border_px = (min_dim / 32.0).max(1.0);
        let outer_r = (min_dim * 0.19).max(4.0);
        let inner_r = (outer_r - border_px).max(2.0);
        let cx = w as f32 - outer_r - 1.0;
        let cy = outer_r + 1.0;

        let x0 = (cx - outer_r - 1.5).floor().max(0.0) as u32;
        let x1 = (cx + outer_r + 1.5).ceil().min((w - 1) as f32) as u32;
        let y0 = (cy - outer_r - 1.5).floor().max(0.0) as u32;
        let y1 = (cy + outer_r + 1.5).ceil().min((h - 1) as f32) as u32;

        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = (x as f32 + 0.5) - cx;
                let dy = (y as f32 + 0.5) - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                let idx = ((y * w + x) * 4) as usize;

                if dist <= inner_r - 0.5 {
                    // Chấm tròn màu hồng đỏ #f43f5e
                    blend_pixel(&mut rgba, idx, 244, 63, 94, 1.0);
                } else if dist <= inner_r + 0.5 {
                    // Khử răng cưa chuyển tiếp giữa chấm đỏ và viền tối
                    let t = (inner_r + 0.5 - dist).clamp(0.0, 1.0);
                    blend_pixel(&mut rgba, idx, 18, 18, 22, 1.0);
                    blend_pixel(&mut rgba, idx, 244, 63, 94, t);
                } else if dist <= outer_r - 0.5 {
                    // Viền tối mỏng 1px để nổi bật trên nền khay hệ thống
                    blend_pixel(&mut rgba, idx, 18, 18, 22, 1.0);
                } else if dist <= outer_r + 0.5 {
                    let t = (outer_r + 0.5 - dist).clamp(0.0, 1.0);
                    blend_pixel(&mut rgba, idx, 18, 18, 22, t);
                }
            }
        }
    }

    Image::new_owned(rgba, w, h)
}

fn update_status_checkmarks(handles: &TrayHandles, status: &str) {
    let normalized = status.trim().to_ascii_lowercase();
    let _ = handles.status_online.set_checked(normalized == "online");
    let _ = handles.status_idle.set_checked(normalized == "idle");
    let _ = handles.status_dnd.set_checked(normalized == "dnd");
    let _ = handles
        .status_invisible
        .set_checked(normalized == "invisible");
}

pub fn init_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, ID_OPEN, "Mở Zephord", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let mute_item = MenuItem::with_id(app, ID_MUTE, "Tắt Micro", false, None::<&str>)?;
    let deafen_item = MenuItem::with_id(app, ID_DEAFEN, "Tắt Tai nghe", false, None::<&str>)?;

    let status_online =
        CheckMenuItem::with_id(app, ID_STATUS_ONLINE, "Trực tuyến", true, true, None::<&str>)?;
    let status_idle =
        CheckMenuItem::with_id(app, ID_STATUS_IDLE, "Vắng mặt", true, false, None::<&str>)?;
    let status_dnd = CheckMenuItem::with_id(
        app,
        ID_STATUS_DND,
        "Không làm phiền",
        true,
        false,
        None::<&str>,
    )?;
    let status_invisible =
        CheckMenuItem::with_id(app, ID_STATUS_INVISIBLE, "Ẩn", true, false, None::<&str>)?;

    let status_submenu = Submenu::with_id_and_items(
        app,
        ID_STATUS_SUBMENU,
        "Trạng thái",
        true,
        &[
            &status_online,
            &status_idle,
            &status_dnd,
            &status_invisible,
        ],
    )?;

    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, ID_QUIT, "Thoát hẳn Zephord", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &sep1,
            &mute_item,
            &deafen_item,
            &status_submenu,
            &sep2,
            &quit_item,
        ],
    )?;

    let base_icon = app
        .default_window_icon()
        .map(|icon| Image::new_owned(icon.rgba().to_vec(), icon.width(), icon.height()));
    let badge_icon = base_icon.as_ref().map(build_badge_icon);

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Zephord")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id.as_ref();
            match id {
                ID_OPEN => show_main_window(app),
                ID_MUTE => {
                    let _ = app.emit("tray-toggle-mute", ());
                }
                ID_DEAFEN => {
                    let _ = app.emit("tray-toggle-deafen", ());
                }
                ID_STATUS_ONLINE | ID_STATUS_IDLE | ID_STATUS_DND | ID_STATUS_INVISIBLE => {
                    let status = match id {
                        ID_STATUS_ONLINE => "online",
                        ID_STATUS_IDLE => "idle",
                        ID_STATUS_DND => "dnd",
                        _ => "invisible",
                    };
                    if let Ok(guard) = app.state::<TrayState>().0.lock() {
                        if let Some(handles) = guard.as_ref() {
                            update_status_checkmarks(handles, status);
                        }
                    }
                    let _ = app.emit("tray-set-status", status);
                }
                ID_QUIT => {
                    crate::voice_overlay::destroy_overlay_window(app);
                    if let Some(loopback_state) =
                        app.try_state::<native_capture::audio::ProcessLoopbackState>()
                    {
                        native_capture::audio::stop_process_loopback_sync(&loopback_state);
                    }
                    let capture_state = app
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
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = base_icon.clone() {
        tray_builder = tray_builder.icon(icon);
    }

    let tray = tray_builder.build(app)?;

    if let Ok(mut guard) = app.state::<TrayState>().0.lock() {
        *guard = Some(TrayHandles {
            tray,
            base_icon,
            badge_icon,
            mute_item,
            deafen_item,
            status_online,
            status_idle,
            status_dnd,
            status_invisible,
            has_unread_badge: false,
        });
    }

    Ok(())
}

#[tauri::command]
pub fn update_tray_state(
    app: AppHandle,
    state: State<'_, TrayState>,
    payload: TrayStateUpdate,
) -> Result<(), String> {
    if let Some(gm) = app.try_state::<gaming_mode::GamingModeState>() {
        let changed = {
            let mut inner = gm
                .0
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let prev = inner.is_in_voice;
            inner.is_in_voice = payload.is_in_voice;
            prev != payload.is_in_voice
        };
        if changed {
            gaming_mode::sync_webview_memory_mode(&app);
        }
    }
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Không thể khóa trạng thái khay hệ thống".to_string())?;

    let Some(handles) = guard.as_mut() else {
        return Ok(());
    };

    // 1. Đổi icon khay giữa base_icon và badge_icon khi trạng thái unread thay đổi
    let want_badge = payload.unread_count > 0;
    if want_badge != handles.has_unread_badge {
        if want_badge {
            if let Some(icon) = handles.badge_icon.clone() {
                let _ = handles.tray.set_icon(Some(icon));
            }
        } else if let Some(icon) = handles.base_icon.clone() {
            let _ = handles.tray.set_icon(Some(icon));
        }
        handles.has_unread_badge = want_badge;
    }

    // 2. Cập nhật tooltip khay linh hoạt
    let voice_text = if payload.is_in_voice {
        match payload
            .voice_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(label) => Some(format!("Đang thoại: {label}")),
            None => Some("Đang thoại".to_string()),
        }
    } else {
        None
    };

    let tooltip = match (payload.unread_count, voice_text) {
        (count, Some(voice)) if count > 0 => {
            format!("Zephord — {count} thông báo mới • {voice}")
        }
        (count, None) if count > 0 => format!("Zephord — {count} thông báo mới"),
        (0, Some(voice)) => format!("Zephord — {voice}"),
        _ => "Zephord".to_string(),
    };
    let _ = handles.tray.set_tooltip(Some(&tooltip));

    // 3. Cập nhật nhãn và trạng thái enabled của Micro & Tai nghe
    let _ = handles.mute_item.set_enabled(payload.is_in_voice);
    let _ = handles.mute_item.set_text(if payload.is_muted {
        "Mở Micro"
    } else {
        "Tắt Micro"
    });

    let _ = handles.deafen_item.set_enabled(payload.is_in_voice);
    let _ = handles.deafen_item.set_text(if payload.is_deafened {
        "Mở Tai nghe"
    } else {
        "Tắt Tai nghe"
    });

    // 4. Cập nhật dấu chọn trong submenu Trạng thái
    update_status_checkmarks(handles, &payload.user_status);

    Ok(())
}
