use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, WebviewUrl,
    WebviewWindowBuilder,
};

use crate::gaming_mode::{get_foreground_state, ForegroundState};

pub const OVERLAY_WINDOW_LABEL: &str = "voice-overlay";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum OverlayCorner {
    TopLeft,
    #[default]
    TopRight,
    BottomLeft,
    BottomRight,
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceOverlayConfig {
    pub enabled: bool,
    pub only_when_gaming: bool,
    pub only_speaking: bool,
    pub corner: OverlayCorner,
    pub compact: bool,
    pub max_visible: u8,
}

impl Default for VoiceOverlayConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            only_when_gaming: false,
            only_speaking: false,
            corner: OverlayCorner::TopRight,
            compact: false,
            max_visible: 5,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OverlayParticipant {
    pub id: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub is_speaking: bool,
    pub is_muted: bool,
    pub is_deafened: bool,
    pub is_self: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct VoiceOverlaySnapshot {
    pub in_call: bool,
    pub is_preview: bool,
    pub gaming_active: bool,
    pub channel_name: Option<String>,
    pub participants: Vec<OverlayParticipant>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceOverlayPayload {
    pub config: VoiceOverlayConfig,
    pub channel_name: Option<String>,
    pub participants: Vec<OverlayParticipant>,
    pub overflow_count: usize,
    pub is_preview: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct OverlayLayoutKey {
    corner: OverlayCorner,
    compact: bool,
    width_logical: u32,
    height_logical: u32,
}

#[derive(Default)]
pub struct VoiceOverlayInner {
    last_config: Option<VoiceOverlayConfig>,
    last_snapshot: Option<VoiceOverlaySnapshot>,
    last_payload: Option<VoiceOverlayPayload>,
    last_layout: Option<OverlayLayoutKey>,
    applied_layout: Option<OverlayLayoutKey>,
    is_hidden: bool,
}

#[derive(Default)]
pub struct VoiceOverlayState {
    pub inner: Mutex<VoiceOverlayInner>,
    pub watcher_running: Arc<AtomicBool>,
}

pub fn should_keep_overlay_alive(
    config: &VoiceOverlayConfig,
    snapshot: &VoiceOverlaySnapshot,
) -> bool {
    snapshot.is_preview || (config.enabled && snapshot.in_call)
}

pub fn should_display_overlay(
    config: &VoiceOverlayConfig,
    snapshot: &VoiceOverlaySnapshot,
    fg_state: ForegroundState,
) -> bool {
    if snapshot.is_preview {
        return true;
    }
    if !config.enabled || !snapshot.in_call {
        return false;
    }
    if fg_state == ForegroundState::Zephord {
        return false;
    }
    if config.only_when_gaming {
        fg_state == ForegroundState::Game
    } else {
        true
    }
}

fn sanitize_config(config: &VoiceOverlayConfig) -> VoiceOverlayConfig {
    let max_visible = config.max_visible.clamp(1, 8);
    VoiceOverlayConfig {
        max_visible,
        ..config.clone()
    }
}

pub fn build_payload(
    config: &VoiceOverlayConfig,
    snapshot: &VoiceOverlaySnapshot,
) -> VoiceOverlayPayload {
    let sanitized = sanitize_config(config);
    let mut participants: Vec<OverlayParticipant> =
        if sanitized.only_speaking && !snapshot.is_preview {
            snapshot
                .participants
                .iter()
                .filter(|p| p.is_speaking)
                .cloned()
                .collect()
        } else {
            snapshot.participants.clone()
        };

    participants.sort_by_key(|p| (!p.is_speaking, !p.is_self));

    let max_visible = usize::from(sanitized.max_visible);
    let overflow_count = participants.len().saturating_sub(max_visible);
    participants.truncate(max_visible);

    VoiceOverlayPayload {
        config: sanitized,
        channel_name: snapshot.channel_name.clone(),
        participants,
        overflow_count,
        is_preview: snapshot.is_preview,
    }
}

pub fn compute_overlay_width(compact: bool) -> u32 {
    if compact {
        176
    } else {
        212
    }
}

pub fn compute_overlay_height(visible_count: usize, has_overflow: bool, compact: bool) -> u32 {
    let (row_h, overflow_h, padding) = if compact {
        (28u32, 18u32, 10u32)
    } else {
        (34u32, 22u32, 12u32)
    };
    let rows = (visible_count as u32).max(1);
    let overflow = if has_overflow { overflow_h } else { 0 };
    (rows * row_h + overflow + padding).clamp(36, 320)
}

pub fn compute_overlay_position(
    monitor_pos: (i32, i32),
    monitor_size: (u32, u32),
    scale_factor: f64,
    width_logical: u32,
    height_logical: u32,
    corner: OverlayCorner,
) -> (i32, i32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let margin_x = (16.0 * scale).round() as i32;
    let margin_top = (16.0 * scale).round() as i32;
    let margin_bottom = (52.0 * scale).round() as i32;
    let w_phys = (f64::from(width_logical) * scale).round() as i32;
    let h_phys = (f64::from(height_logical) * scale).round() as i32;

    let mon_x = monitor_pos.0;
    let mon_y = monitor_pos.1;
    let mon_w = monitor_size.0.min(i32::MAX as u32) as i32;
    let mon_h = monitor_size.1.min(i32::MAX as u32) as i32;

    let (raw_x, raw_y) = match corner {
        OverlayCorner::TopLeft => (mon_x + margin_x, mon_y + margin_top),
        OverlayCorner::TopRight => (mon_x + mon_w - w_phys - margin_x, mon_y + margin_top),
        OverlayCorner::BottomLeft => (mon_x + margin_x, mon_y + mon_h - h_phys - margin_bottom),
        OverlayCorner::BottomRight => (
            mon_x + mon_w - w_phys - margin_x,
            mon_y + mon_h - h_phys - margin_bottom,
        ),
    };

    let max_x = (mon_x + mon_w - w_phys).max(mon_x);
    let max_y = (mon_y + mon_h - h_phys).max(mon_y);
    (raw_x.clamp(mon_x, max_x), raw_y.clamp(mon_y, max_y))
}

fn resolve_target_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    app.get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn position_window_for_monitor(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    width_logical: u32,
    height_logical: u32,
    corner: OverlayCorner,
) {
    if let Some(monitor) = resolve_target_monitor(app) {
        let pos = monitor.position();
        let size = monitor.size();
        let (x, y) = compute_overlay_position(
            (pos.x, pos.y),
            (size.width, size.height),
            monitor.scale_factor(),
            width_logical,
            height_logical,
            corner,
        );
        if let Err(err) = window.set_position(Position::Physical(PhysicalPosition::new(x, y))) {
            eprintln!("[voice_overlay] set_position failed: {err}");
        }
    } else {
        eprintln!("[voice_overlay] no target monitor found for overlay positioning");
    }
}

pub fn destroy_overlay_window(app: &AppHandle) {
    if let Some(state) = app.try_state::<VoiceOverlayState>() {
        state.watcher_running.store(false, Ordering::Release);
        if let Ok(mut guard) = state.inner.lock() {
            guard.last_config = None;
            guard.last_snapshot = None;
            guard.last_payload = None;
            guard.last_layout = None;
            guard.applied_layout = None;
            guard.is_hidden = false;
        }
    }
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        if let Err(err) = window.destroy() {
            eprintln!("[voice_overlay] destroy failed: {err}");
        }
    }
}

fn ensure_overlay_window_shown(
    app: &AppHandle,
    state: &VoiceOverlayState,
    payload: &VoiceOverlayPayload,
    layout_key: OverlayLayoutKey,
) -> Result<(), String> {
    let needs_layout_update = state
        .inner
        .lock()
        .ok()
        .map(|guard| guard.applied_layout != Some(layout_key))
        .unwrap_or(true);

    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        if needs_layout_update {
            if let Err(err) = window.set_size(Size::Logical(LogicalSize::new(
                f64::from(layout_key.width_logical),
                f64::from(layout_key.height_logical),
            ))) {
                eprintln!("[voice_overlay] set_size failed: {err}");
            }
            position_window_for_monitor(
                app,
                &window,
                layout_key.width_logical,
                layout_key.height_logical,
                layout_key.corner,
            );
        }
        if let Err(err) = window.set_ignore_cursor_events(true) {
            eprintln!("[voice_overlay] set_ignore_cursor_events failed: {err}");
        }
        if !window.is_visible().unwrap_or(false) {
            window
                .show()
                .map_err(|err| format!("Không thể hiển thị cửa sổ Voice Overlay: {err}"))?;
            if let Err(err) = window.set_always_on_top(true) {
                eprintln!("[voice_overlay] set_always_on_top failed: {err}");
            }
        }
    } else {
        let window = WebviewWindowBuilder::new(
            app,
            OVERLAY_WINDOW_LABEL,
            WebviewUrl::App("overlay.html".into()),
        )
        .title("Zephord Voice Overlay")
        .inner_size(
            f64::from(layout_key.width_logical),
            f64::from(layout_key.height_logical),
        )
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|err| format!("Không thể tạo cửa sổ Voice Overlay: {err}"))?;

        position_window_for_monitor(
            app,
            &window,
            layout_key.width_logical,
            layout_key.height_logical,
            layout_key.corner,
        );
        if let Err(err) = window.set_size(Size::Logical(LogicalSize::new(
            f64::from(layout_key.width_logical),
            f64::from(layout_key.height_logical),
        ))) {
            eprintln!("[voice_overlay] initial set_size failed: {err}");
        }
        if let Err(err) = window.set_ignore_cursor_events(true) {
            eprintln!("[voice_overlay] set_ignore_cursor_events failed: {err}");
        }
        window
            .show()
            .map_err(|err| format!("Không thể hiển thị cửa sổ Voice Overlay: {err}"))?;
        if let Err(err) = window.set_always_on_top(true) {
            eprintln!("[voice_overlay] set_always_on_top failed: {err}");
        }
    }

    if let Ok(mut guard) = state.inner.lock() {
        guard.applied_layout = Some(layout_key);
    }

    if let Err(err) = app.emit_to(OVERLAY_WINDOW_LABEL, "voice-overlay-state", payload) {
        eprintln!("[voice_overlay] emit_to failed: {err}");
    }
    Ok(())
}

fn hide_overlay_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        if window.is_visible().unwrap_or(false) {
            if let Err(err) = window.hide() {
                eprintln!("[voice_overlay] hide failed: {err}");
            }
        }
    }
}

fn spawn_foreground_watcher_if_needed(app: &AppHandle, state: &VoiceOverlayState) {
    if state
        .watcher_running
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let app_handle = app.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(400));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;
            let Some(overlay_state) = app_handle.try_state::<VoiceOverlayState>() else {
                break;
            };
            if !overlay_state.watcher_running.load(Ordering::Acquire) {
                break;
            }

            let (config, snapshot) = {
                let Ok(guard) = overlay_state.inner.lock() else {
                    break;
                };
                match (&guard.last_config, &guard.last_snapshot) {
                    (Some(c), Some(s)) if should_keep_overlay_alive(c, s) && !s.is_preview => {
                        (c.clone(), s.clone())
                    }
                    _ => break,
                }
            };

            let fg_state = get_foreground_state(&app_handle);
            let display = should_display_overlay(&config, &snapshot, fg_state);

            let transition = {
                let Ok(mut guard) = overlay_state.inner.lock() else {
                    break;
                };
                let was_hidden = guard.is_hidden;
                if display == !was_hidden {
                    None
                } else {
                    guard.is_hidden = !display;
                    if display {
                        Some((guard.last_payload.clone(), guard.last_layout))
                    } else {
                        Some((None, None))
                    }
                }
            };

            if let Some((payload_opt, layout_opt)) = transition {
                if display {
                    if let (Some(payload), Some(layout_key)) = (payload_opt, layout_opt) {
                        if let Err(err) = ensure_overlay_window_shown(
                            &app_handle,
                            &overlay_state,
                            &payload,
                            layout_key,
                        ) {
                            eprintln!("[voice_overlay] watcher show failed: {err}");
                        }
                    }
                } else {
                    hide_overlay_window(&app_handle);
                }
            }
        }

        if let Some(overlay_state) = app_handle.try_state::<VoiceOverlayState>() {
            overlay_state.watcher_running.store(false, Ordering::Release);
        }
    });
}

#[tauri::command]
pub async fn sync_voice_overlay(
    app: AppHandle,
    state: tauri::State<'_, VoiceOverlayState>,
    config: VoiceOverlayConfig,
    snapshot: VoiceOverlaySnapshot,
) -> Result<(), String> {
    if !should_keep_overlay_alive(&config, &snapshot) {
        destroy_overlay_window(&app);
        return Ok(());
    }

    let payload = build_payload(&config, &snapshot);
    let width_logical = compute_overlay_width(payload.config.compact);
    let height_logical = compute_overlay_height(
        payload.participants.len(),
        payload.overflow_count > 0,
        payload.config.compact,
    );
    let layout_key = OverlayLayoutKey {
        corner: payload.config.corner,
        compact: payload.config.compact,
        width_logical,
        height_logical,
    };

    let fg_state = if snapshot.is_preview {
        ForegroundState::Game
    } else {
        get_foreground_state(&app)
    };
    let display = should_display_overlay(&config, &snapshot, fg_state);

    {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Không thể khóa trạng thái Voice Overlay".to_string())?;
        guard.last_config = Some(config);
        guard.last_snapshot = Some(snapshot.clone());
        guard.last_payload = Some(payload.clone());
        guard.last_layout = Some(layout_key);
        guard.is_hidden = !display;
    }

    if display {
        ensure_overlay_window_shown(&app, &state, &payload, layout_key)?;
    } else {
        hide_overlay_window(&app);
    }

    if !snapshot.is_preview {
        spawn_foreground_watcher_if_needed(&app, &state);
    }

    Ok(())
}

#[tauri::command]
pub fn get_voice_overlay_payload(
    state: tauri::State<'_, VoiceOverlayState>,
) -> Option<VoiceOverlayPayload> {
    state
        .inner
        .lock()
        .ok()
        .and_then(|guard| guard.last_payload.clone())
}

#[tauri::command]
pub async fn close_voice_overlay(app: AppHandle) {
    destroy_overlay_window(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn participant(id: &str, is_speaking: bool, is_self: bool) -> OverlayParticipant {
        OverlayParticipant {
            id: id.to_string(),
            display_name: format!("User {id}"),
            avatar_url: None,
            is_speaking,
            is_muted: false,
            is_deafened: false,
            is_self,
        }
    }

    #[test]
    fn should_keep_overlay_alive_checks_preview_and_call() {
        let mut config = VoiceOverlayConfig::default();
        let mut snapshot = VoiceOverlaySnapshot::default();

        assert!(!should_keep_overlay_alive(&config, &snapshot));

        snapshot.is_preview = true;
        config.enabled = false;
        assert!(should_keep_overlay_alive(&config, &snapshot));

        snapshot.is_preview = false;
        snapshot.in_call = true;
        assert!(!should_keep_overlay_alive(&config, &snapshot));

        config.enabled = true;
        assert!(should_keep_overlay_alive(&config, &snapshot));
    }

    #[test]
    fn should_display_overlay_handles_preview_game_browser_and_zephord() {
        let mut config = VoiceOverlayConfig {
            enabled: false,
            ..Default::default()
        };
        let mut snapshot = VoiceOverlaySnapshot {
            is_preview: true,
            ..Default::default()
        };

        // Preview luôn hiện dù đang focus Zephord và overlay tắt
        assert!(should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Zephord
        ));

        // Rời preview, đang trong cuộc gọi
        snapshot.is_preview = false;
        snapshot.in_call = true;
        config.enabled = true;
        config.only_when_gaming = true;

        // Đang trong game -> hiện
        assert!(should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Game
        ));

        // Alt-Tab sang Brave/Edge/Desktop với only_when_gaming = true -> ẩn
        assert!(!should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Other
        ));

        // Mở lại Zephord -> luôn ẩn (kể cả khi only_when_gaming = false)
        assert!(!should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Zephord
        ));
        config.only_when_gaming = false;
        assert!(!should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Zephord
        ));

        // Khi only_when_gaming = false, cửa sổ khác vẫn hiện
        assert!(should_display_overlay(
            &config,
            &snapshot,
            ForegroundState::Other
        ));
    }

    #[test]
    fn compute_overlay_dimensions_match_compact_and_normal_layout() {
        assert_eq!(compute_overlay_width(true), 176);
        assert_eq!(compute_overlay_width(false), 212);
        assert_eq!(compute_overlay_height(1, false, true), 38);
        assert_eq!(compute_overlay_height(1, false, false), 46);
        assert_eq!(compute_overlay_height(8, true, false), 306);
        assert_eq!(compute_overlay_height(10, true, false), 320);
    }

    #[test]
    fn build_payload_sorts_filters_truncates_and_clamps() {
        let config = VoiceOverlayConfig {
            enabled: true,
            only_when_gaming: false,
            only_speaking: false,
            corner: OverlayCorner::TopRight,
            compact: false,
            max_visible: 3,
        };
        let snapshot = VoiceOverlaySnapshot {
            in_call: true,
            is_preview: false,
            gaming_active: false,
            channel_name: Some("Phòng thoại".to_string()),
            participants: vec![
                participant("1", false, false),
                participant("2", false, true),
                participant("3", true, false),
                participant("4", true, true),
                participant("5", false, false),
            ],
        };

        let payload = build_payload(&config, &snapshot);
        assert_eq!(payload.config.max_visible, 3);
        assert_eq!(payload.overflow_count, 2);
        let ids: Vec<&str> = payload.participants.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["4", "3", "2"]);

        let speaking_only = VoiceOverlayConfig {
            only_speaking: true,
            max_visible: 10,
            ..config
        };
        let filtered = build_payload(&speaking_only, &snapshot);
        assert_eq!(filtered.config.max_visible, 8);
        assert_eq!(filtered.overflow_count, 0);
        let filtered_ids: Vec<&str> = filtered.participants.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(filtered_ids, vec!["4", "3"]);
    }

    #[test]
    fn compute_overlay_position_places_all_four_corners_with_dpi() {
        let pos = (0, 0);
        let size = (1920, 1080);

        assert_eq!(
            compute_overlay_position(pos, size, 1.0, 264, 200, OverlayCorner::TopLeft),
            (16, 16)
        );
        assert_eq!(
            compute_overlay_position(pos, size, 1.0, 264, 200, OverlayCorner::TopRight),
            (1640, 16)
        );
        assert_eq!(
            compute_overlay_position(pos, size, 1.0, 264, 200, OverlayCorner::BottomLeft),
            (16, 828)
        );
        assert_eq!(
            compute_overlay_position(pos, size, 1.0, 264, 200, OverlayCorner::BottomRight),
            (1640, 828)
        );

        let size_hidpi = (2880, 1800);
        assert_eq!(
            compute_overlay_position(pos, size_hidpi, 1.5, 264, 200, OverlayCorner::TopLeft),
            (24, 24)
        );
        assert_eq!(
            compute_overlay_position(pos, size_hidpi, 1.5, 264, 200, OverlayCorner::TopRight),
            (2460, 24)
        );
        assert_eq!(
            compute_overlay_position(pos, size_hidpi, 1.5, 264, 200, OverlayCorner::BottomLeft),
            (24, 1422)
        );
        assert_eq!(
            compute_overlay_position(pos, size_hidpi, 1.5, 264, 200, OverlayCorner::BottomRight),
            (2460, 1422)
        );
    }
}
