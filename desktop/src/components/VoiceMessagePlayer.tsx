import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Download, Loader2, Pause, Play } from "lucide-react";
import {
  buildDeterministicWaveform,
  formatVoiceDuration,
  isSafeMediaUrl,
  notifyVoicePlaybackStart,
  parseVoiceMessageMeta,
  subscribeVoicePlaybackStart,
} from "../lib/voiceMessage";

export interface VoiceMessagePlayerProps {
  id: string;
  url: string;
  filename: string;
  mimeType?: string | null;
}

const SPEED_STEPS = [1, 1.5, 2] as const;

export function VoiceMessagePlayer({
  id,
  url,
  filename,
  mimeType,
}: VoiceMessagePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState<number | null>(null);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [hasError, setHasError] = useState(false);

  const safeUrl = useMemo(() => isSafeMediaUrl(url), [url]);
  const fallbackDuration = useMemo(
    () => parseVoiceMessageMeta(filename, mimeType).durationSecs,
    [filename, mimeType],
  );
  const bars = useMemo(
    () => buildDeterministicWaveform(id || filename, 28),
    [id, filename],
  );

  const playbackRate = SPEED_STEPS[speedIndex];
  const totalDuration = audioDuration ?? fallbackDuration ?? 0;
  const progress =
    totalDuration > 0
      ? Math.min(1, Math.max(0, currentTime / totalDuration))
      : 0;

  useEffect(() => {
    const unsubscribe = subscribeVoicePlaybackStart((activeId) => {
      if (activeId !== id) {
        const el = audioRef.current;
        if (el && !el.paused) {
          el.pause();
        }
      }
    });
    return () => {
      unsubscribe();
      const el = audioRef.current;
      if (el) {
        el.pause();
      }
    };
  }, [id]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const syncDurationFromElement = useCallback((el: HTMLAudioElement) => {
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setAudioDuration(el.duration);
    }
  }, []);

  const togglePlay = useCallback(async () => {
    const el = audioRef.current;
    if (!el || !safeUrl || hasError) return;

    if (!el.paused) {
      el.pause();
      return;
    }

    notifyVoicePlaybackStart(id);
    setIsLoading(el.readyState < 2);
    try {
      el.playbackRate = playbackRate;
      await el.play();
    } catch {
      setIsLoading(false);
      setIsPlaying(false);
    }
  }, [hasError, id, playbackRate, safeUrl]);

  const seekByRatio = useCallback(
    (ratio: number) => {
      const clamped = Math.min(1, Math.max(0, ratio));
      const el = audioRef.current;
      const targetDuration =
        el && Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : totalDuration;
      if (targetDuration <= 0) return;

      const nextTime = clamped * targetDuration;
      setCurrentTime(nextTime);
      if (el && safeUrl && !hasError) {
        try {
          el.currentTime = nextTime;
        } catch {
          // Ignore seek before metadata is loaded
        }
      }
    },
    [hasError, safeUrl, totalDuration],
  );

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const container = waveformRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      seekByRatio((clientX - rect.left) / rect.width);
    },
    [seekByRatio],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!safeUrl || hasError) return;
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    seekFromClientX(e.clientX);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWaveformKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!safeUrl || hasError || totalDuration <= 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seekByRatio((currentTime + 2) / totalDuration);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekByRatio((currentTime - 2) / totalDuration);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      void togglePlay();
    }
  };

  const cycleSpeed = () => {
    setSpeedIndex((prev) => (prev + 1) % SPEED_STEPS.length);
  };

  if (!safeUrl || hasError) {
    return (
      <div className="flex w-full max-w-[320px] items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-[#1e162e] px-3 py-2 text-xs text-rose-200">
        <span>Không thể phát tin nhắn thoại</span>
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-[320px] items-center gap-2.5 rounded-xl border border-purple-500/25 bg-[#1e162e] px-3 py-2 shadow-sm [overflow-wrap:normal]">
      <audio
        ref={audioRef}
        src={url}
        preload="none"
        onLoadStart={() => {
          if (isPlaying) setIsLoading(true);
        }}
        onWaiting={() => setIsLoading(true)}
        onCanPlay={() => {
          setIsLoading(false);
          if (audioRef.current) syncDurationFromElement(audioRef.current);
        }}
        onLoadedMetadata={() => {
          if (audioRef.current) syncDurationFromElement(audioRef.current);
        }}
        onDurationChange={() => {
          if (audioRef.current) syncDurationFromElement(audioRef.current);
        }}
        onPlay={() => {
          setIsPlaying(true);
          setIsLoading(false);
        }}
        onPlaying={() => {
          setIsPlaying(true);
          setIsLoading(false);
        }}
        onPause={() => {
          setIsPlaying(false);
          setIsLoading(false);
        }}
        onEnded={() => {
          setIsPlaying(false);
          setIsLoading(false);
          setCurrentTime(0);
        }}
        onTimeUpdate={() => {
          const el = audioRef.current;
          if (!el || isScrubbingRef.current) return;
          setCurrentTime(el.currentTime);
          syncDurationFromElement(el);
        }}
        onError={() => {
          setIsPlaying(false);
          setIsLoading(false);
          setHasError(true);
        }}
      />

      <button
        type="button"
        onClick={() => void togglePlay()}
        aria-label={
          isPlaying ? "Tạm dừng tin nhắn thoại" : "Phát tin nhắn thoại"
        }
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#a855f7] to-[#d946ef] text-white shadow transition hover:brightness-110 active:scale-95"
      >
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : isPlaying ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : (
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        )}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          ref={waveformRef}
          role="slider"
          tabIndex={0}
          aria-label="Phát tin nhắn thoại"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalDuration)}
          aria-valuenow={Math.round(currentTime)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleWaveformKeyDown}
          className="flex h-7 cursor-pointer touch-none items-center gap-[2px] focus:outline-none"
        >
          {bars.map((height, idx) => {
            const barRatio = (idx + 0.5) / bars.length;
            const active = barRatio <= progress;
            return (
              <span
                key={idx}
                style={{ height: `${Math.round(height * 100)}%` }}
                className={`w-1 flex-1 rounded-full transition-colors ${
                  active
                    ? "bg-gradient-to-t from-[#a855f7] to-[#ec4899]"
                    : "bg-[#4c3d6e] hover:bg-[#6b5699]"
                }`}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] leading-none text-[#b8add8]">
          <span className="whitespace-nowrap shrink-0 tabular-nums">
            {formatVoiceDuration(currentTime)} /{" "}
            {formatVoiceDuration(totalDuration)}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={cycleSpeed}
              title="Tốc độ phát"
              className="rounded bg-[#2b2042] px-1.5 py-0.5 text-[10px] font-semibold text-[#e9d5ff] transition hover:bg-[#3b2c59]"
            >
              {playbackRate}x
            </button>
            <a
              href={url}
              download={filename}
              target="_blank"
              rel="noreferrer noopener"
              title="Tải xuống"
              aria-label="Tải xuống tin nhắn thoại"
              className="rounded p-0.5 text-[#9a8ec2] transition hover:bg-[#2b2042] hover:text-white"
            >
              <Download className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

export default VoiceMessagePlayer;
