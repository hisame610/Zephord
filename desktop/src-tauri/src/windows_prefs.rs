use std::{fs, path::PathBuf, sync::RwLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;

const PREFS_FILE_NAME: &str = "windows_prefs.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowsPrefs {
    pub close_to_tray: bool,
    pub start_minimized: bool,
}

impl Default for WindowsPrefs {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            start_minimized: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowsPrefsResponse {
    pub close_to_tray: bool,
    pub start_minimized: bool,
    pub autostart: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct WindowsPrefsUpdate {
    pub close_to_tray: Option<bool>,
    pub start_minimized: Option<bool>,
    pub autostart: Option<bool>,
}

pub struct WindowsPrefsState(pub RwLock<WindowsPrefs>);

impl Default for WindowsPrefsState {
    fn default() -> Self {
        Self(RwLock::new(WindowsPrefs::default()))
    }
}

fn prefs_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Không thể xác định thư mục app_data_dir: {err}"))?;
    Ok(dir.join(PREFS_FILE_NAME))
}

pub fn load_prefs_from_disk(app: &AppHandle) -> WindowsPrefs {
    let Ok(path) = prefs_file_path(app) else {
        return WindowsPrefs::default();
    };
    if !path.exists() {
        let default_prefs = WindowsPrefs::default();
        let _ = save_prefs_to_disk(app, &default_prefs);
        return default_prefs;
    }

    match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str::<WindowsPrefs>(&content).unwrap_or_default(),
        Err(_) => WindowsPrefs::default(),
    }
}

pub fn save_prefs_to_disk(app: &AppHandle, prefs: &WindowsPrefs) -> Result<(), String> {
    let path = prefs_file_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Không thể tạo thư mục lưu cấu hình: {err}"))?;
    }
    let json = serde_json::to_string_pretty(prefs)
        .map_err(|err| format!("Không thể tuần tự hóa cấu hình Windows: {err}"))?;
    fs::write(&path, json).map_err(|err| format!("Không thể ghi file windows_prefs.json: {err}"))
}

#[tauri::command]
pub fn get_windows_prefs(
    app: AppHandle,
    state: State<'_, WindowsPrefsState>,
) -> Result<WindowsPrefsResponse, String> {
    let prefs = state
        .0
        .read()
        .map_err(|_| "Không thể đọc trạng thái cấu hình Windows".to_string())?
        .clone();

    let autostart = app.autolaunch().is_enabled().unwrap_or(false);

    Ok(WindowsPrefsResponse {
        close_to_tray: prefs.close_to_tray,
        start_minimized: prefs.start_minimized,
        autostart,
    })
}

#[tauri::command]
pub fn update_windows_prefs(
    app: AppHandle,
    state: State<'_, WindowsPrefsState>,
    prefs: WindowsPrefsUpdate,
) -> Result<WindowsPrefsResponse, String> {
    if let Some(enable_autostart) = prefs.autostart {
        let manager = app.autolaunch();
        if enable_autostart {
            manager
                .enable()
                .map_err(|err| format!("Không thể bật khởi động cùng Windows: {err}"))?;
        } else {
            manager
                .disable()
                .map_err(|err| format!("Không thể tắt khởi động cùng Windows: {err}"))?;
        }
    }

    let updated = {
        let mut guard = state
            .0
            .write()
            .map_err(|_| "Không thể cập nhật trạng thái cấu hình Windows".to_string())?;
        if let Some(close_to_tray) = prefs.close_to_tray {
            guard.close_to_tray = close_to_tray;
        }
        if let Some(start_minimized) = prefs.start_minimized {
            guard.start_minimized = start_minimized;
        }
        guard.clone()
    };

    save_prefs_to_disk(&app, &updated)?;

    let autostart = app.autolaunch().is_enabled().unwrap_or(false);

    Ok(WindowsPrefsResponse {
        close_to_tray: updated.close_to_tray,
        start_minimized: updated.start_minimized,
        autostart,
    })
}
