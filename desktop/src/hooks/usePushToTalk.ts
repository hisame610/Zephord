import { useEffect } from "react";
import { useVoiceStore } from "../stores/voiceStore";

function isTypingElement(target: EventTarget | null): boolean {
  const el =
    target instanceof HTMLElement
      ? target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return el.isContentEditable;
}

export function formatKeyCode(code: string): string {
  if (code === "Space") return "Space";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return code;
}

export function usePushToTalk(): void {
  const connectionState = useVoiceStore((s) => s.connectionState);
  const micMode = useVoiceStore((s) => s.micMode);
  const pttKey = useVoiceStore((s) => s.pttKey);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const setPttActive = useVoiceStore((s) => s.setPttActive);

  useEffect(() => {
    if (
      connectionState !== "connected" ||
      micMode !== "push_to_talk" ||
      isDeafened
    ) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== pttKey) return;
      if (isTypingElement(event.target)) return;
      if (event.code === "Space") {
        event.preventDefault();
      }
      if (!event.repeat) {
        void setPttActive(true);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== pttKey) return;
      void setPttActive(false);
    };

    const onBlur = () => {
      void setPttActive(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      void setPttActive(false);
    };
  }, [connectionState, micMode, pttKey, isDeafened, setPttActive]);
}
