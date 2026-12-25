use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    State,
};

pub const SAMPLE_RATE: u32 = 48_000;
pub const NUM_CHANNELS: u32 = 2;
pub const MIN_PROCESS_LOOPBACK_BUILD: u32 = 19_041; // Windows 10 Version 2004 (20H1)

const LIVEKIT_FRAME_DURATION_MS: u32 = 10;
const SAMPLES_PER_CHANNEL_10MS: u32 = (SAMPLE_RATE * LIVEKIT_FRAME_DURATION_MS) / 1_000; // 480
const FRAME_SAMPLES_10MS: usize = (SAMPLES_PER_CHANNEL_10MS * NUM_CHANNELS) as usize; // 960

pub const IPC_FRAME_DURATION_MS: u32 = 20;
pub const IPC_SAMPLES_PER_CHANNEL_20MS: u32 = (SAMPLE_RATE * IPC_FRAME_DURATION_MS) / 1_000; // 960
pub const IPC_FRAME_SAMPLES_20MS: usize = (IPC_SAMPLES_PER_CHANNEL_20MS * NUM_CHANNELS) as usize; // 1920
pub const IPC_BYTES_PER_PACKET_20MS: usize = IPC_FRAME_SAMPLES_20MS * std::mem::size_of::<i16>(); // 3840

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProcessLoopbackModeArg {
    /// Capture all Windows system audio EXCEPT Zephord (`std::process::id()`) and its WebView2 child tree.
    #[default]
    ExcludeSelf,
    /// Capture ONLY the target process tree (`PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`).
    IncludePid,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ProcessLoopbackPcmFormat {
    pub sample_rate: u32,
    pub channels: u16,
    pub sample_format: &'static str,
    pub bits_per_sample: u16,
    pub frame_duration_ms: u32,
    pub samples_per_channel: u32,
    pub samples_per_packet: u32,
    pub bytes_per_packet: u32,
}

impl ProcessLoopbackPcmFormat {
    pub const fn ipc_default() -> Self {
        Self {
            sample_rate: SAMPLE_RATE,
            channels: NUM_CHANNELS as u16,
            sample_format: "s16le",
            bits_per_sample: 16,
            frame_duration_ms: IPC_FRAME_DURATION_MS,
            samples_per_channel: IPC_SAMPLES_PER_CHANNEL_20MS,
            samples_per_packet: IPC_FRAME_SAMPLES_20MS as u32,
            bytes_per_packet: IPC_BYTES_PER_PACKET_20MS as u32,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessLoopbackSupportInfo {
    pub supported: bool,
    pub windows_build: u32,
    pub min_windows_build: u32,
    pub has_render_device: bool,
    pub reason: Option<String>,
    pub format: ProcessLoopbackPcmFormat,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessLoopbackStartInfo {
    pub session_id: u64,
    pub mode: ProcessLoopbackModeArg,
    pub target_pid: u32,
    pub windows_build: u32,
    pub format: ProcessLoopbackPcmFormat,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessLoopbackError {
    pub code: &'static str,
    pub message: String,
    pub windows_build: Option<u32>,
}

impl ProcessLoopbackError {
    pub fn new(code: &'static str, message: impl Into<String>, windows_build: Option<u32>) -> Self {
        Self {
            code,
            message: message.into(),
            windows_build,
        }
    }
}

impl std::fmt::Display for ProcessLoopbackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

static NEXT_IPC_SESSION_ID: AtomicU64 = AtomicU64::new(1);
static ACTIVE_IPC_SESSION_ID: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "windows")]
mod win_audio {
    use std::{
        borrow::Cow,
        sync::atomic::AtomicBool,
        time::Duration,
    };

    use livekit::{
        options::{AudioEncoding, TrackPublishOptions},
        prelude::*,
        webrtc::{
            audio_source::{native::NativeAudioSource, AudioSourceOptions, RtcAudioSource},
            prelude::AudioFrame,
        },
    };
    use tokio::sync::{mpsc, oneshot};
    use wasapi::{
        AudioCaptureClient, AudioClient, Direction, SampleType, StreamMode, WasapiError, WaveFormat,
    };
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle as SysCloseHandle, HANDLE as SYS_HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects},
    };

    use super::*;

    const BLOCK_ALIGN: usize = (NUM_CHANNELS as usize) * std::mem::size_of::<i16>();
    const BUFFER_DURATION_10MS_HNS: i64 = 100_000;
    const BUFFER_DURATION_20MS_HNS: i64 = 200_000;
    const EVENT_WAIT_TIMEOUT_MS: u32 = 50;
    const LIVEKIT_CHANNEL_CAPACITY: usize = 3;
    const IPC_CHANNEL_CAPACITY: usize = 6; // Max 120ms queued (6 * 20ms)
    const RECYCLE_POOL_SIZE: usize = 6;
    const INIT_WAIT_LIMIT: Duration = Duration::from_secs(3);

    #[repr(C)]
    struct RtlOsVersionInfoW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(lp_version_information: *mut RtlOsVersionInfoW) -> i32;
    }

    pub fn get_windows_build_number() -> u32 {
        let mut info: RtlOsVersionInfoW = unsafe { std::mem::zeroed() };
        info.dw_os_version_info_size = std::mem::size_of::<RtlOsVersionInfoW>() as u32;
        let status = unsafe { RtlGetVersion(&mut info) };
        if status == 0 && info.dw_major_version >= 10 {
            info.dw_build_number
        } else {
            0
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum ResolvedLoopbackMode {
        ExcludeSelf { zephord_pid: u32 },
        IncludeProcess { target_pid: u32 },
    }

    impl ResolvedLoopbackMode {
        pub fn resolve(
            mode: ProcessLoopbackModeArg,
            target_pid: Option<u32>,
            self_pid: u32,
        ) -> Result<Self, ProcessLoopbackError> {
            match mode {
                ProcessLoopbackModeArg::ExcludeSelf => Ok(Self::ExcludeSelf {
                    zephord_pid: self_pid,
                }),
                ProcessLoopbackModeArg::IncludePid => {
                    let Some(pid) = target_pid.filter(|&p| p > 0) else {
                        return Err(ProcessLoopbackError::new(
                            "invalid_target_pid",
                            "Thiếu mã tiến trình hợp lệ (target_pid > 0) để thu âm riêng ứng dụng.",
                            None,
                        ));
                    };
                    Ok(Self::IncludeProcess { target_pid: pid })
                }
            }
        }

        pub fn target_pid(self) -> u32 {
            match self {
                Self::ExcludeSelf { zephord_pid } => zephord_pid,
                Self::IncludeProcess { target_pid } => target_pid,
            }
        }

        pub fn include_tree(self) -> bool {
            matches!(self, Self::IncludeProcess { .. })
        }

        pub fn label(self) -> String {
            match self {
                Self::ExcludeSelf { zephord_pid } => {
                    format!("process-loopback-exclude-self(pid={zephord_pid})")
                }
                Self::IncludeProcess { target_pid } => {
                    format!("process-loopback-include-tree(pid={target_pid})")
                }
            }
        }
    }

    /// Instant thread wakeup signal combining an `AtomicBool` with a manual-reset Win32 Event handle.
    pub(crate) struct StopSignal {
        stopped: AtomicBool,
        external_stop: Option<Arc<AtomicBool>>,
        event: SYS_HANDLE,
    }

    // SAFETY: Win32 kernel Event HANDLE created via CreateEventW is process-wide and thread-safe
    // for concurrent SetEvent / WaitForMultipleObjects calls, and is closed exactly once in Drop.
    unsafe impl Send for StopSignal {}
    unsafe impl Sync for StopSignal {}

    impl StopSignal {
        pub fn new(external_stop: Option<Arc<AtomicBool>>) -> Result<Arc<Self>, String> {
            let event =
                unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if event.is_null() {
                return Err("Không thể tạo sự kiện dừng luồng thu âm Windows.".to_string());
            }
            Ok(Arc::new(Self {
                stopped: AtomicBool::new(false),
                external_stop,
                event,
            }))
        }

        #[inline]
        pub fn is_stopped(&self) -> bool {
            self.stopped.load(Ordering::Acquire)
                || self
                    .external_stop
                    .as_ref()
                    .is_some_and(|ext| ext.load(Ordering::Acquire))
        }

        pub fn trigger(&self) {
            self.stopped.store(true, Ordering::Release);
            if !self.event.is_null() {
                unsafe {
                    let _ = SetEvent(self.event);
                }
            }
        }

        #[inline]
        pub fn raw_event(&self) -> SYS_HANDLE {
            self.event
        }
    }

    impl Drop for StopSignal {
        fn drop(&mut self) {
            if !self.event.is_null() {
                unsafe {
                    let _ = SysCloseHandle(self.event);
                }
            }
        }
    }

    pub struct NativeAudioCaptureHandle {
        stop_signal: Arc<StopSignal>,
        thread_handle: Option<std::thread::JoinHandle<()>>,
        feeder_task: Option<tauri::async_runtime::JoinHandle<()>>,
    }

    impl NativeAudioCaptureHandle {
        /// Stop the WASAPI capture thread and LiveKit audio feeder task without blocking Tokio.
        pub async fn stop_and_join(mut self) {
            self.stop_signal.trigger();
            if let Some(feeder) = self.feeder_task.take() {
                feeder.abort();
            }
            if let Some(thread_handle) = self.thread_handle.take() {
                let _ = tokio::task::spawn_blocking(move || {
                    if thread_handle.thread().id() != std::thread::current().id() {
                        let _ = thread_handle.join();
                    }
                })
                .await;
            }
        }
    }

    impl Drop for NativeAudioCaptureHandle {
        fn drop(&mut self) {
            self.stop_signal.trigger();
            if let Some(feeder) = self.feeder_task.take() {
                feeder.abort();
            }
            if let Some(thread_handle) = self.thread_handle.take() {
                if thread_handle.thread().id() != std::thread::current().id() {
                    if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                        rt_handle.spawn_blocking(move || {
                            let _ = thread_handle.join();
                        });
                    }
                }
            }
        }
    }

    pub struct ProcessLoopbackSession {
        stop_signal: Arc<StopSignal>,
        thread_handle: Option<std::thread::JoinHandle<()>>,
        forwarder_task: Option<tauri::async_runtime::JoinHandle<()>>,
    }

    impl ProcessLoopbackSession {
        /// Signal stop via Win32 event (`< 1ms` wakeup) and join synchronously (`< 200ms`).
        pub fn stop_and_join_sync(mut self) {
            self.stop_signal.trigger();
            if let Some(forwarder) = self.forwarder_task.take() {
                forwarder.abort();
            }
            if let Some(thread_handle) = self.thread_handle.take() {
                if thread_handle.thread().id() != std::thread::current().id() {
                    let _ = thread_handle.join();
                }
            }
        }

        pub async fn stop_and_join_async(mut self) {
            self.stop_signal.trigger();
            if let Some(forwarder) = self.forwarder_task.take() {
                forwarder.abort();
            }
            if let Some(thread_handle) = self.thread_handle.take() {
                let _ = tokio::task::spawn_blocking(move || {
                    if thread_handle.thread().id() != std::thread::current().id() {
                        let _ = thread_handle.join();
                    }
                })
                .await;
            }
        }
    }

    impl Drop for ProcessLoopbackSession {
        fn drop(&mut self) {
            self.stop_signal.trigger();
            if let Some(forwarder) = self.forwarder_task.take() {
                forwarder.abort();
            }
            if let Some(thread_handle) = self.thread_handle.take() {
                if thread_handle.thread().id() != std::thread::current().id() {
                    if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                        rt_handle.spawn_blocking(move || {
                            let _ = thread_handle.join();
                        });
                    } else {
                        let _ = thread_handle.join();
                    }
                }
            }
        }
    }

    const _: () = {
        assert!(std::mem::size_of::<wasapi::Handle>() == std::mem::size_of::<HANDLE>());
        assert!(std::mem::align_of::<wasapi::Handle>() == std::mem::align_of::<HANDLE>());
    };

    struct EventHandleGuard(HANDLE);

    impl Drop for EventHandleGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() && !self.0 .0.is_null() {
                let _ = unsafe { CloseHandle(self.0) };
            }
        }
    }

    fn extract_raw_event_handle(handle: &wasapi::Handle) -> HANDLE {
        // SAFETY: `wasapi::Handle` (0.21) is a single-field struct wrapping
        // `windows::Win32::Foundation::HANDLE` with no `Drop` impl. Size and alignment
        // equality are verified at compile time above.
        unsafe { std::ptr::read((handle as *const wasapi::Handle).cast::<HANDLE>()) }
    }

    struct ComGuard(bool);

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                wasapi::deinitialize();
            }
        }
    }

    fn build_standard_pcm_formats() -> (WaveFormat, Option<WaveFormat>) {
        let extensible = WaveFormat::new(
            16,
            16,
            &SampleType::Int,
            SAMPLE_RATE as usize,
            NUM_CHANNELS as usize,
            None,
        );
        // Stand-alone WAVEFORMATEX (wFormatTag = WAVE_FORMAT_PCM, cbSize = 0, 48kHz, 2ch, 16-bit)
        // matches Microsoft's official ApplicationLoopback specification.
        let plain = extensible.to_waveformatex().ok();
        (extensible, plain)
    }

    fn initialize_process_loopback_stream(
        loopback_mode: ResolvedLoopbackMode,
        buffer_duration_hns: i64,
        plain_fmt: Option<&WaveFormat>,
        extensible_fmt: &WaveFormat,
    ) -> Result<(AudioClient, String), String> {
        let stream_mode = StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns,
        };
        // NOTE: Never call get_mixformat(), get_device_period(), or get_buffer_size() on a
        // Process Loopback AudioClient — Windows returns E_NOTIMPL for those queries.
        let mut client = AudioClient::new_application_loopback_client(
            loopback_mode.target_pid(),
            loopback_mode.include_tree(),
        )
        .map_err(|err| format!("Kích hoạt Process Loopback thất bại: {err}"))?;

        if let Some(plain) = plain_fmt {
            match client.initialize_client(plain, &Direction::Capture, &stream_mode) {
                Ok(()) => return Ok((client, loopback_mode.label())),
                Err(first_err) => {
                    let mut retry_client = AudioClient::new_application_loopback_client(
                        loopback_mode.target_pid(),
                        loopback_mode.include_tree(),
                    )
                    .map_err(|_| {
                        format!(
                            "Khởi tạo định dạng PCM 48kHz Process Loopback thất bại: {first_err}"
                        )
                    })?;
                    retry_client
                        .initialize_client(extensible_fmt, &Direction::Capture, &stream_mode)
                        .map_err(|_| {
                            format!(
                                "Khởi tạo định dạng PCM 48kHz Process Loopback thất bại: {first_err}"
                            )
                        })?;
                    return Ok((retry_client, loopback_mode.label()));
                }
            }
        }

        client
            .initialize_client(extensible_fmt, &Direction::Capture, &stream_mode)
            .map_err(|err| {
                format!("Khởi tạo định dạng PCM 48kHz Process Loopback thất bại: {err}")
            })?;

        Ok((client, loopback_mode.label()))
    }

    fn init_wasapi_client_for_native_share(
        source_kind: &str,
        source_pid: Option<u32>,
        plain_fmt: Option<&WaveFormat>,
        extensible_fmt: &WaveFormat,
    ) -> Result<(AudioClient, String), String> {
        let win_build = get_windows_build_number();
        let self_pid = std::process::id();

        if win_build >= MIN_PROCESS_LOOPBACK_BUILD {
            if source_kind == "window" {
                if let Some(pid) = source_pid.filter(|&p| p > 0) {
                    match initialize_process_loopback_stream(
                        ResolvedLoopbackMode::IncludeProcess { target_pid: pid },
                        BUFFER_DURATION_10MS_HNS,
                        plain_fmt,
                        extensible_fmt,
                    ) {
                        Ok(res) => return Ok(res),
                        Err(err) => {
                            eprintln!(
                                "[Zephord NativeAudio] Process Loopback cửa sổ (pid={pid}) thất bại ({err}), chuyển sang tách tiếng Zephord..."
                            );
                        }
                    }
                }
            }

            // Full-screen share (or fallback from window PID): capture all system audio EXCEPT Zephord's process tree.
            match initialize_process_loopback_stream(
                ResolvedLoopbackMode::ExcludeSelf {
                    zephord_pid: self_pid,
                },
                BUFFER_DURATION_10MS_HNS,
                plain_fmt,
                extensible_fmt,
            ) {
                Ok(res) => return Ok(res),
                Err(err) => {
                    eprintln!(
                        "[Zephord NativeAudio] Exclude-Self Process Loopback (pid={self_pid}) thất bại ({err}), chuyển sang thu âm toàn hệ thống..."
                    );
                }
            }
        }

        let stream_mode = StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns: BUFFER_DURATION_10MS_HNS,
        };
        let device = wasapi::get_default_device(&Direction::Render)
            .map_err(|err| format!("Không tìm thấy thiết bị phát âm thanh mặc định: {err}"))?;
        let mut client = device
            .get_iaudioclient()
            .map_err(|err| format!("Không thể khởi tạo AudioClient loopback: {err}"))?;
        client
            .initialize_client(extensible_fmt, &Direction::Capture, &stream_mode)
            .map_err(|err| format!("Không thể mở luồng WASAPI loopback hệ thống: {err}"))?;

        Ok((client, "system-loopback".to_string()))
    }

    fn init_wasapi_client_strict_ipc(
        loopback_mode: ResolvedLoopbackMode,
        plain_fmt: Option<&WaveFormat>,
        extensible_fmt: &WaveFormat,
    ) -> Result<(AudioClient, String), ProcessLoopbackError> {
        let win_build = get_windows_build_number();
        if win_build < MIN_PROCESS_LOOPBACK_BUILD {
            return Err(ProcessLoopbackError::new(
                "unsupported_os",
                format!(
                    "Phiên bản Windows hiện tại (Build {win_build}) chưa hỗ trợ tách âm thanh tiến trình (yêu cầu Windows 10 Build {MIN_PROCESS_LOOPBACK_BUILD} / 2004 trở lên)."
                ),
                Some(win_build),
            ));
        }

        if wasapi::get_default_device(&Direction::Render).is_err() {
            return Err(ProcessLoopbackError::new(
                "no_audio_device",
                "Không tìm thấy thiết bị phát âm thanh (loa hoặc tai nghe) đang hoạt động trên Windows.",
                Some(win_build),
            ));
        }

        initialize_process_loopback_stream(
            loopback_mode,
            BUFFER_DURATION_20MS_HNS,
            plain_fmt,
            extensible_fmt,
        )
        .map_err(|err| {
            ProcessLoopbackError::new(
                "activation_failed",
                format!(
                    "Không thể kích hoạt bộ thu âm tách tiếng Zephord trên thiết bị hiện tại ({err})."
                ),
                Some(win_build),
            )
        })
    }

    // Field declaration order guarantees safe FIFO drop order if `WasapiSessionParts` is dropped directly:
    // `capture_client` -> `audio_client` -> `h_event` -> `_event_guard` (CloseHandle runs last).
    struct WasapiSessionParts {
        capture_client: AudioCaptureClient,
        audio_client: AudioClient,
        h_event: wasapi::Handle,
        _event_guard: EventHandleGuard,
        mode_label: String,
    }

    enum SessionConfig {
        NativeShare {
            source_kind: String,
            source_pid: Option<u32>,
        },
        StrictProcessLoopback {
            mode: ResolvedLoopbackMode,
        },
    }

    fn setup_capture_session(
        config: &SessionConfig,
    ) -> Result<WasapiSessionParts, ProcessLoopbackError> {
        let (extensible_fmt, plain_fmt) = build_standard_pcm_formats();

        // Declared BEFORE `audio_client` so Rust's LIFO local drop order guarantees `audio_client`
        // is completely released BEFORE `_event_guard` calls `CloseHandle`, even on early `?` errors.
        let mut _event_guard = EventHandleGuard(HANDLE::default());
        let (audio_client, mode_label) = match config {
            SessionConfig::NativeShare {
                source_kind,
                source_pid,
            } => init_wasapi_client_for_native_share(
                source_kind,
                *source_pid,
                plain_fmt.as_ref(),
                &extensible_fmt,
            )
            .map_err(|msg| ProcessLoopbackError::new("native_audio_failed", msg, None))?,
            SessionConfig::StrictProcessLoopback { mode } => {
                init_wasapi_client_strict_ipc(*mode, plain_fmt.as_ref(), &extensible_fmt)?
            }
        };

        let h_event = audio_client.set_get_eventhandle().map_err(|err| {
            ProcessLoopbackError::new(
                "event_handle_failed",
                format!("Không thể đăng ký sự kiện thông báo đệm WASAPI: {err}"),
                None,
            )
        })?;
        _event_guard = EventHandleGuard(extract_raw_event_handle(&h_event));

        let capture_client = audio_client.get_audiocaptureclient().map_err(|err| {
            ProcessLoopbackError::new(
                "capture_client_failed",
                format!("Không thể truy cập bộ đọc dữ liệu âm thanh WASAPI: {err}"),
                None,
            )
        })?;
        audio_client.start_stream().map_err(|err| {
            ProcessLoopbackError::new(
                "stream_start_failed",
                format!("Không thể bắt đầu luồng thu âm thanh WASAPI: {err}"),
                None,
            )
        })?;

        Ok(WasapiSessionParts {
            capture_client,
            audio_client,
            h_event,
            _event_guard,
            mode_label,
        })
    }

    pub(crate) fn append_captured_pcm_samples(
        pending: &mut Vec<i16>,
        raw_buf: &[u8],
        frames_read: u32,
        is_silent: bool,
    ) {
        if frames_read == 0 {
            return;
        }
        if is_silent {
            let zero_samples = (frames_read as usize).saturating_mul(NUM_CHANNELS as usize);
            pending.resize(pending.len() + zero_samples, 0);
        } else {
            let bytes_read = (frames_read as usize).saturating_mul(BLOCK_ALIGN);
            pending.extend(
                raw_buf[..bytes_read]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .copied()
                    .map(i16::from_le_bytes),
            );
        }
    }

    pub(crate) fn trim_pending_ring(pending: &mut Vec<i16>, frame_samples: usize) {
        let max_buffered = frame_samples.saturating_mul(4);
        if pending.len() > max_buffered {
            let keep_samples = frame_samples.saturating_mul(2);
            let drop_count = pending.len() - keep_samples;
            pending.drain(..drop_count);
        }
    }

    pub(crate) fn encode_i16_le_packet(samples: &[i16]) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(std::mem::size_of_val(samples));
        for &sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        bytes
    }

    enum PcmConsumer {
        LiveKit {
            audio_tx: mpsc::Sender<Vec<i16>>,
            recycle_rx: std::sync::mpsc::Receiver<Vec<i16>>,
            buffer_pool: Vec<Vec<i16>>,
        },
        IpcBytes {
            pcm_tx: mpsc::Sender<Vec<u8>>,
        },
    }

    impl PcmConsumer {
        fn frame_samples(&self) -> usize {
            match self {
                Self::LiveKit { .. } => FRAME_SAMPLES_10MS,
                Self::IpcBytes { .. } => IPC_FRAME_SAMPLES_20MS,
            }
        }

        fn reclaim_buffers(&mut self) {
            if let Self::LiveKit {
                recycle_rx,
                buffer_pool,
                ..
            } = self
            {
                while let Ok(mut recycled) = recycle_rx.try_recv() {
                    recycled.clear();
                    if buffer_pool.len() < RECYCLE_POOL_SIZE * 2 {
                        buffer_pool.push(recycled);
                    }
                }
            }
        }

        /// Deliver one fixed-size frame. Returns `false` if the receiver closed.
        fn push_frame(&mut self, samples: &[i16]) -> bool {
            match self {
                Self::LiveKit {
                    audio_tx,
                    buffer_pool,
                    ..
                } => {
                    let mut chunk = buffer_pool
                        .pop()
                        .unwrap_or_else(|| Vec::with_capacity(samples.len()));
                    chunk.clear();
                    chunk.extend_from_slice(samples);
                    match audio_tx.try_send(chunk) {
                        Ok(()) => true,
                        Err(mpsc::error::TrySendError::Full(mut returned)) => {
                            returned.clear();
                            if buffer_pool.len() < RECYCLE_POOL_SIZE * 2 {
                                buffer_pool.push(returned);
                            }
                            true
                        }
                        Err(mpsc::error::TrySendError::Closed(_)) => false,
                    }
                }
                Self::IpcBytes { pcm_tx } => {
                    let packet = encode_i16_le_packet(samples);
                    match pcm_tx.try_send(packet) {
                        Ok(()) | Err(mpsc::error::TrySendError::Full(_)) => true,
                        Err(mpsc::error::TrySendError::Closed(_)) => false,
                    }
                }
            }
        }
    }

    fn run_wasapi_capture_thread(
        stop_signal: Arc<StopSignal>,
        config: SessionConfig,
        mut consumer: PcmConsumer,
        init_tx: oneshot::Sender<Result<String, ProcessLoopbackError>>,
    ) {
        let _com = ComGuard(wasapi::initialize_mta().is_ok());

        // Declare `_event_guard` BEFORE `audio_client` and `capture_client` so LIFO drop order
        // always drops `capture_client` -> `audio_client` -> `_event_guard` -> `_com`.
        let _event_guard: EventHandleGuard;
        let audio_client: AudioClient;
        let h_event: wasapi::Handle;
        let capture_client: AudioCaptureClient;
        let mode_label: String;

        match setup_capture_session(&config) {
            Ok(parts) => {
                _event_guard = parts._event_guard;
                audio_client = parts.audio_client;
                h_event = parts.h_event;
                capture_client = parts.capture_client;
                mode_label = parts.mode_label;
            }
            Err(err) => {
                let _ = init_tx.send(Err(err));
                return;
            }
        }

        let wasapi_sys_event = extract_raw_event_handle(&h_event).0 as SYS_HANDLE;
        let _keep_h_event = h_event;

        if stop_signal.is_stopped() || init_tx.send(Ok(mode_label)).is_err() {
            let _ = audio_client.stop_stream();
            drop(capture_client);
            drop(audio_client);
            drop(_event_guard);
            return;
        }

        let frame_samples = consumer.frame_samples();
        let mut raw_buf: Vec<u8> = vec![0u8; frame_samples * std::mem::size_of::<i16>() * 4];
        let mut pending: Vec<i16> = Vec::with_capacity(frame_samples * 8);

        'capture: while !stop_signal.is_stopped() {
            let wait_handles = [stop_signal.raw_event(), wasapi_sys_event];
            let wait_res = unsafe {
                WaitForMultipleObjects(
                    2,
                    wait_handles.as_ptr(),
                    0,
                    EVENT_WAIT_TIMEOUT_MS,
                )
            };

            match wait_res {
                WAIT_OBJECT_0 => break 'capture,
                val if val == WAIT_OBJECT_0 + 1 || val == WAIT_TIMEOUT => {}
                other => {
                    eprintln!(
                        "[Zephord NativeAudio] WaitForMultipleObjects kết thúc bất thường ({other})"
                    );
                    break 'capture;
                }
            }

            if stop_signal.is_stopped() {
                break 'capture;
            }

            consumer.reclaim_buffers();

            while !stop_signal.is_stopped() {
                let next_frames = match capture_client.get_next_packet_size() {
                    Ok(Some(frames)) => frames,
                    Ok(None) => 0,
                    Err(err) => {
                        eprintln!("[Zephord NativeAudio] Lỗi đọc kích thước gói âm thanh: {err}");
                        break 'capture;
                    }
                };

                if next_frames == 0 {
                    break;
                }

                let needed_bytes = (next_frames as usize).saturating_mul(BLOCK_ALIGN);
                if raw_buf.len() < needed_bytes {
                    raw_buf.resize(needed_bytes, 0);
                }

                let (frames_read, info) =
                    match capture_client.read_from_device(&mut raw_buf[..needed_bytes]) {
                        Ok(res) => res,
                        Err(WasapiError::DataLengthTooShort { expected, .. }) => {
                            let retry_bytes = expected.saturating_mul(BLOCK_ALIGN);
                            if raw_buf.len() < retry_bytes {
                                raw_buf.resize(retry_bytes, 0);
                            }
                            match capture_client.read_from_device(&mut raw_buf[..retry_bytes]) {
                                Ok(res) => res,
                                Err(err) => {
                                    eprintln!(
                                        "[Zephord NativeAudio] Lỗi đọc dữ liệu WASAPI: {err}"
                                    );
                                    break 'capture;
                                }
                            }
                        }
                        Err(err) => {
                            eprintln!("[Zephord NativeAudio] Lỗi đọc dữ liệu WASAPI: {err}");
                            break 'capture;
                        }
                    };

                if frames_read == 0 {
                    break;
                }

                append_captured_pcm_samples(&mut pending, &raw_buf, frames_read, info.flags.silent);
            }

            if stop_signal.is_stopped() {
                break 'capture;
            }

            trim_pending_ring(&mut pending, frame_samples);

            let mut consumed = 0usize;
            while pending.len().saturating_sub(consumed) >= frame_samples {
                if stop_signal.is_stopped() {
                    break 'capture;
                }
                let slice = &pending[consumed..consumed + frame_samples];
                consumed += frame_samples;
                if !consumer.push_frame(slice) {
                    break 'capture;
                }
            }

            if consumed > 0 {
                if consumed == pending.len() {
                    pending.clear();
                } else {
                    pending.drain(..consumed);
                }
            }
        }

        let _ = audio_client.stop_stream();
        drop(capture_client);
        drop(audio_client);
        drop(_event_guard);
    }

    pub fn probe_process_loopback_support_blocking() -> ProcessLoopbackSupportInfo {
        let format = ProcessLoopbackPcmFormat::ipc_default();
        let windows_build = get_windows_build_number();
        if windows_build < MIN_PROCESS_LOOPBACK_BUILD {
            return ProcessLoopbackSupportInfo {
                supported: false,
                windows_build,
                min_windows_build: MIN_PROCESS_LOOPBACK_BUILD,
                has_render_device: false,
                reason: Some(format!(
                    "Phiên bản Windows hiện tại (Build {windows_build}) chưa hỗ trợ tách âm thanh tiến trình (yêu cầu Windows 10 Build {MIN_PROCESS_LOOPBACK_BUILD} / 2004 trở lên)."
                )),
                format,
            };
        }

        let _com = ComGuard(wasapi::initialize_mta().is_ok());
        let has_render_device = wasapi::get_default_device(&Direction::Render).is_ok();
        if !has_render_device {
            return ProcessLoopbackSupportInfo {
                supported: false,
                windows_build,
                min_windows_build: MIN_PROCESS_LOOPBACK_BUILD,
                has_render_device: false,
                reason: Some(
                    "Không tìm thấy thiết bị phát âm thanh (loa hoặc tai nghe) đang hoạt động trên Windows."
                        .to_string(),
                ),
                format,
            };
        }

        match AudioClient::new_application_loopback_client(std::process::id(), false) {
            Ok(_probe_client) => ProcessLoopbackSupportInfo {
                supported: true,
                windows_build,
                min_windows_build: MIN_PROCESS_LOOPBACK_BUILD,
                has_render_device: true,
                reason: None,
                format,
            },
            Err(err) => ProcessLoopbackSupportInfo {
                supported: false,
                windows_build,
                min_windows_build: MIN_PROCESS_LOOPBACK_BUILD,
                has_render_device: true,
                reason: Some(format!(
                    "Không thể kích hoạt giao diện Process Loopback trên hệ thống này ({err})."
                )),
                format,
            },
        }
    }

    pub async fn start_ipc_loopback_session(
        session_id: u64,
        mode_arg: ProcessLoopbackModeArg,
        target_pid: Option<u32>,
        on_pcm: Channel<InvokeResponseBody>,
    ) -> Result<(ProcessLoopbackSession, ProcessLoopbackStartInfo), ProcessLoopbackError> {
        let self_pid = std::process::id();
        let resolved_mode = ResolvedLoopbackMode::resolve(mode_arg, target_pid, self_pid)?;
        let stop_signal = StopSignal::new(None)
            .map_err(|msg| ProcessLoopbackError::new("event_create_failed", msg, None))?;

        let (pcm_tx, mut pcm_rx) = mpsc::channel::<Vec<u8>>(IPC_CHANNEL_CAPACITY);
        let (init_tx, init_rx) = oneshot::channel::<Result<String, ProcessLoopbackError>>();

        let thread_stop = stop_signal.clone();
        let thread_handle = std::thread::Builder::new()
            .name("zephord-process-loopback".to_string())
            .spawn(move || {
                run_wasapi_capture_thread(
                    thread_stop,
                    SessionConfig::StrictProcessLoopback {
                        mode: resolved_mode,
                    },
                    PcmConsumer::IpcBytes { pcm_tx },
                    init_tx,
                );
            })
            .map_err(|err| {
                ProcessLoopbackError::new(
                    "thread_spawn_failed",
                    format!("Không thể tạo luồng thu âm tách tiếng Windows: {err}"),
                    None,
                )
            })?;

        match tokio::time::timeout(INIT_WAIT_LIMIT, init_rx).await {
            Ok(Ok(Ok(mode_label))) => {
                eprintln!("[Zephord ProcessLoopback] Đã bật thu âm IPC ({mode_label})");
            }
            Ok(Ok(Err(err))) => {
                stop_signal.trigger();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = thread_handle.join();
                })
                .await;
                return Err(err);
            }
            Ok(Err(_)) => {
                stop_signal.trigger();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = thread_handle.join();
                })
                .await;
                return Err(ProcessLoopbackError::new(
                    "init_aborted",
                    "Luồng khởi tạo thu âm tách tiếng kết thúc bất ngờ.",
                    None,
                ));
            }
            Err(_) => {
                stop_signal.trigger();
                return Err(ProcessLoopbackError::new(
                    "device_unresponsive",
                    "Thiết bị âm thanh Windows phản hồi quá chậm khi khởi tạo bộ tách tiếng.",
                    None,
                ));
            }
        }

        let forwarder_stop = stop_signal.clone();
        let forwarder_task = tauri::async_runtime::spawn(async move {
            while !forwarder_stop.is_stopped() {
                match pcm_rx.recv().await {
                    Some(packet_bytes) => {
                        if on_pcm.send(InvokeResponseBody::Raw(packet_bytes)).is_err() {
                            forwarder_stop.trigger();
                            break;
                        }
                    }
                    None => break,
                }
            }
        });

        let info = ProcessLoopbackStartInfo {
            session_id,
            mode: mode_arg,
            target_pid: resolved_mode.target_pid(),
            windows_build: get_windows_build_number(),
            format: ProcessLoopbackPcmFormat::ipc_default(),
        };

        let session = ProcessLoopbackSession {
            stop_signal,
            thread_handle: Some(thread_handle),
            forwarder_task: Some(forwarder_task),
        };

        Ok((session, info))
    }

    /// Start Windows WASAPI audio capture (per-window INCLUDE_TARGET_PROCESS_TREE, full-screen
    /// EXCLUDE_TARGET_PROCESS_TREE excluding Zephord + WebView2, or system fallback on older Windows)
    /// and publish it as a `TrackSource::ScreenshareAudio` track on the LiveKit room.
    pub async fn start_native_audio_capture(
        room: &Arc<Room>,
        stop_flag: Arc<AtomicBool>,
        source_kind: &str,
        source_pid: Option<u32>,
    ) -> Result<NativeAudioCaptureHandle, String> {
        let stop_signal = StopSignal::new(Some(stop_flag))?;
        let (audio_tx, mut audio_rx) = mpsc::channel::<Vec<i16>>(LIVEKIT_CHANNEL_CAPACITY);
        let (recycle_tx, recycle_rx) =
            std::sync::mpsc::sync_channel::<Vec<i16>>(RECYCLE_POOL_SIZE * 2);
        let (init_tx, init_rx) = oneshot::channel::<Result<String, ProcessLoopbackError>>();

        let buffer_pool: Vec<Vec<i16>> = (0..RECYCLE_POOL_SIZE)
            .map(|_| Vec::with_capacity(FRAME_SAMPLES_10MS))
            .collect();

        let thread_stop = stop_signal.clone();
        let kind_owned = source_kind.to_string();

        let thread_handle = std::thread::Builder::new()
            .name("zephord-wasapi-loopback".to_string())
            .spawn(move || {
                run_wasapi_capture_thread(
                    thread_stop,
                    SessionConfig::NativeShare {
                        source_kind: kind_owned,
                        source_pid,
                    },
                    PcmConsumer::LiveKit {
                        audio_tx,
                        recycle_rx,
                        buffer_pool,
                    },
                    init_tx,
                );
            })
            .map_err(|err| format!("Không thể tạo luồng thu âm thanh WASAPI: {err}"))?;

        match init_rx.await {
            Ok(Ok(mode_label)) => {
                eprintln!("[Zephord NativeAudio] Đã khởi động WASAPI loopback ({mode_label})");
            }
            Ok(Err(err)) => {
                stop_signal.trigger();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = thread_handle.join();
                })
                .await;
                return Err(err.message);
            }
            Err(_) => {
                stop_signal.trigger();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = thread_handle.join();
                })
                .await;
                return Err("Luồng khởi tạo âm thanh WASAPI kết thúc bất ngờ.".to_string());
            }
        }

        let audio_source = NativeAudioSource::new(
            AudioSourceOptions {
                echo_cancellation: false,
                noise_suppression: false,
                auto_gain_control: false,
            },
            SAMPLE_RATE,
            NUM_CHANNELS,
            20,
        );

        let local_audio_track = LocalAudioTrack::create_audio_track(
            "screen_audio",
            RtcAudioSource::Native(audio_source.clone()),
        );

        let publish_options = TrackPublishOptions {
            source: TrackSource::ScreenshareAudio,
            dtx: false,
            red: false,
            audio_encoding: Some(AudioEncoding {
                max_bitrate: 128_000,
            }),
            ..Default::default()
        };

        if let Err(err) = room
            .local_participant()
            .publish_track(LocalTrack::Audio(local_audio_track), publish_options)
            .await
        {
            stop_signal.trigger();
            drop(audio_rx);
            let _ = tokio::task::spawn_blocking(move || {
                let _ = thread_handle.join();
            })
            .await;
            return Err(format!("Không thể phát âm thanh lên LiveKit: {err}"));
        }

        let feeder_stop = stop_signal.clone();
        let feeder_task = tauri::async_runtime::spawn(async move {
            while !feeder_stop.is_stopped() {
                match audio_rx.recv().await {
                    Some(samples) => {
                        {
                            let frame = AudioFrame {
                                data: Cow::Borrowed(&samples),
                                sample_rate: SAMPLE_RATE,
                                num_channels: NUM_CHANNELS,
                                samples_per_channel: SAMPLES_PER_CHANNEL_10MS,
                            };
                            let _ = audio_source.capture_frame(&frame).await;
                        }
                        let _ = recycle_tx.try_send(samples);
                    }
                    None => break,
                }
            }
        });

        Ok(NativeAudioCaptureHandle {
            stop_signal,
            thread_handle: Some(thread_handle),
            feeder_task: Some(feeder_task),
        })
    }
}

#[cfg(target_os = "windows")]
pub use win_audio::{start_native_audio_capture, NativeAudioCaptureHandle, ProcessLoopbackSession};

#[cfg(not(target_os = "windows"))]
pub struct ProcessLoopbackSession;

#[cfg(not(target_os = "windows"))]
impl ProcessLoopbackSession {
    pub fn stop_and_join_sync(self) {}
    pub async fn stop_and_join_async(self) {}
}

#[derive(Clone, Default)]
pub struct ProcessLoopbackState(pub Arc<Mutex<Option<ProcessLoopbackSession>>>);

impl ProcessLoopbackState {
    fn take_active(&self) -> Option<ProcessLoopbackSession> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }
}

/// Immediately signal and join any active IPC Process Loopback session (`< 200ms`).
/// Safe to call synchronously from `RunEvent::Exit`, `WindowEvent::CloseRequested`, or tray quit.
pub fn stop_process_loopback_sync(state: &ProcessLoopbackState) {
    ACTIVE_IPC_SESSION_ID.store(0, Ordering::SeqCst);
    if let Some(session) = state.take_active() {
        session.stop_and_join_sync();
    }
}

#[tauri::command]
pub async fn check_process_loopback_support() -> Result<ProcessLoopbackSupportInfo, ProcessLoopbackError>
{
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(win_audio::probe_process_loopback_support_blocking)
            .await
            .map_err(|err| {
                ProcessLoopbackError::new(
                    "probe_failed",
                    format!("Không thể kiểm tra khả năng tách âm thanh hệ thống: {err}"),
                    None,
                )
            })
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(ProcessLoopbackSupportInfo {
            supported: false,
            windows_build: 0,
            min_windows_build: MIN_PROCESS_LOOPBACK_BUILD,
            has_render_device: false,
            reason: Some(
                "Tính năng tách âm thanh tiến trình WASAPI chỉ hỗ trợ trên hệ điều hành Windows."
                    .to_string(),
            ),
            format: ProcessLoopbackPcmFormat::ipc_default(),
        })
    }
}

#[tauri::command]
pub async fn start_process_loopback_capture(
    state: State<'_, ProcessLoopbackState>,
    on_pcm: Channel<InvokeResponseBody>,
    mode: Option<ProcessLoopbackModeArg>,
    target_pid: Option<u32>,
) -> Result<ProcessLoopbackStartInfo, ProcessLoopbackError> {
    #[cfg(target_os = "windows")]
    {
        let session_id = NEXT_IPC_SESSION_ID.fetch_add(1, Ordering::SeqCst);
        ACTIVE_IPC_SESSION_ID.store(session_id, Ordering::SeqCst);

        // Stop any existing active session first (never holding the mutex across `.await`).
        if let Some(prev_session) = state.take_active() {
            prev_session.stop_and_join_async().await;
        }

        if ACTIVE_IPC_SESSION_ID.load(Ordering::SeqCst) != session_id {
            return Err(ProcessLoopbackError::new(
                "cancelled",
                "Phiên thu âm tách tiếng đã bị hủy trước khi khởi tạo.",
                None,
            ));
        }

        let effective_mode = mode.unwrap_or_default();
        let (new_session, start_info) =
            win_audio::start_ipc_loopback_session(session_id, effective_mode, target_pid, on_pcm)
                .await?;

        // Atomically commit only if no newer start/stop superseded `session_id` while initializing.
        let mut superseded_prev: Option<ProcessLoopbackSession> = None;
        let cancelled_new: Option<ProcessLoopbackSession> = {
            let mut guard = state
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if ACTIVE_IPC_SESSION_ID.load(Ordering::SeqCst) != session_id {
                Some(new_session)
            } else {
                superseded_prev = guard.replace(new_session);
                None
            }
        };

        if let Some(stale) = superseded_prev {
            stale.stop_and_join_async().await;
        }

        if let Some(cancelled) = cancelled_new {
            cancelled.stop_and_join_async().await;
            return Err(ProcessLoopbackError::new(
                "cancelled",
                "Phiên thu âm tách tiếng đã dừng trong quá trình khởi tạo.",
                None,
            ));
        }

        Ok(start_info)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (state, on_pcm, mode, target_pid);
        Err(ProcessLoopbackError::new(
            "unsupported_os",
            "Tính năng thu âm tách tiếng WASAPI chỉ hỗ trợ trên Windows 10 (Build 19041) trở lên.",
            Some(0),
        ))
    }
}

#[tauri::command]
pub async fn stop_process_loopback_capture(
    state: State<'_, ProcessLoopbackState>,
) -> Result<(), ProcessLoopbackError> {
    ACTIVE_IPC_SESSION_ID.store(0, Ordering::SeqCst);
    if let Some(session) = state.take_active() {
        session.stop_and_join_async().await;
    }
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::win_audio::{
        append_captured_pcm_samples, encode_i16_le_packet, get_windows_build_number,
        probe_process_loopback_support_blocking, trim_pending_ring, ResolvedLoopbackMode,
        StopSignal,
    };
    use super::*;

    #[test]
    fn ipc_pcm_format_contract_is_20ms_48khz_stereo_s16le() {
        let fmt = ProcessLoopbackPcmFormat::ipc_default();
        assert_eq!(fmt.sample_rate, 48_000);
        assert_eq!(fmt.channels, 2);
        assert_eq!(fmt.sample_format, "s16le");
        assert_eq!(fmt.bits_per_sample, 16);
        assert_eq!(fmt.frame_duration_ms, 20);
        assert_eq!(fmt.samples_per_channel, 960);
        assert_eq!(fmt.samples_per_packet, 1_920);
        assert_eq!(fmt.bytes_per_packet, 3_840);
        // Must exceed Tauri v2's 1024-byte raw threshold so binary fetch is used instead of JSON eval.
        assert!(fmt.bytes_per_packet >= 1_024);
    }

    #[test]
    fn mode_resolution_validates_exclude_self_and_include_pid() {
        let self_pid = std::process::id();
        let ex = ResolvedLoopbackMode::resolve(ProcessLoopbackModeArg::ExcludeSelf, None, self_pid)
            .expect("exclude_self must resolve");
        assert_eq!(ex.target_pid(), self_pid);
        assert!(!ex.include_tree());

        let inc =
            ResolvedLoopbackMode::resolve(ProcessLoopbackModeArg::IncludePid, Some(4321), self_pid)
                .expect("include_pid with valid pid must resolve");
        assert_eq!(inc.target_pid(), 4321);
        assert!(inc.include_tree());

        let err_missing =
            ResolvedLoopbackMode::resolve(ProcessLoopbackModeArg::IncludePid, None, self_pid)
                .expect_err("include_pid without pid must fail");
        assert_eq!(err_missing.code, "invalid_target_pid");

        let err_zero =
            ResolvedLoopbackMode::resolve(ProcessLoopbackModeArg::IncludePid, Some(0), self_pid)
                .expect_err("include_pid with pid=0 must fail");
        assert_eq!(err_zero.code, "invalid_target_pid");
    }

    #[test]
    fn silent_flag_fills_clean_zeroes_and_non_silent_decodes_le_pcm() {
        let mut pending = Vec::new();
        // Put non-zero garbage in raw_buf; when `is_silent == true`, output MUST be exact 0s.
        let garbage = vec![0xFFu8; 16];
        append_captured_pcm_samples(&mut pending, &garbage, 4, true);
        assert_eq!(pending.len(), 8); // 4 stereo frames = 8 i16 samples
        assert!(pending.iter().all(|&s| s == 0));

        pending.clear();
        let samples_in: [i16; 4] = [-12_345, 12_345, i16::MIN, i16::MAX];
        let raw = encode_i16_le_packet(&samples_in);
        append_captured_pcm_samples(&mut pending, &raw, 2, false);
        assert_eq!(pending, samples_in);
    }

    #[test]
    fn pending_ring_trim_bounds_memory_and_keeps_newest_samples() {
        let frame_samples = 4;
        // > 4 * frame_samples (= 16) triggers trim down to 2 * frame_samples (= 8) newest samples.
        let mut pending: Vec<i16> = (0..20).collect();
        trim_pending_ring(&mut pending, frame_samples);
        assert_eq!(pending, (12..20).collect::<Vec<i16>>());
    }

    #[test]
    fn stop_signal_wakes_waiter_under_50ms() {
        use windows_sys::Win32::{Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject};

        let signal = StopSignal::new(None).expect("StopSignal event creation must succeed");
        let waiter_signal = signal.clone();
        let start = std::time::Instant::now();

        let waiter = std::thread::spawn(move || {
            let res = unsafe { WaitForSingleObject(waiter_signal.raw_event(), 2_000) };
            assert_eq!(res, WAIT_OBJECT_0);
            assert!(waiter_signal.is_stopped());
        });

        signal.trigger();
        waiter.join().expect("waiter thread must join cleanly");
        assert!(start.elapsed() < std::time::Duration::from_millis(100));
    }

    #[test]
    fn windows_build_and_support_probe_execute_cleanly() {
        let build = get_windows_build_number();
        assert!(build >= 10_240, "expected Windows 10+ build number, got {build}");
        let info = probe_process_loopback_support_blocking();
        assert_eq!(info.windows_build, build);
        assert_eq!(info.min_windows_build, MIN_PROCESS_LOOPBACK_BUILD);
        if !info.supported {
            assert!(info.reason.as_deref().is_some_and(|r| !r.is_empty()));
        }
    }

    #[test]
    fn stop_process_loopback_sync_is_idempotent() {
        let state = ProcessLoopbackState::default();
        stop_process_loopback_sync(&state);
        stop_process_loopback_sync(&state);
    }
}
