use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex, OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

const SCAN_INTERVAL_SECS: u64 = 4;
const RAM_STATS_INTERVAL_SECS: u64 = 5;
const TRIM_COOLDOWN_SECS: u64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundState {
    Zephord,
    Game,
    Other,
}

#[derive(Debug, Clone, Serialize)]
pub struct GamingModeStatus {
    pub active: bool,
    pub detected_game_name: Option<String>,
    pub detected_exe: Option<String>,
    pub auto_enabled: bool,
    pub manual_override: bool,
    pub ram_mb: u64,
    pub peak_ram_before_gaming_mb: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GamingModeConfigUpdate {
    pub auto_enabled: Option<bool>,
    pub share_activity: Option<bool>,
    pub manual_override: Option<bool>,
    pub custom_games: Option<Vec<String>>,
    pub ignored_exes: Option<Vec<String>>,
    pub is_screen_sharing: Option<bool>,
    pub is_camera_on: Option<bool>,
    pub is_in_voice: Option<bool>,
    pub settings_open: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunningUserApp {
    pub exe: String,
    pub title: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct RamTrimResult {
    pub before_mb: u64,
    pub after_mb: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RamStatsEvent {
    pub ram_mb: u64,
    pub peak_ram_before_gaming_mb: Option<u64>,
    pub active: bool,
}

#[derive(Debug, Clone)]
pub struct DetectedGame {
    pub name: String,
    pub exe: String,
}

#[derive(Debug)]
pub struct GamingModeInner {
    pub auto_enabled: bool,
    pub share_activity: bool,
    pub manual_override: bool,
    pub custom_games: HashSet<String>,
    pub ignored_exes: HashSet<String>,
    pub is_screen_sharing: bool,
    pub is_in_voice: bool,
    pub is_camera_on: bool,
    pub settings_open: bool,
    pub active: bool,
    pub detected_game_name: Option<String>,
    pub detected_exe: Option<String>,
    pub last_ram_mb: u64,
    pub peak_ram_before_gaming_mb: Option<u64>,
    pub last_trim_at: Option<Instant>,
    pub last_webview_low: bool,
}

impl Default for GamingModeInner {
    fn default() -> Self {
        Self {
            auto_enabled: true,
            share_activity: true,
            manual_override: false,
            custom_games: HashSet::new(),
            ignored_exes: HashSet::new(),
            is_screen_sharing: false,
            is_in_voice: false,
            is_camera_on: false,
            settings_open: false,
            active: false,
            detected_game_name: None,
            detected_exe: None,
            last_ram_mb: 0,
            peak_ram_before_gaming_mb: None,
            last_trim_at: None,
            last_webview_low: false,
        }
    }
}

#[derive(Clone, Default)]
pub struct GamingModeState(pub Arc<RwLock<GamingModeInner>>);

fn read_inner(lock: &RwLock<GamingModeInner>) -> RwLockReadGuard<'_, GamingModeInner> {
    lock.read().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_inner(lock: &RwLock<GamingModeInner>) -> RwLockWriteGuard<'_, GamingModeInner> {
    lock.write().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl GamingModeInner {
    pub fn is_media_active(&self) -> bool {
        self.is_screen_sharing || self.is_in_voice || self.is_camera_on
    }

    fn to_status(&self, ram_mb: u64) -> GamingModeStatus {
        GamingModeStatus {
            active: self.active,
            detected_game_name: self.detected_game_name.clone(),
            detected_exe: self.detected_exe.clone(),
            auto_enabled: self.auto_enabled,
            manual_override: self.manual_override,
            ram_mb,
            peak_ram_before_gaming_mb: self.peak_ram_before_gaming_mb,
        }
    }
}

fn normalize_exe_set(items: Vec<String>) -> HashSet<String> {
    items
        .into_iter()
        .map(|item| item.trim().to_ascii_lowercase())
        .filter(|item| !item.is_empty())
        .collect()
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, BOOL, HANDLE, HWND, INVALID_HANDLE_VALUE, LPARAM},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            Memory::SetProcessWorkingSetSizeEx,
            ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{
                GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
            },
        },
        UI::{
            Shell::{
                SHQueryUserNotificationState, QUERY_USER_NOTIFICATION_STATE,
                QUNS_RUNNING_D3D_FULL_SCREEN,
            },
            WindowsAndMessaging::{
                EnumWindows, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
                IsWindowVisible,
            },
        },
    };

    const KNOWN_GAMES: &[(&str, &str)] = &[
        ("deltaforceclient-win64-shipping.exe", "Delta Force"),
        ("tslgame.exe", "PUBG"),
        ("valorant-win64-shipping.exe", "Valorant"),
        ("league of legends.exe", "Liên Minh Huyền Thoại"),
        ("cs2.exe", "Counter-Strike 2"),
        ("dota2.exe", "Dota 2"),
        ("r5apex.exe", "Apex Legends"),
        ("r5apex_dx12.exe", "Apex Legends"),
        ("genshinimpact.exe", "Genshin Impact"),
        ("starrail.exe", "Honkai: Star Rail"),
        ("narakabladepoint.exe", "Naraka: Bladepoint"),
        ("gta5.exe", "GTA V"),
        ("gta5_enhanced.exe", "GTA V"),
        ("robloxplayerbeta.exe", "Roblox"),
        ("b1-win64-shipping.exe", "Black Myth: Wukong"),
        ("overwatch.exe", "Overwatch 2"),
        ("fortniteclient-win64-shipping.exe", "Fortnite"),
        ("eldenring.exe", "Elden Ring"),
        ("cyberpunk2077.exe", "Cyberpunk 2077"),
        ("fc25.exe", "EA SPORTS FC 25"),
        ("fc26.exe", "EA SPORTS FC 26"),
        ("fo4zf.exe", "FC Online"),
        ("audition.exe", "Audition"),
        ("crossfire.exe", "CrossFire"),
    ];

    const EXCLUDED_EXES: &[&str] = &[
        "steam.exe",
        "steamwebhelper.exe",
        "epicgameslauncher.exe",
        "riotclientservices.exe",
        "riotclientux.exe",
        "riotclientuxrender.exe",
        "garena.exe",
        "hoyoplay.exe",
        "launcher.exe",
        "crashreportclient.exe",
        "unitycrashhandler64.exe",
        "beservice.exe",
        "vgtray.exe",
        "vgc.exe",
        "sguard64.exe",
        "sguardsvc64.exe",
        "ace-tray.exe",
        "msedgewebview2.exe",
        "discord.exe",
        "obs64.exe",
    ];

    const GAME_DIR_MARKERS: &[&str] = &[
        "\\steamapps\\common\\",
        "\\epic games\\",
        "\\riot games\\",
        "\\garena\\",
        "\\hoyoplay\\",
        "\\wegame\\",
        "\\ubisoft game launcher\\games\\",
        "\\ea games\\",
        "\\xboxgames\\",
        "\\battle.net\\",
    ];

    const OS_CORE_EXES: &[&str] = &[
        "system",
        "idle",
        "registry",
        "memory compression",
        "smss.exe",
        "csrss.exe",
        "wininit.exe",
        "services.exe",
        "lsass.exe",
        "svchost.exe",
        "fontdrvhost.exe",
        "dwm.exe",
        "conhost.exe",
        "audiodg.exe",
        "sihost.exe",
        "taskhostw.exe",
        "ctfmon.exe",
        "dllhost.exe",
        "runtimebroker.exe",
        "searchhost.exe",
        "shellexperiencehost.exe",
        "startmenuexperiencehost.exe",
        "textinputhost.exe",
        "applicationframehost.exe",
        "explorer.exe",
        "smartscreen.exe",
        "securityhealthservice.exe",
        "msmpeng.exe",
    ];

    const BROWSER_MEDIA_SHELL_EXES: &[&str] = &[
        "chrome.exe",
        "msedge.exe",
        "firefox.exe",
        "brave.exe",
        "opera.exe",
        "vivaldi.exe",
        "coccoc.exe",
        "vlc.exe",
        "mpc-hc64.exe",
        "mpc-hc.exe",
        "potplayermini64.exe",
        "wmplayer.exe",
        "explorer.exe",
        "dwm.exe",
        "applicationframehost.exe",
        "shellexperiencehost.exe",
        "searchhost.exe",
        "lockapp.exe",
    ];

    const IGNORED_WINDOW_TITLES: &[&str] = &[
        "program manager",
        "windows input experience",
        "default ime",
        "msctfime ui",
        "popuphost",
        "microsoft text input application",
    ];

    struct HandleGuard(HANDLE);

    impl HandleGuard {
        fn from_raw(handle: HANDLE) -> Option<Self> {
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                None
            } else {
                Some(Self(handle))
            }
        }

        fn raw(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    #[derive(Debug, Clone)]
    pub struct ProcessEntry {
        pub pid: u32,
        pub parent_pid: u32,
        pub exe_name: String,
        pub exe_lower: String,
    }

    fn utf16_slice_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn is_excluded_exe(exe_lower: &str) -> bool {
        if EXCLUDED_EXES.contains(&exe_lower) {
            return true;
        }
        exe_lower.contains("easyanticheat") || exe_lower.contains("zephord")
    }

    fn is_os_core_exe(exe_lower: &str) -> bool {
        OS_CORE_EXES.contains(&exe_lower)
    }

    fn clean_game_name_from_exe(exe_name: &str) -> String {
        let stem = exe_name
            .strip_suffix(".exe")
            .or_else(|| exe_name.strip_suffix(".EXE"))
            .unwrap_or(exe_name);
        let lower = stem.to_ascii_lowercase();
        let trimmed = if let Some(idx) = lower.find("-win64-shipping") {
            &stem[..idx]
        } else if let Some(idx) = lower.find("-win64-test") {
            &stem[..idx]
        } else {
            stem
        };
        let cleaned = trimmed.replace(['_', '-'], " ").trim().to_string();
        if cleaned.is_empty() {
            exe_name.to_string()
        } else {
            cleaned
        }
    }

    pub(super) fn clean_game_name_from_path(full_path: &str, exe_name: &str) -> String {
        let path_lower = full_path.to_ascii_lowercase();
        for marker in GAME_DIR_MARKERS {
            if let Some(pos) = path_lower.find(marker) {
                let after = &full_path[(pos + marker.len())..];
                if let Some(folder) = after.split(['\\', '/']).next() {
                    let folder_trimmed = folder.trim();
                    if !folder_trimmed.is_empty()
                        && !folder_trimmed.eq_ignore_ascii_case("binaries")
                        && !folder_trimmed.eq_ignore_ascii_case("win64")
                    {
                        return folder_trimmed.to_string();
                    }
                }
            }
        }
        if let Some(bin_pos) = path_lower.find("\\binaries\\win64\\") {
            for seg in full_path[..bin_pos].rsplit(['\\', '/']) {
                let trimmed = seg.trim();
                if trimmed.is_empty() || trimmed.ends_with(':') {
                    continue;
                }
                let seg_lower = trimmed.to_ascii_lowercase();
                if matches!(
                    seg_lower.as_str(),
                    "client"
                        | "engine"
                        | "game"
                        | "games"
                        | "program files"
                        | "program files (x86)"
                ) {
                    continue;
                }
                return trimmed.to_string();
            }
        }
        clean_game_name_from_exe(exe_name)
    }

    pub fn enumerate_processes() -> Vec<ProcessEntry> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        let Some(guard) = HandleGuard::from_raw(snapshot) else {
            return Vec::new();
        };

        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        let mut list = Vec::with_capacity(256);
        let has_first = unsafe { Process32FirstW(guard.raw(), &mut entry) } != 0;
        if !has_first {
            return list;
        }

        loop {
            let exe_name = utf16_slice_to_string(&entry.szExeFile).trim().to_string();
            if !exe_name.is_empty() {
                let exe_lower = exe_name.to_ascii_lowercase();
                list.push(ProcessEntry {
                    pid: entry.th32ProcessID,
                    parent_pid: entry.th32ParentProcessID,
                    exe_name,
                    exe_lower,
                });
            }

            if unsafe { Process32NextW(guard.raw(), &mut entry) } == 0 {
                break;
            }
        }

        list
    }

    fn query_process_full_path(pid: u32) -> Option<String> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        let guard = HandleGuard::from_raw(handle)?;

        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(guard.raw(), 0, buf.as_mut_ptr(), &mut size)
        } != 0;
        if !ok || size == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..size as usize]))
    }

    fn collect_zephord_tree_pids(processes: &[ProcessEntry]) -> Vec<u32> {
        let root_pid = unsafe { GetCurrentProcessId() };
        let mut children_by_parent: HashMap<u32, Vec<&ProcessEntry>> = HashMap::new();
        for proc_entry in processes {
            children_by_parent
                .entry(proc_entry.parent_pid)
                .or_default()
                .push(proc_entry);
        }

        let mut visited = HashSet::new();
        let mut queue = VecDeque::new();
        let mut result = Vec::new();

        visited.insert(root_pid);
        queue.push_back(root_pid);
        result.push(root_pid);

        while let Some(parent_pid) = queue.pop_front() {
            if let Some(children) = children_by_parent.get(&parent_pid) {
                for child in children {
                    if !visited.insert(child.pid) {
                        continue;
                    }
                    // Chỉ thu thập tiến trình con thuộc cây Zephord / WebView2
                    let is_webview_or_child = child.exe_lower == "msedgewebview2.exe"
                        || child.exe_lower.contains("zephord")
                        || parent_pid == root_pid;
                    if is_webview_or_child {
                        result.push(child.pid);
                        queue.push_back(child.pid);
                    }
                }
            }
        }

        result
    }

    pub fn get_zephord_tree_pids() -> HashSet<u32> {
        let processes = enumerate_processes();
        collect_zephord_tree_pids(&processes).into_iter().collect()
    }

    pub fn get_app_ram_mb() -> u64 {
        let processes = enumerate_processes();
        let pids = collect_zephord_tree_pids(&processes);
        let mut total_bytes: u64 = 0;

        for pid in pids {
            let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            let Some(guard) = HandleGuard::from_raw(handle) else {
                continue;
            };
            let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
            counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            let ok = unsafe {
                GetProcessMemoryInfo(guard.raw(), &mut counters, counters.cb)
            } != 0;
            if ok {
                total_bytes = total_bytes.saturating_add(counters.WorkingSetSize as u64);
            }
        }

        // Làm tròn về MB gần nhất
        (total_bytes + 524_288) / (1024 * 1024)
    }

    pub fn trim_zephord_working_set() -> RamTrimResult {
        let before_mb = get_app_ram_mb();
        let processes = enumerate_processes();
        let pids = collect_zephord_tree_pids(&processes);

        for pid in pids {
            let handle = unsafe {
                OpenProcess(
                    PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    pid,
                )
            };
            let Some(guard) = HandleGuard::from_raw(handle) else {
                continue;
            };
            unsafe {
                let _ = SetProcessWorkingSetSizeEx(guard.raw(), usize::MAX, usize::MAX, 0);
            }
        }

        let after_mb = get_app_ram_mb();
        RamTrimResult {
            before_mb,
            after_mb,
        }
    }

    pub fn trim_zephord_working_set_if_hidden(app: &AppHandle) -> Option<RamTrimResult> {
        if is_main_window_visible(app) {
            return None;
        }
        let before_mb = get_app_ram_mb();
        let processes = enumerate_processes();
        let pids = collect_zephord_tree_pids(&processes);

        if is_main_window_visible(app) {
            return None;
        }

        for pid in pids {
            if is_main_window_visible(app) {
                return None;
            }
            let handle = unsafe {
                OpenProcess(
                    PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    pid,
                )
            };
            let Some(guard) = HandleGuard::from_raw(handle) else {
                continue;
            };
            unsafe {
                let _ = SetProcessWorkingSetSizeEx(guard.raw(), usize::MAX, usize::MAX, 0);
            }
        }

        let after_mb = get_app_ram_mb();
        Some(RamTrimResult {
            before_mb,
            after_mb,
        })
    }

    pub fn sync_webview_low_memory(app: &AppHandle) {
        if let Some(state) = app.try_state::<GamingModeState>() {
            let window_visible = is_main_window_visible(app);
            let inner = read_inner(&state.0);
            let want_low = (inner.active || !window_visible) && !inner.is_media_active();
            if want_low == inner.last_webview_low {
                return;
            }
        }
        let Some(main_window) = app.get_webview_window("main") else {
            return;
        };
        let app_handle = app.clone();
        let _ = main_window.with_webview(move |webview| {
            let Some(state) = app_handle.try_state::<GamingModeState>() else {
                return;
            };
            let window_visible = is_main_window_visible(&app_handle);
            let desired_low = {
                let inner = read_inner(&state.0);
                let want_low = (inner.active || !window_visible)
                    && !inner.is_screen_sharing
                    && !inner.is_in_voice
                    && !inner.is_camera_on;
                if want_low == inner.last_webview_low {
                    return;
                }
                want_low
            };

            unsafe {
                use webview2_com::Microsoft::Web::WebView2::Win32::{
                    ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                };
                use windows_core::Interface;

                if let Ok(core) = webview.controller().CoreWebView2() {
                    if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                        let level = if desired_low {
                            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                        } else {
                            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                        };
                        if core19.SetMemoryUsageTargetLevel(level).is_ok() {
                            let mut inner = write_inner(&state.0);
                            inner.last_webview_low = desired_low;
                        }
                    }
                }
            }
        });
    }

    fn get_window_title(hwnd: HWND) -> String {
        let mut title_buf = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&title_buf[..len as usize])
            .trim()
            .to_string()
    }

    #[derive(Clone)]
    struct CachedProcessPath {
        exe_lower: String,
        raw_path: String,
        path_lower: String,
    }

    static PROCESS_PATH_CACHE: OnceLock<Mutex<HashMap<u32, CachedProcessPath>>> = OnceLock::new();

    fn get_cached_process_paths(
        cache: &mut HashMap<u32, CachedProcessPath>,
        pid: u32,
        exe_lower: &str,
    ) -> Option<(String, String)> {
        if let Some(entry) = cache.get(&pid) {
            if entry.exe_lower == exe_lower {
                return if entry.path_lower.is_empty() {
                    None
                } else {
                    Some((entry.raw_path.clone(), entry.path_lower.clone()))
                };
            }
        }

        let raw_path = query_process_full_path(pid).unwrap_or_default();
        let path_lower = raw_path.to_ascii_lowercase();
        cache.insert(
            pid,
            CachedProcessPath {
                exe_lower: exe_lower.to_string(),
                raw_path: raw_path.clone(),
                path_lower: path_lower.clone(),
            },
        );
        if path_lower.is_empty() {
            None
        } else {
            Some((raw_path, path_lower))
        }
    }

    pub fn detect_running_game(
        custom_games: &HashSet<String>,
        ignored_exes: &HashSet<String>,
    ) -> Option<DetectedGame> {
        let processes = enumerate_processes();
        let current_pid = unsafe { GetCurrentProcessId() };
        let live_pids: HashSet<u32> = processes.iter().map(|p| p.pid).collect();
        let cache_mutex = PROCESS_PATH_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let mut path_cache = cache_mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        path_cache.retain(|pid, _| live_pids.contains(pid));

        // Lớp 3: Kiểm tra custom_games do người dùng thêm (ưu tiên cao, trừ khi nằm trong ignored_exes)
        for proc_entry in &processes {
            if proc_entry.pid <= 4 || proc_entry.pid == current_pid {
                continue;
            }
            if ignored_exes.contains(&proc_entry.exe_lower) {
                continue;
            }
            if custom_games.contains(&proc_entry.exe_lower) {
                return Some(DetectedGame {
                    name: clean_game_name_from_exe(&proc_entry.exe_name),
                    exe: proc_entry.exe_name.clone(),
                });
            }
        }

        // Lớp 1: Danh sách game phổ biến tích hợp sẵn
        for proc_entry in &processes {
            if proc_entry.pid <= 4 || proc_entry.pid == current_pid {
                continue;
            }
            if ignored_exes.contains(&proc_entry.exe_lower)
                || is_excluded_exe(&proc_entry.exe_lower)
            {
                continue;
            }
            for &(known_exe, display_name) in KNOWN_GAMES {
                if proc_entry.exe_lower == known_exe {
                    return Some(DetectedGame {
                        name: display_name.to_string(),
                        exe: proc_entry.exe_name.clone(),
                    });
                }
            }
        }

        // Lớp 2: Heuristic đường dẫn cài game & Unreal Engine (-win64-shipping / -win64-test)
        for proc_entry in &processes {
            if proc_entry.pid <= 4 || proc_entry.pid == current_pid {
                continue;
            }
            if ignored_exes.contains(&proc_entry.exe_lower)
                || is_excluded_exe(&proc_entry.exe_lower)
                || is_os_core_exe(&proc_entry.exe_lower)
            {
                continue;
            }

            if proc_entry.exe_lower.ends_with("-win64-shipping.exe")
                || proc_entry.exe_lower.ends_with("-win64-test.exe")
            {
                let name = match get_cached_process_paths(
                    &mut path_cache,
                    proc_entry.pid,
                    &proc_entry.exe_lower,
                ) {
                    Some((raw_path, _)) => {
                        clean_game_name_from_path(&raw_path, &proc_entry.exe_name)
                    }
                    None => clean_game_name_from_exe(&proc_entry.exe_name),
                };
                return Some(DetectedGame {
                    name,
                    exe: proc_entry.exe_name.clone(),
                });
            }

            if let Some((raw_path, path_lower)) = get_cached_process_paths(
                &mut path_cache,
                proc_entry.pid,
                &proc_entry.exe_lower,
            ) {
                if GAME_DIR_MARKERS
                    .iter()
                    .any(|marker| path_lower.contains(marker))
                {
                    let name = clean_game_name_from_path(&raw_path, &proc_entry.exe_name);
                    return Some(DetectedGame {
                        name,
                        exe: proc_entry.exe_name.clone(),
                    });
                }
            }
        }

        // Tín hiệu bổ trợ: D3D Fullscreen qua SHQueryUserNotificationState
        let mut notif_state: QUERY_USER_NOTIFICATION_STATE = 0;
        let hr = unsafe { SHQueryUserNotificationState(&mut notif_state) };
        if hr == 0 && notif_state == QUNS_RUNNING_D3D_FULL_SCREEN {
            let fg_hwnd = unsafe { GetForegroundWindow() };
            if !fg_hwnd.is_null() {
                let mut fg_pid: u32 = 0;
                unsafe {
                    let _ = GetWindowThreadProcessId(fg_hwnd, &mut fg_pid);
                }
                if fg_pid > 4 && fg_pid != current_pid {
                    if let Some(proc_entry) = processes.iter().find(|p| p.pid == fg_pid) {
                        if !ignored_exes.contains(&proc_entry.exe_lower)
                            && !is_excluded_exe(&proc_entry.exe_lower)
                            && !is_os_core_exe(&proc_entry.exe_lower)
                            && !BROWSER_MEDIA_SHELL_EXES.contains(&proc_entry.exe_lower.as_str())
                        {
                            let title = get_window_title(fg_hwnd);
                            let name = if !title.is_empty() {
                                title
                            } else {
                                clean_game_name_from_exe(&proc_entry.exe_name)
                            };
                            return Some(DetectedGame {
                                name,
                                exe: proc_entry.exe_name.clone(),
                            });
                        }
                    }
                }
            }
        }

        None
    }

    pub fn get_foreground_state(
        custom_games: &HashSet<String>,
        ignored_exes: &HashSet<String>,
        detected_exe: Option<&str>,
    ) -> ForegroundState {
        let fg_hwnd = unsafe { GetForegroundWindow() };
        if fg_hwnd.is_null() {
            return ForegroundState::Other;
        }

        let mut fg_pid: u32 = 0;
        unsafe {
            let _ = GetWindowThreadProcessId(fg_hwnd, &mut fg_pid);
        }
        if fg_pid == 0 {
            return ForegroundState::Other;
        }

        let current_pid = unsafe { GetCurrentProcessId() };
        if fg_pid == current_pid {
            return ForegroundState::Zephord;
        }

        let Some(raw_path) = query_process_full_path(fg_pid) else {
            return ForegroundState::Other;
        };
        let path_lower = raw_path.to_ascii_lowercase();
        let exe_lower = path_lower
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if exe_lower.is_empty() {
            return ForegroundState::Other;
        }

        if exe_lower == "zephord.exe"
            || exe_lower == "desktop.exe"
            || exe_lower.contains("zephord")
        {
            return ForegroundState::Zephord;
        }

        if exe_lower == "msedgewebview2.exe" {
            let zephord_pids = get_zephord_tree_pids();
            return if zephord_pids.contains(&fg_pid) {
                ForegroundState::Zephord
            } else {
                ForegroundState::Other
            };
        }

        if ignored_exes.contains(&exe_lower) {
            return ForegroundState::Other;
        }

        if custom_games.contains(&exe_lower)
            || detected_exe.is_some_and(|d| d.eq_ignore_ascii_case(&exe_lower))
        {
            return ForegroundState::Game;
        }

        if is_excluded_exe(&exe_lower)
            || is_os_core_exe(&exe_lower)
            || BROWSER_MEDIA_SHELL_EXES.contains(&exe_lower.as_str())
        {
            return ForegroundState::Other;
        }

        if KNOWN_GAMES.iter().any(|&(known, _)| known == exe_lower)
            || exe_lower.ends_with("-win64-shipping.exe")
            || exe_lower.ends_with("-win64-test.exe")
            || GAME_DIR_MARKERS
                .iter()
                .any(|marker| path_lower.contains(marker))
        {
            return ForegroundState::Game;
        }

        let mut notif_state: QUERY_USER_NOTIFICATION_STATE = 0;
        let hr = unsafe { SHQueryUserNotificationState(&mut notif_state) };
        if hr == 0 && notif_state == QUNS_RUNNING_D3D_FULL_SCREEN {
            return ForegroundState::Game;
        }

        ForegroundState::Other
    }

    struct EnumAppsContext {
        current_pid: u32,
        proc_by_pid: HashMap<u32, ProcessEntry>,
        seen_exes: HashSet<String>,
        results: Vec<RunningUserApp>,
    }

    unsafe extern "system" fn enum_user_apps_callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }

        let title = get_window_title(hwnd);
        if title.is_empty() {
            return 1;
        }
        let title_lower = title.to_ascii_lowercase();
        if IGNORED_WINDOW_TITLES.contains(&title_lower.as_str())
            || title_lower.contains("zephord")
        {
            return 1;
        }

        let ctx_ptr = lparam as *mut EnumAppsContext;
        if ctx_ptr.is_null() {
            return 0;
        }
        let ctx = &mut *ctx_ptr;

        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
        if pid <= 4 || pid == ctx.current_pid {
            return 1;
        }

        let Some(proc_entry) = ctx.proc_by_pid.get(&pid) else {
            return 1;
        };

        if is_os_core_exe(&proc_entry.exe_lower)
            || proc_entry.exe_lower == "msedgewebview2.exe"
            || proc_entry.exe_lower.contains("zephord")
        {
            return 1;
        }

        if let Some(full_path) = query_process_full_path(pid) {
            let path_lower = full_path.to_ascii_lowercase();
            if path_lower.contains("\\windows\\system32\\")
                || path_lower.contains("\\windows\\syswow64\\")
                || path_lower.contains("\\windows\\systemapps\\")
                || path_lower.contains("\\windows\\immersivecontrolpanel\\")
            {
                return 1;
            }
        }

        if !ctx.seen_exes.insert(proc_entry.exe_lower.clone()) {
            return 1;
        }

        ctx.results.push(RunningUserApp {
            exe: proc_entry.exe_name.clone(),
            title,
            pid,
        });

        1
    }

    pub fn list_running_user_apps() -> Vec<RunningUserApp> {
        let processes = enumerate_processes();
        let current_pid = unsafe { GetCurrentProcessId() };
        let mut proc_by_pid = HashMap::with_capacity(processes.len());
        for p in processes {
            proc_by_pid.insert(p.pid, p);
        }

        let mut ctx = EnumAppsContext {
            current_pid,
            proc_by_pid,
            seen_exes: HashSet::new(),
            results: Vec::new(),
        };

        unsafe {
            let _ = EnumWindows(
                Some(enum_user_apps_callback),
                (&mut ctx as *mut EnumAppsContext) as LPARAM,
            );
        }

        ctx.results.sort_by(|a, b| {
            a.title
                .to_ascii_lowercase()
                .cmp(&b.title.to_ascii_lowercase())
        });
        ctx.results
    }
}

#[cfg(not(target_os = "windows"))]
mod win32 {
    use super::*;

    pub fn get_zephord_tree_pids() -> HashSet<u32> {
        HashSet::new()
    }

    pub fn get_app_ram_mb() -> u64 {
        0
    }

    pub fn trim_zephord_working_set() -> RamTrimResult {
        RamTrimResult {
            before_mb: 0,
            after_mb: 0,
        }
    }

    pub fn trim_zephord_working_set_if_hidden(_app: &AppHandle) -> Option<RamTrimResult> {
        None
    }

    pub fn sync_webview_low_memory(_app: &AppHandle) {}

    pub fn detect_running_game(
        _custom_games: &HashSet<String>,
        _ignored_exes: &HashSet<String>,
    ) -> Option<DetectedGame> {
        None
    }

    pub fn list_running_user_apps() -> Vec<RunningUserApp> {
        Vec::new()
    }

    pub fn get_foreground_state(
        _custom_games: &HashSet<String>,
        _ignored_exes: &HashSet<String>,
        _detected_exe: Option<&str>,
    ) -> ForegroundState {
        ForegroundState::Other
    }
}

pub fn get_foreground_state(app: &AppHandle) -> ForegroundState {
    let (custom_games, ignored_exes, detected_exe) =
        if let Some(state) = app.try_state::<GamingModeState>() {
            let inner = read_inner(&state.0);
            (
                inner.custom_games.clone(),
                inner.ignored_exes.clone(),
                inner.detected_exe.clone(),
            )
        } else {
            (HashSet::new(), HashSet::new(), None)
        };
    win32::get_foreground_state(&custom_games, &ignored_exes, detected_exe.as_deref())
}

fn is_main_window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|win| win.is_visible().ok())
        .unwrap_or(false)
}

fn is_main_window_unfocused_or_minimized(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return true;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    !visible || minimized || !focused
}

fn should_emit_ram_stats(app: &AppHandle, settings_open: bool) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return false;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    visible && !minimized && (focused || settings_open)
}

fn next_active_state(inner: &GamingModeInner, detected: Option<&DetectedGame>) -> bool {
    inner.manual_override || (inner.auto_enabled && detected.is_some())
}

fn has_gaming_transition(inner: &GamingModeInner, detected: Option<&DetectedGame>) -> bool {
    let (next_name, next_exe) = if inner.auto_enabled || inner.share_activity {
        match detected {
            Some(g) => (Some(g.name.as_str()), Some(g.exe.as_str())),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    let next_active = next_active_state(inner, detected);
    inner.active != next_active
        || inner.detected_game_name.as_deref() != next_name
        || inner.detected_exe.as_deref() != next_exe
}

fn apply_detection_state(
    inner: &mut GamingModeInner,
    detected: Option<&DetectedGame>,
    measured_ram: Option<u64>,
) -> bool {
    if let Some(ram) = measured_ram {
        inner.last_ram_mb = ram;
    }

    let prev_active = inner.active;
    let prev_game_name = inner.detected_game_name.clone();
    let prev_exe = inner.detected_exe.clone();

    if inner.auto_enabled || inner.share_activity {
        if let Some(game) = detected {
            inner.detected_game_name = Some(game.name.clone());
            inner.detected_exe = Some(game.exe.clone());
        } else {
            inner.detected_game_name = None;
            inner.detected_exe = None;
        }
    } else {
        inner.detected_game_name = None;
        inner.detected_exe = None;
    }

    let new_active = next_active_state(inner, detected);
    inner.active = new_active;

    if !prev_active && new_active {
        inner.peak_ram_before_gaming_mb = Some(inner.last_ram_mb);
    } else if prev_active && !new_active {
        inner.peak_ram_before_gaming_mb = None;
    }

    prev_active != new_active
        || prev_game_name != inner.detected_game_name
        || prev_exe != inner.detected_exe
}

async fn apply_transition(
    app: &AppHandle,
    state: &Arc<RwLock<GamingModeInner>>,
    detected: Option<DetectedGame>,
) {
    let (changed_before_measure, active_will_change) = {
        let inner = read_inner(state);
        (
            has_gaming_transition(&inner, detected.as_ref()),
            inner.active != next_active_state(&inner, detected.as_ref()),
        )
    };

    if !changed_before_measure {
        win32::sync_webview_low_memory(app);
        return;
    }

    let measured_ram = if active_will_change {
        Some(
            tokio::task::spawn_blocking(win32::get_app_ram_mb)
                .await
                .unwrap_or(0),
        )
    } else {
        None
    };

    let (status_to_emit, should_auto_trim) = {
        let mut inner = write_inner(state);
        let prev_active = inner.active;
        let changed = apply_detection_state(&mut inner, detected.as_ref(), measured_ram);
        let new_active = inner.active;

        let cooldown_ok = inner
            .last_trim_at
            .map(|t| t.elapsed() >= Duration::from_secs(TRIM_COOLDOWN_SECS))
            .unwrap_or(true);
        let auto_trim = !prev_active
            && new_active
            && !inner.is_media_active()
            && cooldown_ok
            && is_main_window_unfocused_or_minimized(app);
        if auto_trim {
            inner.last_trim_at = Some(Instant::now());
        }

        let status = if changed {
            Some(inner.to_status(inner.last_ram_mb))
        } else {
            None
        };

        (status, auto_trim)
    };

    win32::sync_webview_low_memory(app);

    if should_auto_trim {
        let trim_res = tokio::task::spawn_blocking(win32::trim_zephord_working_set)
            .await
            .ok();
        if let Some(res) = trim_res {
            let mut inner = write_inner(state);
            inner.last_ram_mb = res.after_mb;
        }
    }

    if let Some(mut status) = status_to_emit {
        let latest_ram = read_inner(state).last_ram_mb;
        status.ram_mb = latest_ram;
        let _ = app.emit("gaming-mode-changed", status);
    }
}

pub fn start_gaming_mode_monitor(app: AppHandle) {
    let state = app.state::<GamingModeState>().0.clone();

    tauri::async_runtime::spawn(async move {
        let mut secs: u64 = 0;

        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            secs = secs.wrapping_add(1);

            if secs.is_multiple_of(SCAN_INTERVAL_SECS) {
                let (should_detect, custom_games, ignored_exes) = {
                    let inner = read_inner(&state);
                    (
                        inner.auto_enabled || inner.share_activity,
                        inner.custom_games.clone(),
                        inner.ignored_exes.clone(),
                    )
                };

                if should_detect {
                    let detected = tokio::task::spawn_blocking(move || {
                        win32::detect_running_game(&custom_games, &ignored_exes)
                    })
                    .await
                    .unwrap_or(None);

                    apply_transition(&app, &state, detected).await;
                }
            }

            if secs.is_multiple_of(RAM_STATS_INTERVAL_SECS) {
                let (settings_open, active, peak) = {
                    let inner = read_inner(&state);
                    (
                        inner.settings_open,
                        inner.active,
                        inner.peak_ram_before_gaming_mb,
                    )
                };

                if should_emit_ram_stats(&app, settings_open) {
                    let ram_mb = tokio::task::spawn_blocking(win32::get_app_ram_mb)
                        .await
                        .unwrap_or(0);
                    {
                        let mut inner = write_inner(&state);
                        inner.last_ram_mb = ram_mb;
                    }
                    let _ = app.emit(
                        "zephord-ram-stats",
                        RamStatsEvent {
                            ram_mb,
                            peak_ram_before_gaming_mb: peak,
                            active,
                        },
                    );
                }
            }
        }
    });
}

#[tauri::command]
pub async fn get_gaming_mode_status(
    state: State<'_, GamingModeState>,
) -> Result<GamingModeStatus, String> {
    let ram_mb = tokio::task::spawn_blocking(win32::get_app_ram_mb)
        .await
        .unwrap_or(0);
    let mut inner = write_inner(&state.0);
    inner.last_ram_mb = ram_mb;
    Ok(inner.to_status(ram_mb))
}

#[tauri::command]
pub async fn update_gaming_mode_config(
    app: AppHandle,
    state: State<'_, GamingModeState>,
    config: GamingModeConfigUpdate,
) -> Result<GamingModeStatus, String> {
    let (should_detect, custom_games, ignored_exes) = {
        let mut inner = write_inner(&state.0);
        if let Some(auto) = config.auto_enabled {
            inner.auto_enabled = auto;
        }
        if let Some(share) = config.share_activity {
            inner.share_activity = share;
        }
        if let Some(manual) = config.manual_override {
            inner.manual_override = manual;
        }
        if let Some(custom) = config.custom_games {
            inner.custom_games = normalize_exe_set(custom);
        }
        if let Some(ignored) = config.ignored_exes {
            inner.ignored_exes = normalize_exe_set(ignored);
        }
        if let Some(sharing) = config.is_screen_sharing {
            inner.is_screen_sharing = sharing;
        }
        if let Some(camera) = config.is_camera_on {
            inner.is_camera_on = camera;
        }
        if let Some(in_voice) = config.is_in_voice {
            inner.is_in_voice = in_voice;
        }
        if let Some(open) = config.settings_open {
            inner.settings_open = open;
        }
        (
            inner.auto_enabled || inner.share_activity,
            inner.custom_games.clone(),
            inner.ignored_exes.clone(),
        )
    };

    let detected = if should_detect {
        tokio::task::spawn_blocking(move || {
            win32::detect_running_game(&custom_games, &ignored_exes)
        })
        .await
        .unwrap_or(None)
    } else {
        None
    };

    apply_transition(&app, &state.0, detected).await;

    let inner = read_inner(&state.0);
    Ok(inner.to_status(inner.last_ram_mb))
}

#[tauri::command]
pub async fn list_running_user_apps() -> Result<Vec<RunningUserApp>, String> {
    let apps = tokio::task::spawn_blocking(win32::list_running_user_apps)
        .await
        .map_err(|err| format!("Không thể liệt kê ứng dụng đang chạy: {err}"))?;
    Ok(apps)
}

#[tauri::command]
pub async fn trigger_ram_trim_now(
    state: State<'_, GamingModeState>,
) -> Result<RamTrimResult, String> {
    let result = tokio::task::spawn_blocking(win32::trim_zephord_working_set)
        .await
        .map_err(|err| format!("Không thể tối ưu RAM lúc này: {err}"))?;

    let mut inner = write_inner(&state.0);
    inner.last_ram_mb = result.after_mb;
    inner.last_trim_at = Some(Instant::now());

    Ok(result)
}

/// Đồng bộ mức RAM WebView2 (`LOW`/`NORMAL`) trên luồng chính theo trạng thái mới nhất.
pub fn sync_webview_memory_mode(app: &AppHandle) {
    win32::sync_webview_low_memory(app);
}

#[cfg(target_os = "windows")]
pub fn get_zephord_tree_pids() -> HashSet<u32> {
    win32::get_zephord_tree_pids()
}

/// Hạ mức RAM WebView2 xuống `LOW` và xả nhẹ working set khi cửa sổ ẩn xuống khay hệ thống
/// (chỉ áp dụng nếu không đang chia sẻ màn hình, gọi thoại hoặc bật webcam).
pub fn apply_tray_hidden_memory_mode(app: AppHandle) {
    win32::sync_webview_low_memory(&app);

    let state = app.state::<GamingModeState>().0.clone();
    tauri::async_runtime::spawn(async move {
        let should_trim = {
            let inner = read_inner(&state);
            !inner.is_media_active() && !is_main_window_visible(&app)
        };

        if !should_trim {
            return;
        }

        let app_for_trim = app.clone();
        if let Ok(Some(res)) = tokio::task::spawn_blocking(move || {
            win32::trim_zephord_working_set_if_hidden(&app_for_trim)
        })
        .await
        {
            let mut inner = write_inner(&state);
            inner.last_ram_mb = res.after_mb;
            inner.last_trim_at = Some(Instant::now());
        }
    });
}

/// Khôi phục mức RAM WebView2 về `NORMAL` khi người dùng mở lại cửa sổ từ khay hệ thống
/// (chỉ áp dụng nếu Gaming Mode hiện đang tắt).
pub fn restore_tray_memory_mode(app: AppHandle) {
    win32::sync_webview_low_memory(&app);
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn unreal_client_shipping_resolves_install_folder_name() {
        assert_eq!(
            win32::clean_game_name_from_path(
                r"D:\SteamLibrary\steamapps\common\Palworld\Pal\Binaries\Win64\Client-Win64-Shipping.exe",
                "Client-Win64-Shipping.exe",
            ),
            "Palworld"
        );
        assert_eq!(
            win32::clean_game_name_from_path(
                r"C:\Games\Wuthering Waves\Client\Binaries\Win64\Client-Win64-Shipping.exe",
                "Client-Win64-Shipping.exe",
            ),
            "Wuthering Waves"
        );
    }

    #[test]
    fn transition_guard_skips_unchanged_state() {
        let mut inner = GamingModeInner::default();
        assert!(!has_gaming_transition(&inner, None));

        let game = DetectedGame {
            name: "Palworld".to_string(),
            exe: "Client-Win64-Shipping.exe".to_string(),
        };
        assert!(has_gaming_transition(&inner, Some(&game)));

        inner.active = true;
        inner.detected_game_name = Some("Palworld".to_string());
        inner.detected_exe = Some("Client-Win64-Shipping.exe".to_string());
        assert!(!has_gaming_transition(&inner, Some(&game)));
    }

    #[test]
    fn share_activity_without_auto_enabled_detects_game_but_keeps_active_false() {
        let mut inner = GamingModeInner {
            auto_enabled: false,
            share_activity: true,
            last_ram_mb: 142,
            ..GamingModeInner::default()
        };

        let game = DetectedGame {
            name: "Valorant".to_string(),
            exe: "VALORANT-Win64-Shipping.exe".to_string(),
        };

        assert!(has_gaming_transition(&inner, Some(&game)));
        assert!(!next_active_state(&inner, Some(&game)));

        let changed = apply_detection_state(&mut inner, Some(&game), None);
        assert!(changed);
        assert!(!inner.active);
        assert_eq!(inner.detected_game_name.as_deref(), Some("Valorant"));
        assert_eq!(
            inner.detected_exe.as_deref(),
            Some("VALORANT-Win64-Shipping.exe")
        );
        assert_eq!(inner.last_ram_mb, 142);
        assert_eq!(inner.peak_ram_before_gaming_mb, None);
        assert!(!has_gaming_transition(&inner, Some(&game)));

        inner.share_activity = false;
        assert!(has_gaming_transition(&inner, None));
        let cleared = apply_detection_state(&mut inner, None, None);
        assert!(cleared);
        assert!(!inner.active);
        assert_eq!(inner.detected_game_name, None);
        assert_eq!(inner.detected_exe, None);
    }
}
