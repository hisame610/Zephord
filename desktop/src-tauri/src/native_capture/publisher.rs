use std::sync::{
    atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, Ordering},
    Arc,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Deserialize)]
pub struct NativeShareConfig {
    pub livekit_url: String,
    pub token: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_title: String,
    pub target_width: u32,
    pub target_height: u32,
    pub target_fps: u32,
    pub max_bitrate_kbps: u32,
    pub include_audio: bool,
    pub source_pid: Option<u32>,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub hmonitor: Option<isize>,
    #[serde(default)]
    pub source_x: Option<i32>,
    #[serde(default)]
    pub source_y: Option<i32>,
    #[serde(default)]
    pub source_width: Option<u32>,
    #[serde(default)]
    pub source_height: Option<u32>,
    #[serde(default)]
    pub stream_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeScreenStatsPayload {
    pub fps: u32,
    pub capture_fps: u32,
    pub sent_fps: u32,
    pub width: u32,
    pub height: u32,
    pub codec: String,
}

#[cfg(target_os = "windows")]
pub struct NativeCaptureSession {
    pub session_id: u64,
    pub stop_flag: Arc<AtomicBool>,
    pub frame_slot: win_impl::SharedFrameSlot,
    pub capture_control: Option<
        windows_capture::capture::CaptureControl<
            WindowsCaptureHandler,
            String,
        >,
    >,
    pub worker_thread: Option<std::thread::JoinHandle<()>>,
    pub keepalive_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub stats_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub audio_init_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub audio_handle_slot: Arc<Mutex<Option<super::audio::NativeAudioCaptureHandle>>>,
    pub room_slot: Arc<Mutex<Option<Arc<livekit::Room>>>>,
    pub room: Option<Arc<livekit::Room>>,
}

#[cfg(target_os = "windows")]
impl Drop for NativeCaptureSession {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        self.frame_slot.1.notify_all();

        if let Some(keepalive_task) = self.keepalive_task.take() {
            keepalive_task.abort();
        }
        if let Some(stats_task) = self.stats_task.take() {
            stats_task.abort();
        }
        if let Some(audio_init_task) = self.audio_init_task.take() {
            audio_init_task.abort();
        }

        if let Ok(mut guard) = self.audio_handle_slot.try_lock() {
            if let Some(ah) = guard.take() {
                if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                    rt_handle.spawn(async move {
                        ah.stop_and_join().await;
                    });
                } else {
                    drop(ah);
                }
            }
        } else if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
            let audio_slot = self.audio_handle_slot.clone();
            rt_handle.spawn(async move {
                let ah = {
                    let mut guard = audio_slot.lock().await;
                    guard.take()
                };
                if let Some(handle) = ah {
                    handle.stop_and_join().await;
                }
            });
        }

        if let Some(control) = self.capture_control.take() {
            if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                rt_handle.spawn_blocking(move || {
                    let _ = control.stop();
                });
            } else {
                let _ = std::thread::spawn(move || {
                    let _ = control.stop();
                });
            }
        }

        if let Some(worker) = self.worker_thread.take() {
            if worker.thread().id() != std::thread::current().id() {
                if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                    rt_handle.spawn_blocking(move || {
                        let _ = worker.join();
                    });
                } else {
                    let _ = std::thread::spawn(move || {
                        let _ = worker.join();
                    });
                }
            }
        }

        let room_to_close = self
            .room_slot
            .try_lock()
            .ok()
            .and_then(|mut g| g.take())
            .or_else(|| self.room.take());
        if let Some(room) = room_to_close {
            if let Ok(rt_handle) = tokio::runtime::Handle::try_current() {
                rt_handle.spawn(async move {
                    win_impl::close_room_bounded(room).await;
                });
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub struct NativeCaptureSession {
    pub session_id: u64,
}

#[derive(Default)]
pub struct NativeCaptureState(pub Arc<Mutex<Option<NativeCaptureSession>>>);

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);
static ACTIVE_SESSION_ID: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
static SESSION_OP_LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
fn session_op_lock() -> &'static Mutex<()> {
    SESSION_OP_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(target_os = "windows")]
mod win_impl {
    use std::{
        cell::RefCell,
        sync::Condvar,
        time::{Duration, Instant},
    };

    use fast_image_resize::{
        images::{Image, ImageRef},
        FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
    };
    use livekit::{
        options::{TrackPublishOptions, VideoCodec, VideoEncoding},
        prelude::*,
        webrtc::{
            native::yuv_helper,
            prelude::{I420Buffer, VideoFrame, VideoRotation},
            video_source::{native::NativeVideoSource, RtcVideoSource, VideoResolution},
        },
    };
    use tauri::{AppHandle, Emitter};
    use windows_capture::{
        capture::{Context, GraphicsCaptureApiHandler},
        frame::Frame,
        graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl},
        monitor::Monitor,
        settings::{
            ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
            MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
        },
        window::Window,
    };

    use super::*;

    pub struct RawBgraFrame {
        pub data: Vec<u8>,
        pub src_w: u32,
        pub src_h: u32,
        pub stride: u32,
    }

    pub struct FrameSlotState {
        pub latest: Option<RawBgraFrame>,
        pub spare_buf: Vec<u8>,
    }

    pub type SharedFrameSlot = Arc<(std::sync::Mutex<FrameSlotState>, Condvar)>;

    pub struct CachedFrame {
        pub frame: VideoFrame<I420Buffer>,
        pub width: u32,
        pub height: u32,
        pub last_push_at: Instant,
    }

    #[inline]
    fn next_monotonic_timestamp_us(stream_start: Instant, last_ts_us: &AtomicI64) -> i64 {
        let raw = (stream_start.elapsed().as_micros() as i64).max(1);
        let mut prev = last_ts_us.load(Ordering::Relaxed);
        loop {
            let next = if raw > prev {
                raw
            } else {
                prev.saturating_add(1)
            };
            match last_ts_us.compare_exchange_weak(
                prev,
                next,
                Ordering::AcqRel,
                Ordering::Relaxed,
            ) {
                Ok(_) => return next,
                Err(actual) => prev = actual,
            }
        }
    }

    #[derive(Clone)]
    pub struct CaptureStopContext {
        pub session_id: u64,
        pub stop_flag: Arc<AtomicBool>,
        pub closed_notified: Arc<AtomicBool>,
        pub frame_slot: SharedFrameSlot,
        pub app: AppHandle,
        pub state_arc: Arc<Mutex<Option<NativeCaptureSession>>>,
        pub room_slot: Arc<Mutex<Option<Arc<Room>>>>,
        pub audio_handle_slot:
            Arc<Mutex<Option<crate::native_capture::audio::NativeAudioCaptureHandle>>>,
    }

    const LIVEKIT_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
    const LIVEKIT_PUBLISH_TIMEOUT: Duration = Duration::from_secs(15);
    const LIVEKIT_CLOSE_TIMEOUT: Duration = Duration::from_millis(2500);

    pub(super) async fn close_room_bounded(room: Arc<Room>) {
        if tokio::time::timeout(LIVEKIT_CLOSE_TIMEOUT, room.close())
            .await
            .is_err()
        {
            eprintln!(
                "[Zephord NativeCapture] room.close() vượt quá 2.5s, bỏ qua chờ đóng kết nối mạng."
            );
        }
    }

    async fn wait_for_session_cancel(session_id: u64, stop_flag: &AtomicBool) {
        while !stop_flag.load(Ordering::Relaxed)
            && ACTIVE_SESSION_ID.load(Ordering::SeqCst) == session_id
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn teardown_session(mut session: NativeCaptureSession) {
        session.stop_flag.store(true, Ordering::SeqCst);
        session.frame_slot.1.notify_all();

        if let Some(keepalive_task) = session.keepalive_task.take() {
            keepalive_task.abort();
        }
        if let Some(stats_task) = session.stats_task.take() {
            stats_task.abort();
        }
        if let Some(audio_init_task) = session.audio_init_task.take() {
            audio_init_task.abort();
        }
        let audio_handle = {
            let mut guard = session.audio_handle_slot.lock().await;
            guard.take()
        };
        if let Some(ah) = audio_handle {
            ah.stop_and_join().await;
        }
        let control = session.capture_control.take();
        let worker = session.worker_thread.take();
        if control.is_some() || worker.is_some() {
            let _ = tokio::task::spawn_blocking(move || {
                if let Some(ctrl) = control {
                    let _ = ctrl.stop();
                }
                if let Some(w) = worker {
                    if w.thread().id() != std::thread::current().id() {
                        let _ = w.join();
                    }
                }
            })
            .await;
        }
        let slot_room = {
            let mut guard = session.room_slot.lock().await;
            guard.take()
        };
        if let Some(room) = slot_room.or_else(|| session.room.take()) {
            close_room_bounded(room).await;
        }
    }

    pub fn signal_capture_stopped(ctx: &CaptureStopContext, reason: &'static str) {
        let was_stopped = ctx.stop_flag.swap(true, Ordering::SeqCst);
        // Always wake `zephord-video-worker` immediately so it can never remain blocked on Condvar.
        ctx.frame_slot.1.notify_all();

        // Guard against duplicate invocations or explicit user-initiated stop (`was_stopped == true`).
        if was_stopped || ctx.closed_notified.swap(true, Ordering::SeqCst) {
            return;
        }

        let ctx = ctx.clone();
        tauri::async_runtime::spawn(async move {
            let taken_session = {
                let _op_guard = session_op_lock().lock().await;
                let _ = ACTIVE_SESSION_ID.compare_exchange(
                    ctx.session_id,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
                let mut guard = ctx.state_arc.lock().await;
                if guard.as_ref().is_some_and(|s| s.session_id == ctx.session_id) {
                    guard.take()
                } else {
                    None
                }
            };

            let had_committed_session = taken_session.is_some();
            if let Some(session) = taken_session {
                teardown_session(session).await;
            } else {
                let audio_handle = {
                    let mut guard = ctx.audio_handle_slot.lock().await;
                    guard.take()
                };
                if let Some(ah) = audio_handle {
                    ah.stop_and_join().await;
                }

                let slot_room = {
                    let mut guard = ctx.room_slot.lock().await;
                    guard.take()
                };
                if let Some(r) = slot_room {
                    close_room_bounded(r).await;
                }
            }

            if had_committed_session && ACTIVE_SESSION_ID.load(Ordering::SeqCst) == 0 {
                let _ = ctx.app.emit("native-screen-stopped", reason);
            }
        });
    }

    struct CaptureThreadExitGuard(CaptureStopContext);

    impl Drop for CaptureThreadExitGuard {
        fn drop(&mut self) {
            signal_capture_stopped(
                &self.0,
                "Luồng quay màn hình Windows đã kết thúc bất ngờ.",
            );
        }
    }

    thread_local! {
        // Ensures abnormal termination of the `windows-capture` worker thread triggers cleanup
        // immediately, even before `CaptureControl` drops its second `Arc<Mutex<WindowsCaptureHandler>>`.
        static CAPTURE_THREAD_EXIT_GUARD: RefCell<Option<CaptureThreadExitGuard>> =
            const { RefCell::new(None) };
    }

    pub struct CaptureHandlerFlags {
        pub target_fps: u32,
        pub capture_counter: Arc<AtomicU32>,
        pub stop_ctx: CaptureStopContext,
    }

    pub struct WindowsCaptureHandler {
        frame_interval: Duration,
        last_frame_at: Option<Instant>,
        capture_counter: Arc<AtomicU32>,
        nopadding_scratch: Vec<u8>,
        local_bgra: Vec<u8>,
        stop_ctx: CaptureStopContext,
    }

    impl Drop for WindowsCaptureHandler {
        fn drop(&mut self) {
            signal_capture_stopped(
                &self.stop_ctx,
                "Luồng quay màn hình Windows đã kết thúc bất ngờ.",
            );
        }
    }

    fn copy_bgra_rows_packed(
        dst: &mut Vec<u8>,
        raw_bgra: &[u8],
        row_pitch: u32,
        even_w: u32,
        even_h: u32,
    ) {
        let row_bytes = (even_w as usize) * 4;
        let total_bytes = row_bytes * (even_h as usize);
        if dst.len() != total_bytes {
            dst.resize(total_bytes, 0);
        }
        let pitch = row_pitch as usize;
        for row in 0..(even_h as usize) {
            let src_start = row * pitch;
            let dst_start = row * row_bytes;
            dst[dst_start..dst_start + row_bytes]
                .copy_from_slice(&raw_bgra[src_start..src_start + row_bytes]);
        }
    }

    fn fit_even_dimensions(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
        let mw = (max_w & !1).max(16);
        let mh = (max_h & !1).max(16);
        let sw = (src_w & !1).max(16);
        let sh = (src_h & !1).max(16);
        if sw <= mw && sh <= mh {
            return (sw, sh);
        }
        let scale_w = mw as f64 / sw as f64;
        let scale_h = mh as f64 / sh as f64;
        let scale = scale_w.min(scale_h);
        let out_w = (((sw as f64 * scale).round() as u32) & !1).max(16).min(mw);
        let out_h = (((sh as f64 * scale).round() as u32) & !1).max(16).min(mh);
        (out_w, out_h)
    }

    impl GraphicsCaptureApiHandler for WindowsCaptureHandler {
        type Flags = CaptureHandlerFlags;
        type Error = String;

        fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
            let f = ctx.flags;
            let fps = f.target_fps.clamp(15, 120) as u64;
            CAPTURE_THREAD_EXIT_GUARD.with(|slot| {
                *slot.borrow_mut() = Some(CaptureThreadExitGuard(f.stop_ctx.clone()));
            });
            Ok(Self {
                frame_interval: Duration::from_micros(1_000_000 / fps),
                last_frame_at: None,
                capture_counter: f.capture_counter,
                nopadding_scratch: Vec::new(),
                local_bgra: Vec::new(),
                stop_ctx: f.stop_ctx,
            })
        }

        fn on_frame_arrived(
            &mut self,
            frame: &mut Frame,
            capture_control: InternalCaptureControl,
        ) -> Result<(), Self::Error> {
            if self.stop_ctx.stop_flag.load(Ordering::Relaxed) {
                capture_control.stop();
                return Ok(());
            }

            // Frame pacing MUST run BEFORE frame.buffer() to avoid copying VRAM -> RAM on skipped frames.
            let now = Instant::now();
            if let Some(prev) = self.last_frame_at {
                if now.duration_since(prev) < self.frame_interval {
                    return Ok(());
                }
            }
            self.last_frame_at = Some(now);

            let buf = match frame.buffer() {
                Ok(buf) => buf,
                Err(err) => {
                    eprintln!(
                        "[Zephord NativeCapture] Lỗi đọc frame.buffer() (session={}): {err}",
                        self.stop_ctx.session_id
                    );
                    signal_capture_stopped(
                        &self.stop_ctx,
                        "Nguồn chia sẻ màn hình bị ngắt kết nối hoặc GPU đã khởi động lại.",
                    );
                    capture_control.stop();
                    return Ok(());
                }
            };

            let src_w = buf.width();
            let src_h = buf.height();
            let even_w = src_w & !1;
            let even_h = src_h & !1;

            if even_w < 16 || even_h < 16 {
                return Ok(());
            }

            let nopad_stride = src_w.saturating_mul(4);
            let min_required_bytes = (nopad_stride as usize).saturating_mul(even_h as usize);
            let raw_bgra = buf.as_nopadding_buffer(&mut self.nopadding_scratch);
            if raw_bgra.len() < min_required_bytes {
                return Ok(());
            }

            if self.local_bgra.len() < min_required_bytes {
                self.local_bgra.resize(min_required_bytes, 0);
            }
            self.local_bgra[..min_required_bytes]
                .copy_from_slice(&raw_bgra[..min_required_bytes]);

            self.capture_counter.fetch_add(1, Ordering::Relaxed);

            if let Ok(mut guard) = self.stop_ctx.frame_slot.0.lock() {
                // 1-slot Drop-Oldest: reclaim either the unconsumed old frame buffer or the spare buffer.
                let recycled = if let Some(old) = guard.latest.take() {
                    old.data
                } else {
                    std::mem::take(&mut guard.spare_buf)
                };
                let ready_data = std::mem::replace(&mut self.local_bgra, recycled);
                guard.latest = Some(RawBgraFrame {
                    data: ready_data,
                    src_w,
                    src_h,
                    stride: nopad_stride,
                });
                self.stop_ctx.frame_slot.1.notify_one();
            }

            Ok(())
        }

        fn on_closed(&mut self) -> Result<(), Self::Error> {
            signal_capture_stopped(
                &self.stop_ctx,
                "Cửa sổ hoặc ứng dụng đang chia sẻ đã đóng.",
            );
            Ok(())
        }
    }

    struct WorkerContext {
        target_width: u32,
        target_height: u32,
        stream_start: Instant,
        last_ts_us: Arc<AtomicI64>,
        stop_flag: Arc<AtomicBool>,
        publish_ready: Arc<AtomicBool>,
        sent_counter: Arc<AtomicU32>,
        latest_width: Arc<AtomicU32>,
        latest_height: Arc<AtomicU32>,
        cached_frame: Arc<std::sync::Mutex<Option<CachedFrame>>>,
        video_source: NativeVideoSource,
        frame_slot: SharedFrameSlot,
    }

    fn run_video_worker(ctx: WorkerContext) {
        let mut resizer = Resizer::new();
        let resize_options = ResizeOptions::new()
            .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
            .use_alpha(false);
        let mut src_packed_bgra: Vec<u8> = Vec::new();
        let mut dst_resized_bgra: Vec<u8> =
            Vec::with_capacity((ctx.target_width as usize) * (ctx.target_height as usize) * 4);
        let mut i420_ring: Vec<VideoFrame<I420Buffer>> = Vec::with_capacity(4);
        let mut i420_ring_dims: (u32, u32) = (0, 0);
        let mut i420_ring_idx: usize = 0;

        loop {
            let raw_frame = {
                let Ok(mut guard) = ctx.frame_slot.0.lock() else {
                    break;
                };
                while guard.latest.is_none() && !ctx.stop_flag.load(Ordering::Relaxed) {
                    guard = match ctx.frame_slot.1.wait(guard) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
                if ctx.stop_flag.load(Ordering::Relaxed) {
                    break;
                }
                match guard.latest.take() {
                    Some(f) => f,
                    None => continue,
                }
            };

            let even_w = raw_frame.src_w & !1;
            let even_h = raw_frame.src_h & !1;
            let nopad_stride = raw_frame.stride;
            let min_required_bytes = (nopad_stride as usize).saturating_mul(even_h as usize);

            let mut succeeded = false;

            if even_w >= 16 && even_h >= 16 && raw_frame.data.len() >= min_required_bytes {
                let raw_bgra = &raw_frame.data[..];
                let (out_w, out_h) =
                    fit_even_dimensions(even_w, even_h, ctx.target_width, ctx.target_height);

                if i420_ring_dims != (out_w, out_h) || i420_ring.len() != 4 {
                    i420_ring.clear();
                    for _ in 0..4 {
                        i420_ring.push(VideoFrame::new(
                            VideoRotation::VideoRotation0,
                            I420Buffer::new(out_w, out_h),
                        ));
                    }
                    i420_ring_dims = (out_w, out_h);
                    i420_ring_idx = 0;
                }

                let ring_len = i420_ring.len();
                let slot = &mut i420_ring[i420_ring_idx];
                i420_ring_idx = (i420_ring_idx + 1) % ring_len;

                if out_w == even_w && out_h == even_h {
                    let (stride_y, stride_u, stride_v) = slot.buffer.strides();
                    let (dst_y, dst_u, dst_v) = slot.buffer.data_mut();
                    // Windows DXGI BGRA8 bytes [B, G, R, A] map directly to libyuv ARGBToI420 layout
                    yuv_helper::argb_to_i420(
                        raw_bgra,
                        nopad_stride,
                        dst_y,
                        stride_y,
                        dst_u,
                        stride_u,
                        dst_v,
                        stride_v,
                        out_w as i32,
                        out_h as i32,
                    );
                    succeeded = true;
                } else {
                    let even_row_bytes = even_w.saturating_mul(4);
                    let src_packed_bytes = (even_row_bytes as usize) * (even_h as usize);
                    let direct_src = if nopad_stride == even_row_bytes {
                        ImageRef::new(
                            even_w,
                            even_h,
                            &raw_bgra[..src_packed_bytes],
                            PixelType::U8x4,
                        )
                        .ok()
                    } else {
                        None
                    };

                    let dst_bytes = (out_w as usize) * (out_h as usize) * 4;
                    if dst_resized_bgra.len() != dst_bytes {
                        dst_resized_bgra.resize(dst_bytes, 0);
                    }

                    if let Ok(mut dst_img) = Image::from_slice_u8(
                        out_w,
                        out_h,
                        &mut dst_resized_bgra,
                        PixelType::U8x4,
                    ) {
                        let resized_ok = if let Some(src_img) = direct_src {
                            resizer.resize(&src_img, &mut dst_img, &resize_options).is_ok()
                        } else {
                            copy_bgra_rows_packed(
                                &mut src_packed_bgra,
                                raw_bgra,
                                nopad_stride,
                                even_w,
                                even_h,
                            );
                            ImageRef::new(
                                even_w,
                                even_h,
                                &src_packed_bgra,
                                PixelType::U8x4,
                            )
                            .is_ok_and(|src_img| {
                                resizer.resize(&src_img, &mut dst_img, &resize_options).is_ok()
                            })
                        };

                        if resized_ok {
                            let (stride_y, stride_u, stride_v) = slot.buffer.strides();
                            let (dst_y, dst_u, dst_v) = slot.buffer.data_mut();
                            yuv_helper::argb_to_i420(
                                &dst_resized_bgra,
                                out_w * 4,
                                dst_y,
                                stride_y,
                                dst_u,
                                stride_u,
                                dst_v,
                                stride_v,
                                out_w as i32,
                                out_h as i32,
                            );
                            succeeded = true;
                        }
                    }
                }

                if succeeded {
                    ctx.latest_width.store(out_w, Ordering::Relaxed);
                    ctx.latest_height.store(out_h, Ordering::Relaxed);

                    let pushed = if ctx.publish_ready.load(Ordering::Acquire) {
                        slot.timestamp_us =
                            next_monotonic_timestamp_us(ctx.stream_start, &ctx.last_ts_us);
                        ctx.video_source.capture_frame(slot);
                        ctx.sent_counter.fetch_add(1, Ordering::Relaxed);
                        true
                    } else {
                        false
                    };

                    if let Ok(mut cache_guard) = ctx.cached_frame.lock() {
                        let push_instant = if pushed {
                            Instant::now()
                        } else {
                            ctx.stream_start
                        };
                        match cache_guard.as_mut() {
                            Some(cached) if cached.width == out_w && cached.height == out_h => {
                                std::mem::swap(&mut slot.buffer, &mut cached.frame.buffer);
                                cached.last_push_at = push_instant;
                            }
                            _ => {
                                let moved_buf = std::mem::replace(
                                    &mut slot.buffer,
                                    I420Buffer::new(out_w, out_h),
                                );
                                *cache_guard = Some(CachedFrame {
                                    frame: VideoFrame::new(
                                        VideoRotation::VideoRotation0,
                                        moved_buf,
                                    ),
                                    width: out_w,
                                    height: out_h,
                                    last_push_at: push_instant,
                                });
                            }
                        }
                    }
                }
            }

            // Return raw_frame buffer back to spare_buf so capture callback never reallocates.
            if let Ok(mut guard) = ctx.frame_slot.0.lock() {
                guard.spare_buf = raw_frame.data;
            }
        }
    }

    fn resolve_monitor(config: &NativeShareConfig) -> Result<Monitor, String> {
        let monitors = crate::native_capture::sources::enumerate_win32_monitors()?;
        if monitors.is_empty() {
            return Err("Không tìm thấy màn hình nào để chia sẻ.".to_string());
        }

        let target_device = config
            .device_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                config
                    .source_id
                    .strip_prefix("screen:")
                    .map(str::trim)
                    .filter(|s| s.starts_with(r"\\.\") || s.starts_with("HMON_"))
            });

        // 1. Match immutable Win32 device_name (e.g. \\.\DISPLAY1, \\.\DISPLAY2)
        if let Some(dev_name) = target_device {
            if let Some(matched) = monitors
                .iter()
                .find(|m| m.device_name.eq_ignore_ascii_case(dev_name))
            {
                return Ok(matched.monitor);
            }
        }

        // 2. Fallback: match exact HMONITOR handle
        if let Some(hmon) = config.hmonitor {
            if let Some(matched) = monitors.iter().find(|m| m.hmonitor == hmon) {
                return Ok(matched.monitor);
            }
        }

        // 3. Fallback: match exact virtual desktop coordinates + dimensions
        if let (Some(sx), Some(sy)) = (config.source_x, config.source_y) {
            if let (Some(sw), Some(sh)) = (config.source_width, config.source_height) {
                if let Some(matched) = monitors.iter().find(|m| {
                    m.x == sx && m.y == sy && m.width == sw && m.height == sh
                }) {
                    return Ok(matched.monitor);
                }
            }
            if let Some(matched) = monitors.iter().find(|m| m.x == sx && m.y == sy) {
                return Ok(matched.monitor);
            }
        }

        // 4. Last resort fallback: primary monitor
        if let Some(primary) = monitors.iter().find(|m| m.is_primary) {
            return Ok(primary.monitor);
        }

        Ok(monitors[0].monitor)
    }

    fn resolve_window(
        source_id: &str,
        source_title: &str,
        source_pid: Option<u32>,
    ) -> Result<Window, String> {
        let hwnd_target = source_id
            .strip_prefix("window:")
            .and_then(|s| s.trim().parse::<usize>().ok());

        if let Ok(windows) = Window::enumerate() {
            if let Some(target_hwnd) = hwnd_target {
                for win in &windows {
                    if (win.as_raw_hwnd() as usize) == target_hwnd {
                        return Ok(*win);
                    }
                }
            }

            if let Some(pid) = source_pid {
                for win in &windows {
                    if win.process_id().ok() == Some(pid)
                        && win
                            .title()
                            .ok()
                            .is_some_and(|t| t.trim() == source_title.trim())
                    {
                        return Ok(*win);
                    }
                }
            }
        }

        if let Ok(win) = Window::from_name(source_title) {
            return Ok(win);
        }
        if let Ok(win) = Window::from_contains_name(source_title) {
            return Ok(win);
        }

        Err(format!(
            "Không tìm thấy cửa sổ \"{source_title}\". Có thể ứng dụng đã đóng hoặc bị thu nhỏ."
        ))
    }

    fn is_monitor_alive(hmonitor: isize) -> bool {
        use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFO};

        if hmonitor == 0 {
            return false;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        unsafe { GetMonitorInfoW(HMONITOR(hmonitor as *mut core::ffi::c_void), &mut info).as_bool() }
    }

    pub async fn stop_session_impl(state_arc: &Arc<Mutex<Option<NativeCaptureSession>>>) {
        ACTIVE_SESSION_ID.store(0, Ordering::SeqCst);
        let existing = {
            let _op_guard = session_op_lock().lock().await;
            ACTIVE_SESSION_ID.store(0, Ordering::SeqCst);
            let mut guard = state_arc.lock().await;
            guard.take()
        };
        if let Some(session) = existing {
            teardown_session(session).await;
        }
    }

    pub async fn start_session_impl(
        app: AppHandle,
        state_arc: Arc<Mutex<Option<NativeCaptureSession>>>,
        config: NativeShareConfig,
    ) -> Result<(), String> {
        let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);

        // Lock SESSION_OP_LOCK strictly for atomic session state swap; never hold it across network I/O.
        let prev_session = {
            let _op_guard = session_op_lock().lock().await;
            ACTIVE_SESSION_ID.store(session_id, Ordering::SeqCst);
            let mut guard = state_arc.lock().await;
            guard.take()
        };
        if let Some(prev) = prev_session {
            teardown_session(prev).await;
        }

        if ACTIVE_SESSION_ID.load(Ordering::SeqCst) != session_id {
            return Err("Phiên chia sẻ màn hình đã bị hủy trước khi khởi tạo.".to_string());
        }

        let target_w = (config.target_width & !1).max(16);
        let target_h = (config.target_height & !1).max(16);
        let target_fps = config.target_fps.clamp(15, 120);
        let prefer_fps = config.stream_mode.as_deref().unwrap_or("fps") != "detail";

        // On Windows without guaranteed hardware H.264 in LiveKit's Rust SDK, multi-threaded VP8
        // delivers much higher FPS and lower CPU spikes than single-threaded software OpenH264.
        let (video_codec, codec_label) = if prefer_fps {
            (VideoCodec::VP8, "VP8 (Native)".to_string())
        } else {
            (VideoCodec::H264, "H.264 (Native)".to_string())
        };

        enum CaptureSourceTarget {
            Monitor(Monitor),
            Window(Window),
        }

        let target_source = if config.source_kind == "screen" {
            match resolve_monitor(&config) {
                Ok(mon) => CaptureSourceTarget::Monitor(mon),
                Err(err) => {
                    let _ = ACTIVE_SESSION_ID.compare_exchange(
                        session_id,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    return Err(err);
                }
            }
        } else {
            match resolve_window(&config.source_id, &config.source_title, config.source_pid) {
                Ok(win) => CaptureSourceTarget::Window(win),
                Err(err) => {
                    let _ = ACTIVE_SESSION_ID.compare_exchange(
                        session_id,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    return Err(err);
                }
            }
        };

        let watched_hmonitor = match &target_source {
            CaptureSourceTarget::Monitor(monitor) => {
                let raw_hmon = monitor.as_raw_hmonitor() as isize;
                if raw_hmon != 0 {
                    Some(raw_hmon)
                } else {
                    config.hmonitor.filter(|&h| h != 0)
                }
            }
            CaptureSourceTarget::Window(_) => None,
        };

        let stream_start = Instant::now();
        let last_ts_us = Arc::new(AtomicI64::new(0));
        let stop_flag = Arc::new(AtomicBool::new(false));
        let publish_ready = Arc::new(AtomicBool::new(false));
        let closed_notified = Arc::new(AtomicBool::new(false));
        let capture_counter = Arc::new(AtomicU32::new(0));
        let sent_counter = Arc::new(AtomicU32::new(0));
        let latest_width = Arc::new(AtomicU32::new(target_w));
        let latest_height = Arc::new(AtomicU32::new(target_h));
        let cached_frame: Arc<std::sync::Mutex<Option<CachedFrame>>> =
            Arc::new(std::sync::Mutex::new(None));
        let frame_slot: SharedFrameSlot = Arc::new((
            std::sync::Mutex::new(FrameSlotState {
                latest: None,
                spare_buf: Vec::new(),
            }),
            Condvar::new(),
        ));
        let room_slot: Arc<Mutex<Option<Arc<Room>>>> = Arc::new(Mutex::new(None));
        let audio_handle_slot: Arc<
            Mutex<Option<crate::native_capture::audio::NativeAudioCaptureHandle>>,
        > = Arc::new(Mutex::new(None));

        // is_screencast = false for FPS mode so libwebrtc uses MaintainFramerate degradation.
        let video_source = NativeVideoSource::new(
            VideoResolution {
                width: target_w,
                height: target_h,
            },
            !prefer_fps,
        );

        let worker_ctx = WorkerContext {
            target_width: target_w,
            target_height: target_h,
            stream_start,
            last_ts_us: last_ts_us.clone(),
            stop_flag: stop_flag.clone(),
            publish_ready: publish_ready.clone(),
            sent_counter: sent_counter.clone(),
            latest_width: latest_width.clone(),
            latest_height: latest_height.clone(),
            cached_frame: cached_frame.clone(),
            video_source: video_source.clone(),
            frame_slot: frame_slot.clone(),
        };

        let worker_thread = match std::thread::Builder::new()
            .name("zephord-video-worker".to_string())
            .spawn(move || run_video_worker(worker_ctx))
        {
            Ok(handle) => handle,
            Err(err) => {
                let _ = ACTIVE_SESSION_ID.compare_exchange(
                    session_id,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
                return Err(format!("Không thể khởi tạo luồng xử lý video: {err}"));
            }
        };

        let stop_ctx = CaptureStopContext {
            session_id,
            stop_flag: stop_flag.clone(),
            closed_notified,
            frame_slot: frame_slot.clone(),
            app: app.clone(),
            state_arc: state_arc.clone(),
            room_slot: room_slot.clone(),
            audio_handle_slot: audio_handle_slot.clone(),
        };

        let flags = CaptureHandlerFlags {
            target_fps,
            capture_counter: capture_counter.clone(),
            stop_ctx: stop_ctx.clone(),
        };

        let min_update_interval =
            if GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false) {
                MinimumUpdateIntervalSettings::Custom(Duration::from_micros(
                    1_000_000 / target_fps as u64,
                ))
            } else {
                MinimumUpdateIntervalSettings::Default
            };

        // Start windows-capture IMMEDIATELY in parallel with LiveKit connection so Frame #1 is
        // captured and cached before publish_track completes.
        let capture_control = match target_source {
            CaptureSourceTarget::Monitor(monitor) => {
                WindowsCaptureHandler::start_free_threaded(Settings::new(
                    monitor,
                    CursorCaptureSettings::WithCursor,
                    DrawBorderSettings::WithoutBorder,
                    SecondaryWindowSettings::Default,
                    min_update_interval,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    flags,
                ))
            }
            CaptureSourceTarget::Window(window) => {
                WindowsCaptureHandler::start_free_threaded(Settings::new(
                    window,
                    CursorCaptureSettings::WithCursor,
                    DrawBorderSettings::WithoutBorder,
                    SecondaryWindowSettings::Default,
                    min_update_interval,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    flags,
                ))
            }
        };

        let capture_control = match capture_control {
            Ok(ctrl) => ctrl,
            Err(err) => {
                let _ = ACTIVE_SESSION_ID.compare_exchange(
                    session_id,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
                stop_flag.store(true, Ordering::SeqCst);
                frame_slot.1.notify_all();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = worker_thread.join();
                })
                .await;
                return Err(format!("Không thể khởi động bộ quay GPU Windows: {err}"));
            }
        };

        let mut room_options = RoomOptions::default();
        room_options.auto_subscribe = false;
        let room = tokio::select! {
            connect_res = tokio::time::timeout(
                LIVEKIT_CONNECT_TIMEOUT,
                Room::connect(&config.livekit_url, &config.token, room_options),
            ) => match connect_res {
                Ok(Ok((room, _events))) => Arc::new(room),
                Ok(Err(err)) => {
                    let _ = ACTIVE_SESSION_ID.compare_exchange(
                        session_id,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    stop_flag.store(true, Ordering::SeqCst);
                    frame_slot.1.notify_all();
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = capture_control.stop();
                        let _ = worker_thread.join();
                    })
                    .await;
                    return Err(format!("Không thể kết nối luồng phát LiveKit Native: {err}"));
                }
                Err(_) => {
                    let _ = ACTIVE_SESSION_ID.compare_exchange(
                        session_id,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    stop_flag.store(true, Ordering::SeqCst);
                    frame_slot.1.notify_all();
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = capture_control.stop();
                        let _ = worker_thread.join();
                    })
                    .await;
                    return Err(
                        "Kết nối máy chủ LiveKit quá hạn (15 giây). Vui lòng kiểm tra mạng và thử lại."
                            .to_string(),
                    );
                }
            },
            _ = wait_for_session_cancel(session_id, &stop_flag) => {
                let _ = ACTIVE_SESSION_ID.compare_exchange(
                    session_id,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
                stop_flag.store(true, Ordering::SeqCst);
                frame_slot.1.notify_all();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = capture_control.stop();
                    let _ = worker_thread.join();
                })
                .await;
                return Err("Phiên chia sẻ màn hình đã bị hủy trong lúc kết nối.".to_string());
            }
        };

        if stop_flag.load(Ordering::SeqCst) || ACTIVE_SESSION_ID.load(Ordering::SeqCst) != session_id
        {
            let _ = ACTIVE_SESSION_ID.compare_exchange(
                session_id,
                0,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
            stop_flag.store(true, Ordering::SeqCst);
            frame_slot.1.notify_all();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = capture_control.stop();
                let _ = worker_thread.join();
            })
            .await;
            close_room_bounded(room).await;
            return Err("Phiên chia sẻ màn hình đã bị hủy trong lúc kết nối.".to_string());
        }

        {
            let mut slot_guard = room_slot.lock().await;
            *slot_guard = Some(room.clone());
        }

        let local_track = LocalVideoTrack::create_video_track(
            "screen_video",
            RtcVideoSource::Native(video_source.clone()),
        );

        let publish_options = TrackPublishOptions {
            source: TrackSource::Screenshare,
            video_codec,
            simulcast: false,
            video_encoding: Some(VideoEncoding {
                max_bitrate: (config.max_bitrate_kbps as u64).saturating_mul(1000),
                max_framerate: target_fps as f64,
            }),
            ..Default::default()
        };

        let local_participant = room.local_participant();
        let publish_err: Option<String> = tokio::select! {
            pub_res = tokio::time::timeout(
                LIVEKIT_PUBLISH_TIMEOUT,
                local_participant.publish_track(LocalTrack::Video(local_track), publish_options),
            ) => match pub_res {
                Ok(Ok(_)) => None,
                Ok(Err(err)) => Some(format!("Không thể phát video lên LiveKit: {err}")),
                Err(_) => Some("Phát video lên LiveKit quá hạn (15 giây).".to_string()),
            },
            _ = wait_for_session_cancel(session_id, &stop_flag) => {
                Some("Phiên chia sẻ màn hình đã bị hủy trong lúc khởi tạo luồng phát.".to_string())
            }
        };

        if let Some(err_msg) = publish_err {
            let _ = ACTIVE_SESSION_ID.compare_exchange(
                session_id,
                0,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
            stop_flag.store(true, Ordering::SeqCst);
            frame_slot.1.notify_all();
            {
                let mut slot_guard = room_slot.lock().await;
                *slot_guard = None;
            }
            let _ = tokio::task::spawn_blocking(move || {
                let _ = capture_control.stop();
                let _ = worker_thread.join();
            })
            .await;
            close_room_bounded(room).await;
            return Err(err_msg);
        }

        // Video track is live: enable immediate pushes from worker thread and flush cached Frame #1.
        publish_ready.store(true, Ordering::Release);
        if let Ok(mut cache_guard) = cached_frame.lock() {
            if let Some(cached) = cache_guard.as_mut() {
                cached.frame.timestamp_us =
                    next_monotonic_timestamp_us(stream_start, &last_ts_us);
                video_source.capture_frame(&cached.frame);
                cached.last_push_at = Instant::now();
                sent_counter.fetch_add(1, Ordering::Relaxed);
            }
        }

        // Burst (100ms for 3s) + Steady Keepalive (500ms after 3s) guarantees immediate IDR keyframes
        // and prevents 0 FPS / black screen on static windows and late-joining viewers.
        // Also runs a ~2s GetMonitorInfoW watchdog when capturing a physical/external Monitor.
        let keepalive_stop = stop_flag.clone();
        let keepalive_cache = cached_frame.clone();
        let keepalive_source = video_source.clone();
        let keepalive_ts = last_ts_us.clone();
        let keepalive_sent_counter = sent_counter.clone();
        let keepalive_stop_ctx = stop_ctx.clone();
        let keepalive_task = tauri::async_runtime::spawn(async move {
            let burst_until = stream_start + Duration::from_secs(3);
            let mut last_monitor_check = Instant::now();
            while !keepalive_stop.load(Ordering::Relaxed) {
                let in_burst = Instant::now() < burst_until;
                let step = if in_burst {
                    Duration::from_millis(100)
                } else {
                    Duration::from_millis(500)
                };
                tokio::time::sleep(step).await;
                if keepalive_stop.load(Ordering::Relaxed) {
                    break;
                }
                if let Some(hmon) = watched_hmonitor {
                    if last_monitor_check.elapsed() >= Duration::from_secs(2) {
                        last_monitor_check = Instant::now();
                        if !is_monitor_alive(hmon) {
                            eprintln!(
                                "[Zephord NativeCapture] Màn hình đang chia sẻ (HMONITOR={hmon:#x}) đã bị ngắt kết nối, tự động dừng phiên."
                            );
                            signal_capture_stopped(
                                &keepalive_stop_ctx,
                                "Màn hình đang chia sẻ đã bị ngắt kết nối.",
                            );
                            break;
                        }
                    }
                }
                if let Ok(mut cache_guard) = keepalive_cache.lock() {
                    if let Some(cached) = cache_guard.as_mut() {
                        let threshold = step.saturating_sub(Duration::from_millis(10));
                        if cached.last_push_at.elapsed() >= threshold {
                            cached.frame.timestamp_us =
                                next_monotonic_timestamp_us(stream_start, &keepalive_ts);
                            keepalive_source.capture_frame(&cached.frame);
                            cached.last_push_at = Instant::now();
                            keepalive_sent_counter.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                }
            }
        });

        // Start WASAPI audio capture asynchronously so device init never delays video appearance.
        let audio_init_task = if config.include_audio {
            let audio_room = room.clone();
            let audio_stop = stop_flag.clone();
            let audio_slot = audio_handle_slot.clone();
            let audio_app = app.clone();
            let source_kind = config.source_kind.clone();
            let source_pid = config.source_pid;
            Some(tauri::async_runtime::spawn(async move {
                match crate::native_capture::audio::start_native_audio_capture(
                    &audio_room,
                    audio_stop.clone(),
                    &source_kind,
                    source_pid,
                )
                .await
                {
                    Ok(handle) => {
                        if audio_stop.load(Ordering::Relaxed) {
                            handle.stop_and_join().await;
                        } else {
                            let mut guard = audio_slot.lock().await;
                            if audio_stop.load(Ordering::Relaxed) {
                                drop(guard);
                                handle.stop_and_join().await;
                            } else {
                                *guard = Some(handle);
                            }
                        }
                    }
                    Err(err) => {
                        eprintln!(
                            "[Zephord NativeAudio] Bỏ qua âm thanh stream (video vẫn tiếp tục): {err}"
                        );
                        if !audio_stop.load(Ordering::Relaxed)
                            && ACTIVE_SESSION_ID.load(Ordering::SeqCst) == session_id
                        {
                            let _ = audio_app.emit(
                                "native-screen-audio-warning",
                                "Không thể thu âm thanh hệ thống cho luồng phát (hình ảnh vẫn tiếp tục chia sẻ).",
                            );
                        }
                    }
                }
            }))
        } else {
            None
        };

        // Emit capture_fps & sent_fps every 2000ms for accurate live HUD verification.
        let stats_stop = stop_flag.clone();
        let stats_app = app.clone();
        let stats_cap_counter = capture_counter.clone();
        let stats_sent_counter = sent_counter.clone();
        let stats_w = latest_width.clone();
        let stats_h = latest_height.clone();

        let stats_task = tauri::async_runtime::spawn(async move {
            let mut last_tick = Instant::now();
            tokio::time::sleep(Duration::from_millis(500)).await;
            while !stats_stop.load(Ordering::Relaxed) {
                let now = Instant::now();
                let elapsed_secs = now.duration_since(last_tick).as_secs_f64().max(0.1);
                last_tick = now;
                let cap_frames = stats_cap_counter.swap(0, Ordering::Relaxed);
                let sent_frames = stats_sent_counter.swap(0, Ordering::Relaxed);
                let capture_fps = (cap_frames as f64 / elapsed_secs).round() as u32;
                let sent_fps = (sent_frames as f64 / elapsed_secs).round() as u32;
                let payload = NativeScreenStatsPayload {
                    fps: sent_fps,
                    capture_fps,
                    sent_fps,
                    width: stats_w.load(Ordering::Relaxed),
                    height: stats_h.load(Ordering::Relaxed),
                    codec: codec_label.clone(),
                };
                let _ = stats_app.emit("native-screen-stats", payload);

                tokio::time::sleep(Duration::from_millis(2000)).await;
            }
        });

        let new_session = NativeCaptureSession {
            session_id,
            stop_flag: stop_flag.clone(),
            frame_slot,
            capture_control: Some(capture_control),
            worker_thread: Some(worker_thread),
            keepalive_task: Some(keepalive_task),
            stats_task: Some(stats_task),
            audio_init_task,
            audio_handle_slot,
            room_slot,
            room: Some(room),
        };

        // Re-verify `ACTIVE_SESSION_ID == session_id` and `stop_flag` under short `SESSION_OP_LOCK`,
        // atomically committing `new_session` or tearing down outside the lock if cancelled mid-connection.
        let mut stale_to_teardown: Option<NativeCaptureSession> = None;
        let cancelled_session: Option<NativeCaptureSession> = {
            let _op_guard = session_op_lock().lock().await;
            let mut guard = state_arc.lock().await;
            if stop_flag.load(Ordering::SeqCst)
                || ACTIVE_SESSION_ID.load(Ordering::SeqCst) != session_id
            {
                Some(new_session)
            } else {
                stale_to_teardown = guard.replace(new_session);
                None
            }
        };

        if let Some(stale) = stale_to_teardown {
            teardown_session(stale).await;
        }

        if let Some(cancelled) = cancelled_session {
            let _ = ACTIVE_SESSION_ID.compare_exchange(
                session_id,
                0,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
            teardown_session(cancelled).await;
            return Err("Phiên chia sẻ màn hình đã dừng trước khi hoàn tất khởi tạo.".to_string());
        }

        Ok(())
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::WindowsCaptureHandler;

pub async fn stop_session(state_arc: &Arc<Mutex<Option<NativeCaptureSession>>>) {
    #[cfg(target_os = "windows")]
    win_impl::stop_session_impl(state_arc).await;
    #[cfg(not(target_os = "windows"))]
    let _ = state_arc;
}

#[tauri::command]
pub async fn start_native_screen_share(
    app: AppHandle,
    state: State<'_, NativeCaptureState>,
    config: NativeShareConfig,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::start_session_impl(app, state.0.clone(), config).await
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, state, config);
        Err("Tính năng quay màn hình Native hiện chỉ hỗ trợ trên Windows.".to_string())
    }
}

#[tauri::command]
pub async fn stop_native_screen_share(
    app: AppHandle,
    state: State<'_, NativeCaptureState>,
) -> Result<(), String> {
    stop_session(&state.0).await;
    let _ = app.emit("native-screen-stopped", "Đã dừng chia sẻ màn hình.");
    Ok(())
}
