import { useEffect, useMemo } from "react";
import {
  isTauriRuntime,
  listenTauri,
  TAURI_EVENTS,
  updateTrayState,
} from "../lib/tauriBridge";
import { useAuthStore } from "../stores/authStore";
import { revokeQueuedTempBlobUrls } from "../stores/gamingModeStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useSocialStore } from "../stores/useSocialStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { UserStatus } from "../types/api";

const TRAY_SYNC_DEBOUNCE_MS = 150;
type TrayStatus = "online" | "idle" | "dnd" | "invisible";

function toTrayStatus(status: UserStatus): TrayStatus {
  return status === "offline" ? "invisible" : status;
}

function fromTrayStatus(value: unknown): UserStatus | null {
  if (value === "online" || value === "idle" || value === "dnd") {
    return value;
  }
  if (value === "invisible" || value === "offline") {
    return "offline";
  }
  return null;
}

/**
 * Đồng bộ 2 chiều giữa Frontend và Khay hệ thống Windows (Tauri).
 * Chỉ kích hoạt khi chạy trên Desktop Tauri và người dùng đã đăng nhập;
 * bỏ qua an toàn trên trình duyệt Web.
 */
export function useTraySync(enabled: boolean): void {
  const userStatus = useAuthStore((s) => s.user?.status ?? "online");

  const mentionsByChannel = useNotificationStore((s) => s.mentionsByChannel);
  const dmChannels = useSocialStore((s) => s.dmChannels);
  const incomingRequestsCount = useSocialStore(
    (s) => s.incomingRequests.length,
  );

  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceActiveCallMode = useVoiceStore((s) => s.activeCallMode);
  const voiceActiveChannelName = useVoiceStore((s) => s.activeChannelName);
  const voiceIsMuted = useVoiceStore((s) => s.isMuted);
  const voiceIsDeafened = useVoiceStore((s) => s.isDeafened);

  const dmCallStatus = useDmCallStore((s) => s.status);
  const dmCallPeerUser = useDmCallStore((s) => s.peerUser);

  const unreadCount = useMemo(() => {
    let channelMentions = 0;
    for (const count of Object.values(mentionsByChannel)) {
      if (typeof count === "number" && count > 0) {
        channelMentions += count;
      }
    }
    let dmUnread = 0;
    for (const ch of dmChannels) {
      if (ch.unread_count > 0) {
        dmUnread += ch.unread_count;
      }
    }
    return channelMentions + dmUnread + incomingRequestsCount;
  }, [mentionsByChannel, dmChannels, incomingRequestsCount]);

  const isInVoice =
    (voiceConnectionState !== "disconnected" &&
      voiceActiveCallMode !== "none") ||
    dmCallStatus === "active";

  const voiceLabel = useMemo(() => {
    if (!isInVoice) return null;
    if (voiceActiveCallMode === "dm" || dmCallStatus === "active") {
      const peerName =
        dmCallPeerUser?.display_name?.trim() ||
        dmCallPeerUser?.username?.trim() ||
        voiceActiveChannelName?.trim();
      return peerName || "Cuộc gọi 1-1";
    }
    return voiceActiveChannelName?.trim() || "Kênh thoại";
  }, [
    isInVoice,
    voiceActiveCallMode,
    dmCallStatus,
    dmCallPeerUser,
    voiceActiveChannelName,
  ]);

  // 1. Đồng bộ trạng thái Frontend -> Rust (debounce 150ms)
  useEffect(() => {
    if (!isTauriRuntime()) return;

    if (!enabled) {
      void updateTrayState({
        unread_count: 0,
        is_in_voice: false,
        is_muted: false,
        is_deafened: false,
        user_status: "invisible",
        voice_label: null,
      });
      return;
    }

    const timer = window.setTimeout(() => {
      void updateTrayState({
        unread_count: unreadCount,
        is_in_voice: isInVoice,
        is_muted: voiceIsMuted,
        is_deafened: voiceIsDeafened,
        user_status: toTrayStatus(userStatus),
        voice_label: voiceLabel,
      });
    }, TRAY_SYNC_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    enabled,
    unreadCount,
    isInVoice,
    voiceIsMuted,
    voiceIsDeafened,
    userStatus,
    voiceLabel,
  ]);

  // 2. Lắng nghe lệnh điều khiển từ Menu Khay hệ thống Rust -> Frontend
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;

    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const register = async () => {
      const u1 = await listenTauri(TAURI_EVENTS.TRAY_TOGGLE_MUTE, () => {
        if (disposed) return;
        const voice = useVoiceStore.getState();
        const dmStatus = useDmCallStore.getState().status;
        const inVoice =
          (voice.connectionState !== "disconnected" &&
            voice.activeCallMode !== "none") ||
          dmStatus === "active";
        if (inVoice) {
          void voice.toggleMute();
        }
      });
      if (disposed) {
        u1();
        return;
      }
      unlisteners.push(u1);

      const u2 = await listenTauri(TAURI_EVENTS.TRAY_TOGGLE_DEAFEN, () => {
        if (disposed) return;
        const voice = useVoiceStore.getState();
        const dmStatus = useDmCallStore.getState().status;
        const inVoice =
          (voice.connectionState !== "disconnected" &&
            voice.activeCallMode !== "none") ||
          dmStatus === "active";
        if (inVoice) {
          void voice.toggleDeafen();
        }
      });
      if (disposed) {
        u2();
        return;
      }
      unlisteners.push(u2);

      const u3 = await listenTauri<string>(
        TAURI_EVENTS.TRAY_SET_STATUS,
        (rawStatus) => {
          const nextStatus = fromTrayStatus(rawStatus);
          if (disposed || !nextStatus) return;
          const auth = useAuthStore.getState();
          if (!auth.user || auth.user.status === nextStatus) return;
          void auth.updateProfile({ status: nextStatus }).catch((err) => {
            console.warn(
              "[useTraySync] Không thể cập nhật trạng thái từ khay hệ thống:",
              err,
            );
          });
        },
      );
      if (disposed) {
        u3();
        return;
      }
      unlisteners.push(u3);
    };

    void register();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [enabled]);

  // 3. Xả nhẹ cache blob tạm khi cửa sổ ẩn xuống khay (không ngắt WS / LiveKit)
  useEffect(() => {
    if (!enabled || !isTauriRuntime() || typeof document === "undefined") {
      return;
    }

    const handleVisibilityChange = () => {
      if (!document.hidden) return;
      const voice = useVoiceStore.getState();
      if (voice.isScreenSharing || voice.isNativeScreenSharing) return;
      revokeQueuedTempBlobUrls();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled]);
}
