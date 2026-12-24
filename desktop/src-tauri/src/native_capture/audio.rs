use std::{
    borrow::Cow,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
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

const SAMPLE_RATE: u32 = 48_000;
const NUM_CHANNELS: u32 = 2;
const SAMPLES_PER_CHANNEL_10MS: u32 = 480;
const FRAME_SAMPLES_10MS: usize = (SAMPLES_PER_CHANNEL_10MS * NUM_CHANNELS) as usize;
const BLOCK_ALIGN: usize = (NUM_CHANNELS as usize) * std::mem::size_of::<i16>();
const BUFFER_DURATION_HNS: i64 = 100_000; // 10 ms
const EVENT_WAIT_TIMEOUT_MS: u32 = 10;
const AUDIO_CHANNEL_CAPACITY: usize = 3;
const RECYCLE_POOL_SIZE: usize = 6;

pub struct NativeAudioCaptureHandle {
    audio_stop: Arc<AtomicBool>,
    thread_handle: Option<std::thread::JoinHandle<()>>,
    feeder_task: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl NativeAudioCaptureHandle {
    /// Stop the WASAPI capture thread and LiveKit audio feeder task without blocking Tokio.
    pub async fn stop_and_join(mut self) {
        self.audio_stop.store(true, Ordering::SeqCst);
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
        self.audio_stop.store(true, Ordering::SeqCst);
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

fn init_wasapi_client(
    source_kind: &str,
    source_pid: Option<u32>,
    wave_format: &WaveFormat,
) -> Result<(AudioClient, String), String> {
    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: BUFFER_DURATION_HNS,
    };

    if source_kind == "window" {
        if let Some(pid) = source_pid.filter(|&p| p > 0) {
            // NOTE: Never call get_mixformat(), get_device_period(), or get_buffer_size() on a
            // Process Loopback AudioClient — Windows returns E_NOTIMPL for those queries.
            match AudioClient::new_application_loopback_client(pid, true) {
                Ok(mut client) => {
                    match client.initialize_client(wave_format, &Direction::Capture, &mode) {
                        Ok(()) => {
                            return Ok((client, format!("application-loopback(pid={pid})")));
                        }
                        Err(err) => {
                            eprintln!(
                                "[Zephord NativeAudio] Khởi tạo Process Loopback (pid={pid}) thất bại ({err}), tự động chuyển sang thu âm toàn hệ thống..."
                            );
                        }
                    }
                }
                Err(err) => {
                    eprintln!(
                        "[Zephord NativeAudio] Process Loopback (pid={pid}) không khả dụng ({err}), tự động chuyển sang thu âm toàn hệ thống..."
                    );
                }
            }
        }
    }

    let device = wasapi::get_default_device(&Direction::Render)
        .map_err(|err| format!("Không tìm thấy thiết bị phát âm thanh mặc định: {err}"))?;
    let mut client = device
        .get_iaudioclient()
        .map_err(|err| format!("Không thể khởi tạo AudioClient loopback: {err}"))?;
    client
        .initialize_client(wave_format, &Direction::Capture, &mode)
        .map_err(|err| format!("Không thể mở luồng WASAPI loopback hệ thống: {err}"))?;

    Ok((client, "system-loopback".to_string()))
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

fn setup_capture_session(
    source_kind: &str,
    source_pid: Option<u32>,
) -> Result<WasapiSessionParts, String> {
    let wave_format = WaveFormat::new(
        16,
        16,
        &SampleType::Int,
        SAMPLE_RATE as usize,
        NUM_CHANNELS as usize,
        None,
    );

    // Declared BEFORE `audio_client` so Rust's LIFO local drop order guarantees `audio_client`
    // is completely released BEFORE `_event_guard` calls `CloseHandle`, even on early `?` errors.
    let mut _event_guard = EventHandleGuard(HANDLE::default());
    let (audio_client, mode_label) = init_wasapi_client(source_kind, source_pid, &wave_format)?;

    let h_event = audio_client
        .set_get_eventhandle()
        .map_err(|err| format!("Không thể tạo event handle WASAPI: {err}"))?;
    _event_guard = EventHandleGuard(extract_raw_event_handle(&h_event));

    let capture_client = audio_client
        .get_audiocaptureclient()
        .map_err(|err| format!("Không thể lấy AudioCaptureClient: {err}"))?;
    audio_client
        .start_stream()
        .map_err(|err| format!("Không thể bắt đầu luồng thu âm WASAPI: {err}"))?;

    Ok(WasapiSessionParts {
        capture_client,
        audio_client,
        h_event,
        _event_guard,
        mode_label,
    })
}

fn run_wasapi_capture_thread(
    stop_flag: Arc<AtomicBool>,
    audio_stop: Arc<AtomicBool>,
    source_kind: String,
    source_pid: Option<u32>,
    audio_tx: mpsc::Sender<Vec<i16>>,
    recycle_rx: std::sync::mpsc::Receiver<Vec<i16>>,
    init_tx: oneshot::Sender<Result<String, String>>,
) {
    let _com = ComGuard(wasapi::initialize_mta().is_ok());

    // Declare `_event_guard` BEFORE `audio_client` and `capture_client` so LIFO drop order
    // always drops `capture_client` -> `audio_client` -> `_event_guard` -> `_com`.
    let _event_guard: EventHandleGuard;
    let audio_client: AudioClient;
    let h_event: wasapi::Handle;
    let capture_client: AudioCaptureClient;
    let mode_label: String;

    match setup_capture_session(&source_kind, source_pid) {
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

    if init_tx.send(Ok(mode_label)).is_err() {
        let _ = audio_client.stop_stream();
        drop(capture_client);
        drop(audio_client);
        drop(_event_guard);
        return;
    }

    let mut raw_buf: Vec<u8> = vec![0u8; FRAME_SAMPLES_10MS * std::mem::size_of::<i16>() * 4];
    let mut pending: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES_10MS * 8);
    let mut buffer_pool: Vec<Vec<i16>> = (0..RECYCLE_POOL_SIZE)
        .map(|_| Vec::with_capacity(FRAME_SAMPLES_10MS))
        .collect();

    'capture: while !stop_flag.load(Ordering::Relaxed) && !audio_stop.load(Ordering::Relaxed) {
        match h_event.wait_for_event(EVENT_WAIT_TIMEOUT_MS) {
            Ok(()) | Err(WasapiError::EventTimeout) => {}
            Err(err) => {
                eprintln!("[Zephord NativeAudio] Lỗi chờ event WASAPI: {err}");
                break 'capture;
            }
        }

        if stop_flag.load(Ordering::Relaxed) || audio_stop.load(Ordering::Relaxed) {
            break 'capture;
        }

        while let Ok(mut recycled) = recycle_rx.try_recv() {
            recycled.clear();
            if buffer_pool.len() < RECYCLE_POOL_SIZE * 2 {
                buffer_pool.push(recycled);
            }
        }

        while !stop_flag.load(Ordering::Relaxed) && !audio_stop.load(Ordering::Relaxed) {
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

            let (frames_read, info) = match capture_client.read_from_device(&mut raw_buf[..needed_bytes]) {
                Ok(res) => res,
                Err(WasapiError::DataLengthTooShort { expected, .. }) => {
                    let retry_bytes = expected.saturating_mul(BLOCK_ALIGN);
                    if raw_buf.len() < retry_bytes {
                        raw_buf.resize(retry_bytes, 0);
                    }
                    match capture_client.read_from_device(&mut raw_buf[..retry_bytes]) {
                        Ok(res) => res,
                        Err(err) => {
                            eprintln!("[Zephord NativeAudio] Lỗi đọc dữ liệu WASAPI: {err}");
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

            if info.flags.silent {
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

        if stop_flag.load(Ordering::Relaxed) || audio_stop.load(Ordering::Relaxed) {
            break 'capture;
        }

        if pending.len() > FRAME_SAMPLES_10MS * 4 {
            let drop_count = pending.len() - FRAME_SAMPLES_10MS * 2;
            pending.drain(..drop_count);
        }

        let mut consumed = 0usize;
        while pending.len().saturating_sub(consumed) >= FRAME_SAMPLES_10MS {
            if stop_flag.load(Ordering::Relaxed) || audio_stop.load(Ordering::Relaxed) {
                break 'capture;
            }
            let mut chunk = buffer_pool
                .pop()
                .unwrap_or_else(|| Vec::with_capacity(FRAME_SAMPLES_10MS));
            chunk.clear();
            chunk.extend_from_slice(&pending[consumed..consumed + FRAME_SAMPLES_10MS]);
            consumed += FRAME_SAMPLES_10MS;

            match audio_tx.try_send(chunk) {
                Ok(()) => {}
                Err(mpsc::error::TrySendError::Full(mut returned)) => {
                    returned.clear();
                    if buffer_pool.len() < RECYCLE_POOL_SIZE * 2 {
                        buffer_pool.push(returned);
                    }
                }
                Err(mpsc::error::TrySendError::Closed(_)) => {
                    break 'capture;
                }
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

/// Start Windows WASAPI audio capture (per-application loopback or system fallback)
/// and publish it as a `TrackSource::ScreenshareAudio` track on the LiveKit room.
pub async fn start_native_audio_capture(
    room: &Arc<Room>,
    stop_flag: Arc<AtomicBool>,
    source_kind: &str,
    source_pid: Option<u32>,
) -> Result<NativeAudioCaptureHandle, String> {
    let (audio_tx, mut audio_rx) = mpsc::channel::<Vec<i16>>(AUDIO_CHANNEL_CAPACITY);
    let (recycle_tx, recycle_rx) = std::sync::mpsc::sync_channel::<Vec<i16>>(RECYCLE_POOL_SIZE * 2);
    let (init_tx, init_rx) = oneshot::channel::<Result<String, String>>();
    let audio_stop = Arc::new(AtomicBool::new(false));

    let thread_stop = stop_flag.clone();
    let thread_audio_stop = audio_stop.clone();
    let kind_owned = source_kind.to_string();

    let thread_handle = std::thread::Builder::new()
        .name("zephord-wasapi-loopback".to_string())
        .spawn(move || {
            run_wasapi_capture_thread(
                thread_stop,
                thread_audio_stop,
                kind_owned,
                source_pid,
                audio_tx,
                recycle_rx,
                init_tx,
            );
        })
        .map_err(|err| format!("Không thể tạo luồng thu âm thanh WASAPI: {err}"))?;

    match init_rx.await {
        Ok(Ok(mode_label)) => {
            eprintln!("[Zephord NativeAudio] Đã khởi động WASAPI loopback ({mode_label})");
        }
        Ok(Err(err)) => {
            audio_stop.store(true, Ordering::SeqCst);
            let _ = tokio::task::spawn_blocking(move || {
                let _ = thread_handle.join();
            })
            .await;
            return Err(err);
        }
        Err(_) => {
            audio_stop.store(true, Ordering::SeqCst);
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
        audio_stop.store(true, Ordering::SeqCst);
        drop(audio_rx);
        let _ = tokio::task::spawn_blocking(move || {
            let _ = thread_handle.join();
        })
        .await;
        return Err(format!("Không thể phát âm thanh lên LiveKit: {err}"));
    }

    let feeder_stop = stop_flag;
    let feeder_audio_stop = audio_stop.clone();

    let feeder_task = tauri::async_runtime::spawn(async move {
        while !feeder_stop.load(Ordering::Relaxed) && !feeder_audio_stop.load(Ordering::Relaxed) {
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
        audio_stop,
        thread_handle: Some(thread_handle),
        feeder_task: Some(feeder_task),
    })
}
