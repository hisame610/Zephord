import { memo, useEffect, useRef } from "react";
import type { VideoTrack } from "livekit-client";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";

interface PersistentStreamVideoProps {
  track: VideoTrack | null;
  className?: string;
  onVideoRef?: (el: HTMLVideoElement | null) => void;
}

export const PersistentStreamVideo = memo(function PersistentStreamVideo({
  track,
  className = "h-full w-full object-contain",
  onVideoRef,
}: PersistentStreamVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onVideoRefLatest = useRef(onVideoRef);
  onVideoRefLatest.current = onVideoRef;

  const setElRef = (el: HTMLVideoElement | null) => {
    videoRef.current = el;
    onVideoRefLatest.current?.(el);
  };

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !track) return;

    let disposed = false;
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    // Stream audio is played separately via RemoteAudioController (Web Audio GainNode)
    videoEl.muted = true;

    const ensurePlaying = () => {
      if (disposed || !videoEl || isAppBackgroundPaused()) return;
      videoEl.muted = true;
      if (videoEl.paused && videoEl.readyState >= 0) {
        void videoEl.play().catch(() => {});
      }
    };

    track.attach(videoEl);
    if (isAppBackgroundPaused()) {
      if (!videoEl.paused) videoEl.pause();
    } else {
      ensurePlaying();
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible" && !isAppBackgroundPaused()) {
        ensurePlaying();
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
        if (!videoEl.paused) {
          videoEl.pause();
        }
      } else {
        ensurePlaying();
      }
    });

    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreen);
    window.addEventListener("resize", onResize);
    videoEl.addEventListener("loadedmetadata", ensurePlaying);
    videoEl.addEventListener("canplay", ensurePlaying);
    videoEl.addEventListener("pause", onPause);

    return () => {
      disposed = true;
      unsubscribePower();
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.removeEventListener("resize", onResize);
      videoEl.removeEventListener("loadedmetadata", ensurePlaying);
      videoEl.removeEventListener("canplay", ensurePlaying);
      videoEl.removeEventListener("pause", onPause);
      track.detach(videoEl);
    };
  }, [track]);

  return (
    <video
      ref={setElRef}
      autoPlay
      playsInline
      muted
      className={className}
    />
  );
});
