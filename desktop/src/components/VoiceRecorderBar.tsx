import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Send,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  buildVoiceMessageFilename,
  formatVoiceDuration,
  MAX_VOICE_MESSAGE_SECS,
  MIN_VOICE_MESSAGE_SECS,
  notifyVoicePlaybackStart,
  pickSupportedVoiceMime,
  subscribeVoicePlaybackStart,
  type VoiceMessageExt,
} from "../lib/voiceMessage";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";

export interface VoiceRecorderBarProps {
  channelKey: string;
  onSendFile: (file: File) => Promise<void>;
  onCancel: () => void;
}

type RecorderPhase = "requesting" | "recording" | "preview" | "error";

interface PreviewAudio {
  blob: Blob;
  url: string;
  durationSecs: number;
  ext: VoiceMessageExt;
  mimeType: string;
}

const WAVEFORM_BAR_COUNT = 18;
const MIN_VALID_RECORDING_MS = 500;

function mapMicErrorToVietnamese(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      return "Bạn chưa cấp quyền sử dụng micro. Hãy bật quyền micro rồi thử lại.";
    }
    if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
      return "Không tìm thấy thiết bị micro nào khả dụng.";
    }
    if (err.name === "NotReadableError" || err.name === "TrackStartError") {
      return "Micro đang được ứng dụng khác sử dụng hoặc không thể truy cập.";
    }
  }
  return formatVietnameseError(err, "Không thể khởi động ghi âm micro.");
}

async function acquireMicrophoneStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Trình duyệt không hỗ trợ truy cập micro.");
  }
  const selectedMicId = useSettingsStore.getState().audioInputId;
  if (selectedMicId && selectedMicId !== "default") {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { ideal: selectedMicId },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === "OverconstrainedError" || err.name === "NotFoundError")
      ) {
        return navigator.mediaDevices.getUserMedia({ audio: true });
      }
      throw err;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

function createAudioRecorder(
  stream: MediaStream,
  mimeType: string,
): MediaRecorder {
  try {
    return new MediaRecorder(stream, {
      mimeType,
      audioBitsPerSecond: 32_000,
    });
  } catch {
    try {
      return new MediaRecorder(stream, { mimeType });
    } catch {
      return new MediaRecorder(stream);
    }
  }
}

export function VoiceRecorderBar({
  channelKey,
  onSendFile,
  onCancel,
}: VoiceRecorderBarProps) {
  const [phase, setPhase] = useState<RecorderPhase>("requesting");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewAudio | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSecs, setPlaybackSecs] = useState(0);
  const [isSending, setIsSending] = useState(false);
  const [isStoppingToSend, setIsStoppingToSend] = useState(false);

  const mountedRef = useRef(true);
  const sendingRef = useRef(false);
  const autoMutedCallRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const initialChannelRef = useRef(channelKey);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef(0);
  const chunksRef = useRef<Blob[]>([]);
  const autoSendOnStopRef = useRef(false);
  const discardOnStopRef = useRef(false);
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const onSendFileRef = useRef(onSendFile);
  const onCancelRef = useRef(onCancel);

  onSendFileRef.current = onSendFile;
  onCancelRef.current = onCancel;

  const revokePreviewUrl = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setIsPlaying(false);
    setPlaybackSecs(0);
  }, []);

  const releaseCaptureResources = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    analyserRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const stopRecorderSilently = useCallback(() => {
    discardOnStopRef.current = true;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped MediaRecorder errors
      }
    }
    releaseCaptureResources();
  }, [releaseCaptureResources]);

  const maybeAutoMuteCall = useCallback(() => {
    const voiceState = useVoiceStore.getState();
    if (
      voiceState.connectionState === "connected" &&
      !voiceState.isMuted &&
      !voiceState.isDeafened &&
      !voiceState.serverMuted &&
      !voiceState.serverDeafened &&
      voiceState.canSpeak &&
      useSettingsStore.getState().inputMode !== "push_to_talk"
    ) {
      autoMutedCallRef.current = true;
      void voiceState.toggleMute();
    }
  }, []);

  const restoreAutoMutedCall = useCallback(() => {
    if (!autoMutedCallRef.current) return;
    autoMutedCallRef.current = false;
    const voiceState = useVoiceStore.getState();
    if (
      voiceState.connectionState === "connected" &&
      voiceState.isMuted &&
      !voiceState.isDeafened &&
      !voiceState.serverMuted &&
      !voiceState.serverDeafened &&
      voiceState.canSpeak &&
      useSettingsStore.getState().inputMode !== "push_to_talk"
    ) {
      void voiceState.toggleMute();
    }
  }, []);

  const sendBuiltFile = useCallback(async (item: PreviewAudio) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setIsSending(true);
    setErrorMsg(null);
    try {
      const filename = buildVoiceMessageFilename(item.durationSecs, item.ext);
      const file = new File([item.blob], filename, {
        type: item.mimeType || item.blob.type || "audio/webm",
      });
      await onSendFileRef.current(file);
    } catch (err) {
      sendingRef.current = false;
      if (mountedRef.current) {
        setErrorMsg(
          formatVietnameseError(
            err,
            "Không thể gửi tin nhắn thoại. Vui lòng thử lại.",
          ),
        );
        setIsSending(false);
        setIsStoppingToSend(false);
      }
    }
  }, []);

  const startRecordingSession = useCallback(async () => {
    const seq = ++sessionSeqRef.current;
    stopRecorderSilently();
    revokePreviewUrl();
    setPreview(null);
    setErrorMsg(null);
    setElapsedMs(0);
    setPhase("requesting");
    sendingRef.current = false;
    setIsStoppingToSend(false);
    autoSendOnStopRef.current = false;
    discardOnStopRef.current = false;
    chunksRef.current = [];

    const picked = pickSupportedVoiceMime();
    if (!picked) {
      setErrorMsg("Trình duyệt không hỗ trợ ghi âm tin nhắn thoại.");
      setPhase("error");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await acquireMicrophoneStream();
    } catch (err) {
      if (!mountedRef.current || seq !== sessionSeqRef.current) return;
      setErrorMsg(mapMicErrorToVietnamese(err));
      setPhase("error");
      return;
    }

    if (!mountedRef.current || seq !== sessionSeqRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    streamRef.current = stream;

    // Set up lightweight AnalyserNode for waveform bars while recording
    try {
      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);
      audioCtxRef.current = audioCtx;
      analyserRef.current = analyser;
    } catch {
      // Waveform is decorative; recording continues even if AudioContext fails
    }

    let recorder: MediaRecorder;
    try {
      recorder = createAudioRecorder(stream, picked.mimeType);
    } catch (err) {
      releaseCaptureResources();
      setErrorMsg(mapMicErrorToVietnamese(err));
      setPhase("error");
      return;
    }

    recorderRef.current = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onstop = () => {
      recorderRef.current = null;
      releaseCaptureResources();
      restoreAutoMutedCall();

      if (
        discardOnStopRef.current ||
        !mountedRef.current ||
        seq !== sessionSeqRef.current
      ) {
        chunksRef.current = [];
        return;
      }

      const durationMs = Math.max(0, performance.now() - startTimeRef.current);
      const actualMime = recorder.mimeType || picked.mimeType;
      const blob = new Blob(chunksRef.current, { type: actualMime });
      chunksRef.current = [];

      if (durationMs < MIN_VALID_RECORDING_MS || blob.size === 0) {
        autoSendOnStopRef.current = false;
        setIsStoppingToSend(false);
        setErrorMsg("Bản ghi quá ngắn, hãy giữ lâu hơn 1 giây.");
        setPhase("error");
        return;
      }

      const durationSecs = Math.min(
        MAX_VOICE_MESSAGE_SECS,
        Math.max(MIN_VOICE_MESSAGE_SECS, Math.round(durationMs / 1000)),
      );
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      const nextPreview: PreviewAudio = {
        blob,
        url,
        durationSecs,
        ext: picked.ext,
        mimeType: actualMime,
      };
      setPreview(nextPreview);
      setPhase("preview");

      if (autoSendOnStopRef.current) {
        autoSendOnStopRef.current = false;
        void sendBuiltFile(nextPreview);
      }
    };

    notifyVoicePlaybackStart("recorder");
    maybeAutoMuteCall();
    startTimeRef.current = performance.now();
    recorder.start();
    setPhase("recording");

    timerRef.current = window.setInterval(() => {
      const ms = performance.now() - startTimeRef.current;
      setElapsedMs(ms);
      if (ms >= MAX_VOICE_MESSAGE_SECS * 1000) {
        const rec = recorderRef.current;
        if (rec && rec.state === "recording") {
          rec.stop();
        }
      }
    }, 100);

    const analyser = analyserRef.current;
    if (analyser) {
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const drawWaveform = () => {
        if (!mountedRef.current || !analyserRef.current) return;
        if (!document.hidden) {
          analyserRef.current.getByteFrequencyData(bins);
          for (let i = 0; i < WAVEFORM_BAR_COUNT; i++) {
            const bar = barRefs.current[i];
            if (!bar) continue;
            const binIdx = Math.min(
              bins.length - 1,
              Math.floor((i * bins.length) / WAVEFORM_BAR_COUNT),
            );
            const scale = 0.22 + (bins[binIdx] / 255) * 0.78;
            bar.style.transform = `scaleY(${scale.toFixed(2)})`;
          }
        }
        rafRef.current = requestAnimationFrame(drawWaveform);
      };
      rafRef.current = requestAnimationFrame(drawWaveform);
    }
  }, [
    maybeAutoMuteCall,
    releaseCaptureResources,
    restoreAutoMutedCall,
    revokePreviewUrl,
    sendBuiltFile,
    stopRecorderSilently,
  ]);

  // Pause preview playback if another VoiceMessagePlayer starts playing
  useEffect(() => {
    return subscribeVoicePlaybackStart((activeId) => {
      if (activeId !== "recorder") {
        const audio = audioRef.current;
        if (audio && !audio.paused) {
          audio.pause();
          setIsPlaying(false);
        }
      }
    });
  }, []);

  // Start recording on mount, clean up everything on unmount
  useEffect(() => {
    mountedRef.current = true;
    void startRecordingSession();
    return () => {
      mountedRef.current = false;
      sessionSeqRef.current += 1;
      stopRecorderSilently();
      restoreAutoMutedCall();
      revokePreviewUrl();
    };
  }, [
    startRecordingSession,
    stopRecorderSilently,
    restoreAutoMutedCall,
    revokePreviewUrl,
  ]);

  // Auto-cancel cleanly if user switches channel or DM
  useEffect(() => {
    if (channelKey !== initialChannelRef.current) {
      stopRecorderSilently();
      restoreAutoMutedCall();
      revokePreviewUrl();
      onCancelRef.current();
    }
  }, [
    channelKey,
    stopRecorderSilently,
    restoreAutoMutedCall,
    revokePreviewUrl,
  ]);

  const handleStopToPreview = () => {
    if (isStoppingToSend || sendingRef.current) return;
    autoSendOnStopRef.current = false;
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") {
      rec.stop();
    }
  };

  const handleSendImmediately = () => {
    if (
      elapsedMs < MIN_VOICE_MESSAGE_SECS * 1000 ||
      isStoppingToSend ||
      sendingRef.current
    ) {
      return;
    }
    autoSendOnStopRef.current = true;
    setIsStoppingToSend(true);
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") {
      rec.stop();
    } else {
      autoSendOnStopRef.current = false;
      setIsStoppingToSend(false);
    }
  };

  const handleCancelAll = () => {
    stopRecorderSilently();
    restoreAutoMutedCall();
    revokePreviewUrl();
    onCancel();
  };

  const togglePlayPreview = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      notifyVoicePlaybackStart("recorder");
      void audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    }
  };

  const elapsedSecs = Math.min(
    MAX_VOICE_MESSAGE_SECS,
    Math.floor(elapsedMs / 1000),
  );
  const canSendNow = elapsedMs >= MIN_VOICE_MESSAGE_SECS * 1000;
  const progressPct =
    preview && preview.durationSecs > 0
      ? Math.min(100, (playbackSecs / preview.durationSecs) * 100)
      : 0;

  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-purple-500/30 bg-[#251c38] px-3 py-2 text-sm text-white">
      {errorMsg && phase === "preview" && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/15 px-2.5 py-1 text-xs text-rose-200">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-200 hover:text-white"
            title="Đóng thông báo"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {phase === "requesting" && (
        <div className="flex items-center justify-between gap-3 py-0.5">
          <div className="flex items-center gap-2 text-xs text-[#c4b5fd]">
            <Loader2 className="h-4 w-4 animate-spin text-[#e879f9]" />
            <span>Đang kết nối micro...</span>
          </div>
          <button
            type="button"
            onClick={handleCancelAll}
            className="rounded-lg px-2.5 py-1 text-xs text-[#c4b5fd] transition hover:bg-[#2e2246] hover:text-white"
          >
            Hủy
          </button>
        </div>
      )}

      {phase === "error" && (
        <div className="flex items-center justify-between gap-3 py-0.5">
          <span className="min-w-0 flex-1 text-xs text-rose-200">
            {errorMsg ?? "Không thể ghi âm tin nhắn thoại."}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void startRecordingSession()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#2e2246] px-2.5 py-1 text-xs font-medium text-white transition hover:bg-[#3b2c59]"
              title="Thu lại"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Thu lại</span>
            </button>
            <button
              type="button"
              onClick={handleCancelAll}
              className="rounded-lg border border-purple-500/25 px-2.5 py-1 text-xs text-[#c4b5fd] transition hover:bg-[#2e2246] hover:text-white"
            >
              Đóng
            </button>
          </div>
        </div>
      )}

      {phase === "recording" && (
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleCancelAll}
            title="Hủy ghi âm"
            className="rounded-lg p-1.5 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-200"
          >
            <Trash2 className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-500" />
            <span className="font-mono text-xs font-semibold tabular-nums text-[#f5d0fe]">
              {formatVoiceDuration(elapsedSecs)} /{" "}
              {formatVoiceDuration(MAX_VOICE_MESSAGE_SECS)}
            </span>
          </div>

          <div
            className="flex h-7 flex-1 items-center justify-center gap-1 overflow-hidden px-1"
            aria-hidden="true"
          >
            {Array.from({ length: WAVEFORM_BAR_COUNT }, (_, idx) => (
              <span
                key={idx}
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                style={{ transform: "scaleY(0.25)" }}
                className="h-5 w-1 origin-center rounded-full bg-gradient-to-t from-[#b545f0] to-[#ec4899] transition-transform duration-75"
              />
            ))}
          </div>

          <button
            type="button"
            disabled={isStoppingToSend}
            onClick={handleStopToPreview}
            title="Dừng để nghe lại"
            className="inline-flex items-center gap-1 rounded-lg bg-[#2e2246] px-2.5 py-1.5 text-xs font-medium text-[#e9d5ff] transition hover:bg-[#3b2c59] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            <span>Dừng</span>
          </button>

          <button
            type="button"
            disabled={!canSendNow || isStoppingToSend}
            onClick={handleSendImmediately}
            title={
              canSendNow
                ? "Gửi ngay tin nhắn thoại"
                : "Ghi ít nhất 1 giây để gửi ngay"
            }
            className="btn-accent-gradient inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Gửi</span>
          </button>
        </div>
      )}

      {phase === "preview" && preview && (
        <div className="flex items-center gap-2.5">
          <audio
            ref={audioRef}
            src={preview.url}
            preload="auto"
            onTimeUpdate={(e) => {
              setPlaybackSecs(e.currentTarget.currentTime);
            }}
            onEnded={() => {
              setIsPlaying(false);
              setPlaybackSecs(0);
            }}
            className="hidden"
          />

          <button
            type="button"
            disabled={isSending}
            onClick={handleCancelAll}
            title="Hủy bản ghi"
            className="rounded-lg p-1.5 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={isSending}
            onClick={togglePlayPreview}
            title={isPlaying ? "Tạm dừng" : "Nghe lại"}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white transition hover:brightness-110 disabled:opacity-40"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            )}
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#161122]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#b545f0] to-[#ec4899] transition-[width] duration-100"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="shrink-0 font-mono text-xs tabular-nums text-[#c4b5fd]">
              {formatVoiceDuration(playbackSecs)} /{" "}
              {formatVoiceDuration(preview.durationSecs)}
            </span>
          </div>

          <button
            type="button"
            disabled={isSending}
            onClick={() => void startRecordingSession()}
            title="Thu lại"
            className="inline-flex items-center gap-1 rounded-lg bg-[#2e2246] px-2.5 py-1.5 text-xs font-medium text-[#e9d5ff] transition hover:bg-[#3b2c59] hover:text-white disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Thu lại</span>
          </button>

          <button
            type="button"
            disabled={isSending}
            onClick={() => void sendBuiltFile(preview)}
            title="Gửi tin nhắn thoại"
            className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Đang gửi...</span>
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                <span>Gửi</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

export default VoiceRecorderBar;
