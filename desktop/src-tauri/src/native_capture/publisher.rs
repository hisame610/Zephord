use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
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
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeScreenStatsPayload {
    pub fps: u32,
    pub width: u32,
    pub height: u32,
    pub codec: String,
}

#[cfg(target_os = "windows")]
pub struct NativeCaptureSession {
    pub session_id: u64,
    pub stop_flag: Arc<AtomicBool>,
    pub capture_control: Option<
        windows_capture::capture::CaptureControl<
            WindowsCaptureHandler,
            String,
        >,
    >,
    pub stats_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub audio_handle: Option<super::audio::NativeAudioCaptureHandle>,
    pub room: Arc<livekit::Room>,
}

#[cfg(not(target_os = "windows"))]
pub struct NativeCaptureSession {
    pub session_id: u64,
}

#[derive(Default)]
pub struct NativeCaptureState(pub Arc<Mutex<Option<NativeCaptureSession>>>);

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[cfg(target_os = "windows")]
mod win_impl {
    use std::time::{Duration, Instant};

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
        graphics_capture_api::InternalCaptureControl,
        monitor::Monitor,
        settings::{
            ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
            MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
        },
        window::Window,
    };

    use super::*;

    pub struct CaptureHandlerFlags {
        pub session_id: u64,
        pub target_width: u32,
        pub target_height: u32,
        pub target_fps: u32,
        pub stop_flag: Arc<AtomicBool>,
        pub frame_counter: Arc<AtomicU32>,
        pub latest_width: Arc<AtomicU32>,
        pub latest_height: Arc<AtomicU32>,
        pub video_source: NativeVideoSource,
        pub app: AppHandle,
        pub state_arc: Arc<Mutex<Option<NativeCaptureSession>>>,
        pub room: Arc<Room>,
        pub closed_notified: Arc<AtomicBool>,
    }

    pub struct WindowsCaptureHandler {
        session_id: u64,
        target_width: u32,
        target_height: u32,
        frame_interval: Duration,
        started_at: Instant,
        last_frame_at: Option<Instant>,
        stop_flag: Arc<AtomicBool>,
        frame_counter: Arc<AtomicU32>,
        latest_width: Arc<AtomicU32>,
        latest_height: Arc<AtomicU32>,
        video_source: NativeVideoSource,
        app: AppHandle,
        state_arc: Arc<Mutex<Option<NativeCaptureSession>>>,
        room: Arc<Room>,
        closed_notified: Arc<AtomicBool>,
        resizer: Resizer,
        resize_options: ResizeOptions,
        src_packed_bgra: Vec<u8>,
        dst_resized_bgra: Vec<u8>,
        i420_ring: Vec<VideoFrame<I420Buffer>>,
        i420_ring_dims: (u32, u32),
        i420_ring_idx: usize,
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
        let sw = (src_w & !1).max(2);
        let sh = (src_h & !1).max(2);
        if sw <= max_w && sh <= max_h {
            return (sw, sh);
        }
        let scale_w = max_w as f64 / sw as f64;
        let scale_h = max_h as f64 / sh as f64;
        let scale = scale_w.min(scale_h);
        let out_w = (((sw as f64 * scale).round() as u32) & !1).max(2);
        let out_h = (((sh as f64 * scale).round() as u32) & !1).max(2);
        (out_w.min(max_w), out_h.min(max_h))
    }

    impl GraphicsCaptureApiHandler for WindowsCaptureHandler {
        type Flags = CaptureHandlerFlags;
        type Error = String;

        fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
            let f = ctx.flags;
            let fps = f.target_fps.clamp(15, 120) as u64;
            let target_w = (f.target_width & !1).max(320);
            let target_h = (f.target_height & !1).max(240);
            Ok(Self {
                session_id: f.session_id,
                target_width: target_w,
                target_height: target_h,
                frame_interval: Duration::from_micros(1_000_000 / fps),
                started_at: Instant::now(),
                last_frame_at: None,
                stop_flag: f.stop_flag,
                frame_counter: f.frame_counter,
                latest_width: f.latest_width,
                latest_height: f.latest_height,
                video_source: f.video_source,
                app: f.app,
                state_arc: f.state_arc,
                room: f.room,
                closed_notified: f.closed_notified,
                resizer: Resizer::new(),
                resize_options: ResizeOptions::new()
                    .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
                    .use_alpha(false),
                src_packed_bgra: Vec::new(),
                dst_resized_bgra: Vec::with_capacity((target_w as usize) * (target_h as usize) * 4),
                i420_ring: Vec::with_capacity(3),
                i420_ring_dims: (0, 0),
                i420_ring_idx: 0,
            })
        }

        fn on_frame_arrived(
            &mut self,
            frame: &mut Frame,
            capture_control: InternalCaptureControl,
        ) -> Result<(), Self::Error> {
            if self.stop_flag.load(Ordering::Relaxed) {
                capture_control.stop();
                return Ok(());
            }

            // Frame pacing MUST run BEFORE frame.buffer() to avoid copying VRAM -> RAM on skipped frames
            let now = Instant::now();
            if let Some(prev) = self.last_frame_at {
                if now.duration_since(prev) < self.frame_interval {
                    return Ok(());
                }
            }
            self.last_frame_at = Some(now);

            let mut buf = frame
                .buffer()
                .map_err(|err| format!("Lỗi đọc buffer khung hình: {err}"))?;

            let src_w = buf.width();
            let src_h = buf.height();
            let row_pitch = buf.row_pitch();
            let even_w = src_w & !1;
            let even_h = src_h & !1;

            if even_w < 2 || even_h < 2 {
                return Ok(());
            }

            let min_required_bytes = (row_pitch as usize).saturating_mul(even_h as usize);
            let raw_bgra = buf.as_raw_buffer();
            if raw_bgra.len() < min_required_bytes {
                return Ok(());
            }

            let (out_w, out_h) = fit_even_dimensions(
                even_w,
                even_h,
                self.target_width,
                self.target_height,
            );

            if self.i420_ring_dims != (out_w, out_h) || self.i420_ring.len() != 3 {
                self.i420_ring.clear();
                for _ in 0..3 {
                    self.i420_ring.push(VideoFrame::new(
                        VideoRotation::VideoRotation0,
                        I420Buffer::new(out_w, out_h),
                    ));
                }
                self.i420_ring_dims = (out_w, out_h);
                self.i420_ring_idx = 0;
            }

            let ring_len = self.i420_ring.len();
            let slot = &mut self.i420_ring[self.i420_ring_idx];
            self.i420_ring_idx = (self.i420_ring_idx + 1) % ring_len;

            if out_w == even_w && out_h == even_h {
                let (stride_y, stride_u, stride_v) = slot.buffer.strides();
                let (dst_y, dst_u, dst_v) = slot.buffer.data_mut();
                // Windows DXGI BGRA8 bytes [B, G, R, A] map directly to libyuv's ARGBToI420 layout
                yuv_helper::argb_to_i420(
                    raw_bgra,
                    row_pitch,
                    dst_y,
                    stride_y,
                    dst_u,
                    stride_u,
                    dst_v,
                    stride_v,
                    out_w as i32,
                    out_h as i32,
                );
            } else {
                let src_row_bytes = even_w.saturating_mul(4);
                let src_packed_bytes = (src_row_bytes as usize) * (even_h as usize);
                let direct_src = if row_pitch == src_row_bytes {
                    ImageRef::new(even_w, even_h, &raw_bgra[..src_packed_bytes], PixelType::U8x4)
                        .ok()
                } else {
                    None
                };

                let dst_bytes = (out_w as usize) * (out_h as usize) * 4;
                if self.dst_resized_bgra.len() != dst_bytes {
                    self.dst_resized_bgra.resize(dst_bytes, 0);
                }

                let mut dst_img = Image::from_slice_u8(
                    out_w,
                    out_h,
                    &mut self.dst_resized_bgra,
                    PixelType::U8x4,
                )
                .map_err(|err| format!("Lỗi tạo buffer ảnh đích: {err}"))?;

                if let Some(src_img) = direct_src {
                    self.resizer
                        .resize(&src_img, &mut dst_img, &self.resize_options)
                        .map_err(|err| format!("Lỗi thu phóng SIMD: {err}"))?;
                } else {
                    copy_bgra_rows_packed(
                        &mut self.src_packed_bgra,
                        raw_bgra,
                        row_pitch,
                        even_w,
                        even_h,
                    );
                    let src_img = ImageRef::new(
                        even_w,
                        even_h,
                        &self.src_packed_bgra,
                        PixelType::U8x4,
                    )
                    .map_err(|err| format!("Lỗi tạo buffer ảnh nguồn: {err}"))?;
                    self.resizer
                        .resize(&src_img, &mut dst_img, &self.resize_options)
                        .map_err(|err| format!("Lỗi thu phóng SIMD: {err}"))?;
                }

                let (stride_y, stride_u, stride_v) = slot.buffer.strides();
                let (dst_y, dst_u, dst_v) = slot.buffer.data_mut();
                yuv_helper::argb_to_i420(
                    &self.dst_resized_bgra,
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
            }

            slot.timestamp_us = now.duration_since(self.started_at).as_micros() as i64;
            self.video_source.capture_frame(slot);
            self.frame_counter.fetch_add(1, Ordering::Relaxed);
            self.latest_width.store(out_w, Ordering::Relaxed);
            self.latest_height.store(out_h, Ordering::Relaxed);

            Ok(())
        }

        fn on_closed(&mut self) -> Result<(), Self::Error> {
            // Only notify frontend / tear down room if the user did not explicitly trigger stop_session
            if !self.stop_flag.swap(true, Ordering::SeqCst)
                && !self.closed_notified.swap(true, Ordering::SeqCst)
            {
                let app = self.app.clone();
                let state_arc = self.state_arc.clone();
                let room = self.room.clone();
                let session_id = self.session_id;

                tauri::async_runtime::spawn(async move {
                    let audio_handle = {
                        let mut guard = state_arc.lock().await;
                        if guard.as_ref().is_some_and(|s| s.session_id == session_id) {
                            if let Some(mut s) = guard.take() {
                                if let Some(handle) = s.stats_task.take() {
                                    handle.abort();
                                }
                                let _ = s.capture_control.take();
                                s.audio_handle.take()
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    };
                    if let Some(ah) = audio_handle {
                        ah.stop_and_join().await;
                    }
                    let _ = room.close().await;
                    let _ = app.emit("native-screen-stopped", ());
                });
            }
            Ok(())
        }
    }

    fn parse_dims_from_title(title: &str) -> Option<(u32, u32)> {
        let open = title.rfind('(')?;
        let close = title.rfind(')')?;
        if close <= open {
            return None;
        }
        let inner = &title[open + 1..close];
        let sep = if inner.contains('×') { '×' } else { 'x' };
        let mut parts = inner.split(sep);
        let w = parts.next()?.trim().parse::<u32>().ok()?;
        let h = parts.next()?.trim().parse::<u32>().ok()?;
        Some((w, h))
    }

    fn resolve_monitor(source_id: &str, source_title: &str) -> Result<Monitor, String> {
        let monitors = Monitor::enumerate()
            .map_err(|err| format!("Không thể liệt kê màn hình Windows: {err}"))?;
        if monitors.is_empty() {
            return Err("Không tìm thấy màn hình nào để chia sẻ.".to_string());
        }

        if let Some((tw, th)) = parse_dims_from_title(source_title) {
            let prefer_primary = source_title.contains("Màn hình 1");
            if prefer_primary {
                if let Ok(primary) = Monitor::primary() {
                    if primary.width().ok() == Some(tw) && primary.height().ok() == Some(th) {
                        return Ok(primary);
                    }
                }
            }
            for mon in &monitors {
                if mon.width().ok() == Some(tw) && mon.height().ok() == Some(th) {
                    return Ok(*mon);
                }
            }
        }

        if let Some(num_str) = source_id.strip_prefix("screen:") {
            if let Ok(raw_num) = num_str.trim().parse::<usize>() {
                if raw_num >= 1 {
                    if let Ok(mon) = Monitor::from_index(raw_num) {
                        return Ok(mon);
                    }
                }
            }
        }

        Monitor::primary().or_else(|_| Ok(monitors[0]))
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

    pub async fn stop_session_impl(state_arc: &Arc<Mutex<Option<NativeCaptureSession>>>) {
        let existing = {
            let mut guard = state_arc.lock().await;
            guard.take()
        };

        let Some(mut session) = existing else {
            return;
        };

        session.stop_flag.store(true, Ordering::SeqCst);
        if let Some(stats_task) = session.stats_task.take() {
            stats_task.abort();
        }
        if let Some(audio_handle) = session.audio_handle.take() {
            audio_handle.stop_and_join().await;
        }
        if let Some(control) = session.capture_control.take() {
            let _ = tauri::async_runtime::spawn_blocking(move || control.stop()).await;
        }
        let _ = session.room.close().await;
    }

    pub async fn start_session_impl(
        app: AppHandle,
        state_arc: Arc<Mutex<Option<NativeCaptureSession>>>,
        config: NativeShareConfig,
    ) -> Result<(), String> {
        stop_session_impl(&state_arc).await;

        let target_w = (config.target_width.max(320)) & !1;
        let target_h = (config.target_height.max(240)) & !1;
        let target_fps = config.target_fps.clamp(15, 120);

        let mut room_options = RoomOptions::default();
        room_options.auto_subscribe = false;
        let (room, _events) = Room::connect(&config.livekit_url, &config.token, room_options)
            .await
            .map_err(|err| format!("Không thể kết nối luồng phát LiveKit Native: {err}"))?;
        let room = Arc::new(room);

        let video_source = NativeVideoSource::new(
            VideoResolution {
                width: target_w,
                height: target_h,
            },
            true,
        );

        let local_track = LocalVideoTrack::create_video_track(
            "screen_video",
            RtcVideoSource::Native(video_source.clone()),
        );

        let publish_options = TrackPublishOptions {
            source: TrackSource::Screenshare,
            video_codec: VideoCodec::H264,
            simulcast: false,
            video_encoding: Some(VideoEncoding {
                max_bitrate: (config.max_bitrate_kbps as u64).saturating_mul(1000),
                max_framerate: target_fps as f64,
            }),
            ..Default::default()
        };

        if let Err(err) = room
            .local_participant()
            .publish_track(LocalTrack::Video(local_track), publish_options)
            .await
        {
            let _ = room.close().await;
            return Err(format!("Không thể phát video H.264 lên LiveKit: {err}"));
        }

        let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let closed_notified = Arc::new(AtomicBool::new(false));
        let frame_counter = Arc::new(AtomicU32::new(0));
        let latest_width = Arc::new(AtomicU32::new(target_w));
        let latest_height = Arc::new(AtomicU32::new(target_h));

        let flags = CaptureHandlerFlags {
            session_id,
            target_width: target_w,
            target_height: target_h,
            target_fps,
            stop_flag: stop_flag.clone(),
            frame_counter: frame_counter.clone(),
            latest_width: latest_width.clone(),
            latest_height: latest_height.clone(),
            video_source,
            app: app.clone(),
            state_arc: state_arc.clone(),
            room: room.clone(),
            closed_notified,
        };

        let capture_result = if config.source_kind == "screen" {
            match resolve_monitor(&config.source_id, &config.source_title) {
                Ok(monitor) => WindowsCaptureHandler::start_free_threaded(Settings::new(
                    monitor,
                    CursorCaptureSettings::WithCursor,
                    DrawBorderSettings::WithoutBorder,
                    SecondaryWindowSettings::Default,
                    MinimumUpdateIntervalSettings::Default,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    flags,
                )),
                Err(err) => {
                    let _ = room.close().await;
                    return Err(err);
                }
            }
        } else {
            match resolve_window(&config.source_id, &config.source_title, config.source_pid) {
                Ok(window) => WindowsCaptureHandler::start_free_threaded(Settings::new(
                    window,
                    CursorCaptureSettings::WithCursor,
                    DrawBorderSettings::WithoutBorder,
                    SecondaryWindowSettings::Default,
                    MinimumUpdateIntervalSettings::Default,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    flags,
                )),
                Err(err) => {
                    let _ = room.close().await;
                    return Err(err);
                }
            }
        };

        let capture_control = match capture_result {
            Ok(control) => control,
            Err(err) => {
                let _ = room.close().await;
                return Err(format!("Không thể khởi động bộ quay GPU Windows: {err}"));
            }
        };

        let audio_handle = if config.include_audio {
            match crate::native_capture::audio::start_native_audio_capture(
                &room,
                stop_flag.clone(),
                &config.source_kind,
                config.source_pid,
            )
            .await
            {
                Ok(handle) => Some(handle),
                Err(err) => {
                    eprintln!(
                        "[Zephord NativeAudio] Bỏ qua âm thanh stream (video vẫn tiếp tục): {err}"
                    );
                    None
                }
            }
        } else {
            None
        };

        let stats_stop = stop_flag.clone();
        let stats_app = app.clone();
        let stats_counter = frame_counter.clone();
        let stats_w = latest_width.clone();
        let stats_h = latest_height.clone();

        let stats_task = tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(3));
            // Skip immediate first tick
            interval.tick().await;
            while !stats_stop.load(Ordering::Relaxed) {
                interval.tick().await;
                if stats_stop.load(Ordering::Relaxed) {
                    break;
                }
                let frames = stats_counter.swap(0, Ordering::Relaxed);
                let fps = (frames + 1) / 3;
                let payload = NativeScreenStatsPayload {
                    fps,
                    width: stats_w.load(Ordering::Relaxed),
                    height: stats_h.load(Ordering::Relaxed),
                    codec: "H.264 (Native)".to_string(),
                };
                let _ = stats_app.emit("native-screen-stats", payload);
            }
        });

        let mut guard = state_arc.lock().await;
        *guard = Some(NativeCaptureSession {
            session_id,
            stop_flag,
            capture_control: Some(capture_control),
            stats_task: Some(stats_task),
            audio_handle,
            room,
        });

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
        return win_impl::start_session_impl(app, state.0.clone(), config).await;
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
    let _ = app.emit("native-screen-stopped", ());
    Ok(())
}
