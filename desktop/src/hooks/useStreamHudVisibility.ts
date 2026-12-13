import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

interface UseStreamHudVisibilityOptions {
  isFullscreen: boolean;
  enabled?: boolean;
  autoHideMs?: number;
  touchAutoHideMs?: number;
}

export function useStreamHudVisibility({
  isFullscreen,
  enabled = true,
  autoHideMs = 2500,
  touchAutoHideMs = 3000,
}: UseStreamHudVisibilityOptions) {
  const [controlsVisible, setControlsVisible] = useState(false);

  const visibleRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const isHoveringContainerRef = useRef(false);
  const isHoveringControlsRef = useRef(false);
  const isDraggingControlRef = useRef(false);
  const isFocusedInsideControlsRef = useRef(false);
  const lastTouchTsRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const clearHideTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const setVisible = useCallback((next: boolean) => {
    if (visibleRef.current === next) return;
    visibleRef.current = next;
    setControlsVisible(next);
  }, []);

  const isPinned = useCallback(() => {
    return (
      isHoveringControlsRef.current ||
      isDraggingControlRef.current ||
      isFocusedInsideControlsRef.current
    );
  }, []);

  const scheduleAutoHide = useCallback(
    (delayMs: number) => {
      clearHideTimer();
      if (!enabledRef.current || isPinned()) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!enabledRef.current || isPinned()) return;
        setVisible(false);
      }, delayMs);
    },
    [clearHideTimer, isPinned, setVisible],
  );

  const showNow = useCallback(
    (delayMs = autoHideMs) => {
      if (!enabledRef.current) return;
      setVisible(true);
      scheduleAutoHide(delayMs);
    },
    [autoHideMs, scheduleAutoHide, setVisible],
  );

  useEffect(() => {
    if (!enabled) {
      clearHideTimer();
      isHoveringContainerRef.current = false;
      isHoveringControlsRef.current = false;
      isDraggingControlRef.current = false;
      isFocusedInsideControlsRef.current = false;
      setVisible(false);
    }
  }, [clearHideTimer, enabled, setVisible]);

  useEffect(() => {
    if (!enabledRef.current) return;
    if (isFullscreen) {
      setVisible(true);
      scheduleAutoHide(autoHideMs);
    } else if (!isHoveringContainerRef.current && !isPinned()) {
      clearHideTimer();
      setVisible(false);
    }
  }, [autoHideMs, clearHideTimer, isFullscreen, isPinned, scheduleAutoHide, setVisible]);

  useEffect(() => {
    return () => {
      clearHideTimer();
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    };
  }, [clearHideTimer]);

  const handleContainerMouseEnter = useCallback(() => {
    isHoveringContainerRef.current = true;
    if (!enabledRef.current) return;
    setVisible(true);
    scheduleAutoHide(autoHideMs);
  }, [autoHideMs, scheduleAutoHide, setVisible]);

  const handleContainerMouseMove = useCallback(() => {
    isHoveringContainerRef.current = true;
    if (!enabledRef.current) return;
    if (!visibleRef.current) {
      setVisible(true);
    }
    scheduleAutoHide(autoHideMs);
  }, [autoHideMs, scheduleAutoHide, setVisible]);

  const handleContainerMouseLeave = useCallback(() => {
    isHoveringContainerRef.current = false;
    isHoveringControlsRef.current = false;
    clearHideTimer();
    if (!isDraggingControlRef.current && !isFocusedInsideControlsRef.current) {
      setVisible(false);
    }
  }, [clearHideTimer, setVisible]);

  const handleControlsMouseEnter = useCallback(() => {
    isHoveringControlsRef.current = true;
    clearHideTimer();
    if (enabledRef.current) {
      setVisible(true);
    }
  }, [clearHideTimer, setVisible]);

  const handleControlsMouseLeave = useCallback(() => {
    isHoveringControlsRef.current = false;
    if (!enabledRef.current) return;
    if (isDraggingControlRef.current || isFocusedInsideControlsRef.current) {
      return;
    }
    if (isHoveringContainerRef.current || isFullscreen) {
      scheduleAutoHide(autoHideMs);
    } else {
      clearHideTimer();
      setVisible(false);
    }
  }, [autoHideMs, clearHideTimer, isFullscreen, scheduleAutoHide, setVisible]);

  const handleControlsPointerDown = useCallback(() => {
    isDraggingControlRef.current = true;
    clearHideTimer();
    if (enabledRef.current) {
      setVisible(true);
    }
    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }

    const onGlobalPointerRelease = () => {
      isDraggingControlRef.current = false;
      window.removeEventListener("pointerup", onGlobalPointerRelease, true);
      window.removeEventListener("pointercancel", onGlobalPointerRelease, true);
      dragCleanupRef.current = null;

      if (!enabledRef.current) return;
      if (isHoveringControlsRef.current || isFocusedInsideControlsRef.current) {
        return;
      }
      if (isHoveringContainerRef.current || isFullscreen) {
        scheduleAutoHide(autoHideMs);
      } else {
        setVisible(false);
      }
    };

    window.addEventListener("pointerup", onGlobalPointerRelease, true);
    window.addEventListener("pointercancel", onGlobalPointerRelease, true);
    dragCleanupRef.current = () => {
      window.removeEventListener("pointerup", onGlobalPointerRelease, true);
      window.removeEventListener("pointercancel", onGlobalPointerRelease, true);
    };
  }, [autoHideMs, clearHideTimer, isFullscreen, scheduleAutoHide, setVisible]);

  const handleControlsFocusCapture = useCallback(() => {
    isFocusedInsideControlsRef.current = true;
    clearHideTimer();
    if (enabledRef.current) {
      setVisible(true);
    }
  }, [clearHideTimer, setVisible]);

  const handleControlsBlurCapture = useCallback(
    (e: ReactFocusEvent<HTMLElement>) => {
      const nextTarget = e.relatedTarget as Node | null;
      if (nextTarget && e.currentTarget.contains(nextTarget)) {
        return;
      }
      isFocusedInsideControlsRef.current = false;
      if (!enabledRef.current) return;
      if (isHoveringControlsRef.current || isDraggingControlRef.current) {
        return;
      }
      if (isHoveringContainerRef.current || isFullscreen) {
        scheduleAutoHide(autoHideMs);
      } else {
        clearHideTimer();
        setVisible(false);
      }
    },
    [autoHideMs, clearHideTimer, isFullscreen, scheduleAutoHide, setVisible],
  );

  const handleTouchToggle = useCallback(() => {
    if (!enabledRef.current) return;
    lastTouchTsRef.current = Date.now();
    if (visibleRef.current) {
      clearHideTimer();
      setVisible(false);
    } else {
      setVisible(true);
      scheduleAutoHide(touchAutoHideMs);
    }
  }, [clearHideTimer, scheduleAutoHide, setVisible, touchAutoHideMs]);

  const handleContainerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === "touch") {
        handleTouchToggle();
      }
    },
    [handleTouchToggle],
  );

  const isRecentTouch = useCallback(() => {
    return Date.now() - lastTouchTsRef.current < 500;
  }, []);

  const containerHandlers = useMemo(
    () => ({
      onMouseEnter: handleContainerMouseEnter,
      onMouseMove: handleContainerMouseMove,
      onMouseLeave: handleContainerMouseLeave,
      onPointerDown: handleContainerPointerDown,
    }),
    [
      handleContainerMouseEnter,
      handleContainerMouseLeave,
      handleContainerMouseMove,
      handleContainerPointerDown,
    ],
  );

  const controlsHandlers = useMemo(
    () => ({
      onMouseEnter: handleControlsMouseEnter,
      onMouseLeave: handleControlsMouseLeave,
      onPointerDown: handleControlsPointerDown,
      onFocusCapture: handleControlsFocusCapture,
      onBlurCapture: handleControlsBlurCapture,
    }),
    [
      handleControlsBlurCapture,
      handleControlsFocusCapture,
      handleControlsMouseEnter,
      handleControlsMouseLeave,
      handleControlsPointerDown,
    ],
  );

  const hideCursor = enabled && isFullscreen && !controlsVisible;

  return {
    controlsVisible,
    hideCursor,
    showNow,
    handleTouchToggle,
    isRecentTouch,
    containerHandlers,
    controlsHandlers,
  };
}
