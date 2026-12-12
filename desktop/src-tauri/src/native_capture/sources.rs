use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, RgbaImage};
use serde::Serialize;

const MAX_THUMBNAIL_WIDTH: u32 = 240;
const JPEG_QUALITY: u8 = 55;
const MAX_THUMBNAIL_WORKERS: usize = 6;

const IGNORED_SYSTEM_TITLES: &[&str] = &[
    "program manager",
    "windows input experience",
    "default ime",
    "msctfime ui",
    "popuphost",
];

#[derive(Debug, Clone, Serialize)]
pub struct CaptureSource {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub app_name: Option<String>,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
    pub pid: Option<u32>,
    pub thumbnail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureSourcesResponse {
    pub screens: Vec<CaptureSource>,
    pub windows: Vec<CaptureSource>,
}

fn encode_rgba_thumbnail(width: u32, height: u32, raw_rgba: Vec<u8>) -> String {
    if width == 0 || height == 0 {
        return String::new();
    }
    let Some(rgba) = RgbaImage::from_raw(width, height, raw_rgba) else {
        return String::new();
    };

    let dynamic = DynamicImage::ImageRgba8(rgba);
    let resized = if width > MAX_THUMBNAIL_WIDTH {
        let target_h = ((height as u64 * MAX_THUMBNAIL_WIDTH as u64) / width as u64).max(1) as u32;
        dynamic.resize_exact(MAX_THUMBNAIL_WIDTH, target_h, FilterType::Nearest)
    } else {
        dynamic
    };

    let rgb = resized.to_rgb8();
    let mut jpeg_bytes = Vec::with_capacity(8192);
    let encoder = JpegEncoder::new_with_quality(&mut jpeg_bytes, JPEG_QUALITY);
    if rgb.write_with_encoder(encoder).is_err() {
        return String::new();
    }

    format!(
        "data:image/jpeg;base64,{}",
        BASE64_STANDARD.encode(&jpeg_bytes)
    )
}

fn should_ignore_window_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_lowercase();
    if lower.starts_with("zephord") {
        return true;
    }
    IGNORED_SYSTEM_TITLES.iter().any(|ignored| lower == *ignored)
}

fn collect_capture_sources_fast_blocking() -> Result<CaptureSourcesResponse, String> {
    let mut screens = Vec::new();
    if let Ok(monitors) = xcap::Monitor::all() {
        for (idx, monitor) in monitors.into_iter().enumerate() {
            let mon_id = monitor.id().unwrap_or(idx as u32);
            let width = monitor.width().unwrap_or(0);
            let height = monitor.height().unwrap_or(0);
            let is_primary = monitor.is_primary().unwrap_or(false);
            let title = if width > 0 && height > 0 {
                format!("Màn hình {} ({}×{})", idx + 1, width, height)
            } else {
                format!("Màn hình {}", idx + 1)
            };

            screens.push(CaptureSource {
                id: format!("screen:{mon_id}"),
                kind: "screen".to_string(),
                title,
                app_name: None,
                width,
                height,
                is_primary,
                pid: None,
                thumbnail: String::new(),
            });
        }
    }

    screens.sort_by_key(|s| !s.is_primary);

    let mut windows = Vec::new();
    if let Ok(raw_windows) = xcap::Window::all() {
        for window in raw_windows {
            if window.is_minimized().unwrap_or(false) {
                continue;
            }
            let title = window.title().unwrap_or_default();
            if should_ignore_window_title(&title) {
                continue;
            }

            let width = window.width().unwrap_or(0);
            let height = window.height().unwrap_or(0);
            if width < 120 || height < 80 {
                continue;
            }

            let win_id = window.id().unwrap_or(0);
            let app_name = window
                .app_name()
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let pid = window.pid().ok();

            windows.push(CaptureSource {
                id: format!("window:{win_id}"),
                kind: "window".to_string(),
                title: title.trim().to_string(),
                app_name,
                width,
                height,
                is_primary: false,
                pid,
                thumbnail: String::new(),
            });
        }
    }

    Ok(CaptureSourcesResponse { screens, windows })
}

fn capture_source_thumbnails_blocking(
    source_ids: Option<Vec<String>>,
) -> Result<HashMap<String, String>, String> {
    let filter: Option<HashSet<String>> = source_ids.and_then(|ids| {
        if ids.is_empty() {
            None
        } else {
            Some(ids.into_iter().collect())
        }
    });
    let wants = |id: &str| filter.as_ref().is_none_or(|set| set.contains(id));

    let mut monitor_targets: Vec<(String, u32)> = Vec::new();
    if let Ok(monitors) = xcap::Monitor::all() {
        for (idx, monitor) in monitors.into_iter().enumerate() {
            let mon_id = monitor.id().unwrap_or(idx as u32);
            let source_id = format!("screen:{mon_id}");
            if wants(&source_id) {
                monitor_targets.push((source_id, mon_id));
            }
        }
    }

    let mut window_targets: Vec<(String, xcap::Window)> = Vec::new();
    if let Ok(raw_windows) = xcap::Window::all() {
        for window in raw_windows {
            if window.is_minimized().unwrap_or(false) {
                continue;
            }
            let title = window.title().unwrap_or_default();
            if should_ignore_window_title(&title) {
                continue;
            }
            let width = window.width().unwrap_or(0);
            let height = window.height().unwrap_or(0);
            if width < 120 || height < 80 {
                continue;
            }
            let win_id = window.id().unwrap_or(0);
            let source_id = format!("window:{win_id}");
            if wants(&source_id) {
                window_targets.push((source_id, window));
            }
        }
    }

    let results: Mutex<HashMap<String, String>> = Mutex::new(HashMap::with_capacity(
        monitor_targets.len() + window_targets.len(),
    ));
    let win_queue: Mutex<Vec<(String, xcap::Window)>> = Mutex::new(window_targets);
    let window_worker_count = {
        let len = win_queue.lock().map(|q| q.len()).unwrap_or(0);
        len.min(MAX_THUMBNAIL_WORKERS)
    };

    std::thread::scope(|scope| {
        for (source_id, mon_id) in &monitor_targets {
            let results_ref = &results;
            scope.spawn(move || {
                let Ok(monitors) = xcap::Monitor::all() else {
                    return;
                };
                let Some(monitor) = monitors
                    .into_iter()
                    .enumerate()
                    .find(|(idx, m)| m.id().unwrap_or(*idx as u32) == *mon_id)
                    .map(|(_, m)| m)
                else {
                    return;
                };
                if let Ok(img) = monitor.capture_image() {
                    let thumb = encode_rgba_thumbnail(img.width(), img.height(), img.into_raw());
                    if !thumb.is_empty() {
                        if let Ok(mut guard) = results_ref.lock() {
                            guard.insert(source_id.clone(), thumb);
                        }
                    }
                }
            });
        }

        for _ in 0..window_worker_count {
            let queue_ref = &win_queue;
            let results_ref = &results;
            scope.spawn(move || loop {
                let next_item = {
                    let Ok(mut guard) = queue_ref.lock() else {
                        break;
                    };
                    guard.pop()
                };
                let Some((source_id, window)) = next_item else {
                    break;
                };
                if let Ok(img) = window.capture_image() {
                    let thumb = encode_rgba_thumbnail(img.width(), img.height(), img.into_raw());
                    if !thumb.is_empty() {
                        if let Ok(mut guard) = results_ref.lock() {
                            guard.insert(source_id, thumb);
                        }
                    }
                }
            });
        }
    });

    Ok(results.into_inner().unwrap_or_default())
}

fn collect_capture_sources_blocking() -> Result<CaptureSourcesResponse, String> {
    let mut response = collect_capture_sources_fast_blocking()?;
    let mut thumbnails = capture_source_thumbnails_blocking(None)?;
    for screen in &mut response.screens {
        if let Some(thumb) = thumbnails.remove(&screen.id) {
            screen.thumbnail = thumb;
        }
    }
    for window in &mut response.windows {
        if let Some(thumb) = thumbnails.remove(&window.id) {
            window.thumbnail = thumb;
        }
    }
    Ok(response)
}

#[tauri::command]
pub async fn list_capture_sources() -> Result<CaptureSourcesResponse, String> {
    tauri::async_runtime::spawn_blocking(collect_capture_sources_blocking)
        .await
        .map_err(|err| format!("Không thể quét danh sách màn hình và cửa sổ: {err}"))?
}

#[tauri::command]
pub async fn list_capture_sources_fast() -> Result<CaptureSourcesResponse, String> {
    tauri::async_runtime::spawn_blocking(collect_capture_sources_fast_blocking)
        .await
        .map_err(|err| format!("Không thể quét nhanh danh sách màn hình và cửa sổ: {err}"))?
}

#[tauri::command]
pub async fn capture_source_thumbnails(
    source_ids: Option<Vec<String>>,
) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || capture_source_thumbnails_blocking(source_ids))
        .await
        .map_err(|err| format!("Không thể chụp ảnh xem trước cửa sổ: {err}"))?
}
