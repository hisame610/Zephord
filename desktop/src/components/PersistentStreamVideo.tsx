import { memo, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { VideoTrack } from "livekit-client";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";

interface PersistentStreamVideoProps {
  track: VideoTrack | null;
  streamKey?: string;
  className?: string;
  onVideoRef?: (el: HTMLVideoElement | null) => void;
  onWatchdogRecover?: (streamKey: string) => void;
}

const WATCHDOG_INTERVAL_MS = 2500;
const MAX_WATCHDOG_ATTEMPTS = 2;

export const PersistentStreamVideo = memo(function PersistentStreamVideo({
  track,
  streamKey,
  className = "h-full w-full object-contain",
  onVideoRef,
  onWatchdogRecover,
}: PersistentStreamVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onVideoRefLatest = useRef(onVideoRef);
  onVideoRefLatest.current = onVideoRef;
  const onWatchdogRecoverLatest = useRef(onWatchdogRecover);
  onWatchdogRecoverLatest.current = onWatchdogRecover;

  const [hasRenderedFrame, setHasRenderedFrame] = useState(false);

  const setElRef = (el: HTMLVideoElement | null) => {
    videoRef.current = el;
    onVideoRefLatest.current?.(el);
  };

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !track) {
      setHasRenderedFrame(false);
      return;
    }

    let disposed = false;
    let watchdogTimer: number | null = null;
    let watchdogAttempts = 0;

    videoEl.autoplay = true;
    videoEl.playsInline = true;
    // Stream audio is played separately via RemoteAudioController (Web Audio GainNode)
    videoEl.muted = true;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const markRenderedIfReady = () => {
      if (disposed || !videoEl) return false;
      if (videoEl.videoWidth > 0 && videoEl.readyState >= 2) {
        setHasRenderedFrame(true);
        clearWatchdog();
        return true;
      }
      return false;
    };

    const ensurePlaying = () => {
      if (disposed || !videoEl || isAppBackgroundPaused()) return;
      videoEl.muted = true;
      if (videoEl.paused && videoEl.readyState >= 0) {
        void videoEl.play().catch(() => {});
      }
      markRenderedIfReady();
    };

    const scheduleWatchdog = () => {
      clearWatchdog();
      if (
        disposed ||
        watchdogAttempts >= MAX_WATCHDOG_ATTEMPTS ||
        isAppBackgroundPaused()
      ) {
        return;
      }
      if (videoEl.videoWidth > 0 && !videoEl.paused) {
        return;
      }
      watchdogTimer = window.setTimeout(() => {
        watchdogTimer = null;
        if (disposed || !videoEl || isAppBackgroundPaused()) return;
        if (videoEl.videoWidth > 0 && !videoEl.paused) {
          setHasRenderedFrame(true);
          return;
        }
        watchdogAttempts += 1;
        if (streamKey) {
          onWatchdogRecoverLatest.current?.(streamKey);
        }
        try {
          track.detach(videoEl);
        } catch {
          // Ignore detach failure during watchdog retry
        }
        track.attach(videoEl);
        videoEl.muted = true;
        void videoEl.play().catch(() => {});
        if (watchdogAttempts < MAX_WATCHDOG_ATTEMPTS) {
          scheduleWatchdog();
        }
      }, WATCHDOG_INTERVAL_MS);
    };

    setHasRenderedFrame(videoEl.videoWidth > 0 && videoEl.readyState >= 2);
    track.attach(videoEl);
    if (isAppBackgroundPaused()) {
      if (!videoEl.paused) videoEl.pause();
    } else {
      ensurePlaying();
      if (videoEl.videoWidth === 0) {
        scheduleWatchdog();
      }
    }

    const onFrameSignal = () => {
      markRenderedIfReady();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible" && !isAppBackgroundPaused()) {
        ensurePlaying();
        if (videoEl.videoWidth === 0) {
          scheduleWatchdog();
        }
      }
    };
    const onFullscreen = () => {
      requestAnimationFrame(ensurePlaying);
    };
    const onResize = () => {
      ensurePlaying();
    };
    const onPause = () => {
      if (!disposed && !isAppBackgroundPaused()) {
        requestAnimationFrame(ensurePlaying);
      }
    };

    const unsubscribePower = subscribeAppPower((paused) => {
      if (disposed || !videoEl) return;
      if (paused) {
        clearWatchdog();
        if (!videoEl.paused) {
          videoEl.pause();
        }
      } else {
        ensurePlaying();
        if (videoEl.videoWidth === 0) {
          scheduleWatchdog();
        }
      }
    });

    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreen);
    window.addEventListener("resize", onResize);
    videoEl.addEventListener("loadedmetadata", ensurePlaying);
    videoEl.addEventListener("loadeddata", onFrameSignal);
    videoEl.addEventListener("playing", onFrameSignal);
    videoEl.addEventListener("canplay", ensurePlaying);
    videoEl.addEventListener("resize", onFrameSignal);
    videoEl.addEventListener("pause", onPause);

    return () => {
      disposed = true;
      clearWatchdog();
      unsubscribePower();
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.removeEventListener("resize", onResize);
      videoEl.removeEventListener("loadedmetadata", ensurePlaying);
      videoEl.removeEventListener("loadeddata", onFrameSignal);
      videoEl.removeEventListener("playing", onFrameSignal);
      videoEl.removeEventListener("canplay", ensurePlaying);
      videoEl.removeEventListener("resize", onFrameSignal);
      videoEl.removeEventListener("pause", onPause);
      track.detach(videoEl);
    };
  }, [track, streamKey]);

  return (
    <div className="relative h-full w-full min-h-0 min-w-0 overflow-hidden bg-black">
      <video
        ref={setElRef}
        autoPlay
        playsInline
        muted
        className={className}
      />
      {!hasRenderedFrame && track && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0E0A16]/90 px-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-[#D946EF]" />
          <span className="text-xs font-medium text-[#C4B5FD]">
            Đang kết nối luồng hình...
          </span>
        </div>
      )}
    </div>
  );
});
