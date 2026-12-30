import { useEffect } from "react";
import {
  closeVoiceOverlay,
  isTauriRuntime,
  syncVoiceOverlay,
  type OverlayParticipantPayload,
  type VoiceOverlayConfigPayload,
  type VoiceOverlaySnapshotPayload,
} from "../lib/tauriBridge";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useSocialStore } from "../stores/useSocialStore";
import { useVoiceStore } from "../stores/voiceStore";

/**
 * Đồng bộ trạng thái phòng thoại / cuộc gọi DM 1-1 và chế độ xem thử
 * xuống cửa sổ Voice Overlay của Tauri, chỉ gửi IPC khi payload thay đổi.
 */
export function useVoiceOverlaySync(enabled: boolean): void {
  useEffect(() => {
    if (!isTauriRuntime()) return;

    if (!enabled) {
      useGamingModeStore.getState().stopVoiceOverlayPreview();
      void closeVoiceOverlay();
      return;
    }

    let disposed = false;
    let scheduled = false;
    let lastSignature: string | null = null;

    const closeIfOpen = () => {
      if (lastSignature !== null) {
        lastSignature = null;
        void closeVoiceOverlay();
      }
    };

    const syncNow = () => {
      scheduled = false;
      if (disposed) return;

      const authUser = useAuthStore.getState().user;
      const gaming = useGamingModeStore.getState();
      const voice = useVoiceStore.getState();
      const dmCall = useDmCallStore.getState();

      const vo = gaming.voiceOverlay;
      const config: VoiceOverlayConfigPayload = {
        enabled: vo.enabled,
        only_when_gaming: vo.onlyWhenGaming,
        only_speaking: vo.onlySpeaking,
        corner: vo.corner,
        compact: vo.compact,
        max_visible: vo.maxVisible,
      };

      const inCall =
        (voice.connectionState !== "disconnected" &&
          voice.activeCallMode !== "none") ||
        dmCall.status === "active";
      const gamingActive = gaming.isActive || Boolean(gaming.detectedGameName);
      const isPreview = !inCall && gaming.voiceOverlayPreviewActive;

      const shouldShow =
        isPreview ||
        (config.enabled && inCall && (!config.only_when_gaming || gamingActive));

      if (!shouldShow) {
        closeIfOpen();
        return;
      }

      let channelName: string | null = null;
      let participants: OverlayParticipantPayload[] = [];

      if (inCall) {
        const isDm =
          voice.activeCallMode === "dm" || dmCall.status === "active";

        if (isDm) {
          const peer = dmCall.peerUser;
          const isGroup = dmCall.isGroupCall || peer === null;
          const dmChannel =
            isGroup && dmCall.dmChannelId
              ? useSocialStore
                  .getState()
                  .dmChannels.find((c) => c.id === dmCall.dmChannelId)
              : undefined;
          channelName =
            peer?.display_name?.trim() ||
            peer?.username?.trim() ||
            voice.activeChannelName?.trim() ||
            "Cuộc gọi 1-1";

          participants = voice.participants.map((p) => {
            const isSelf = p.isLocal || (authUser ? p.identity === authUser.id : false);
            const isMuted = isSelf
              ? voice.isMuted || voice.serverMuted || p.isMuted
              : p.isMuted;
            const groupMember =
              !isSelf && dmChannel
                ? dmChannel.members.find((m) => m.id === p.identity)
                : undefined;
            return {
              id: p.identity,
              display_name:
                p.name ||
                (isSelf
                  ? authUser?.display_name || authUser?.username || "Bạn"
                  : peer?.display_name || peer?.username || "Đối phương"),
              avatar_url: isSelf
                ? (authUser?.avatar_url ?? null)
                : (groupMember?.avatar_url ?? peer?.avatar_url ?? null),
              is_speaking: !isMuted && p.isSpeaking,
              is_muted: isMuted,
              is_deafened: isSelf
                ? voice.isDeafened || voice.serverDeafened
                : false,
              is_self: isSelf,
            };
          });

          if (participants.length === 0 && authUser) {
            const isSelfMuted = voice.isMuted || voice.serverMuted;
            participants.push({
              id: authUser.id,
              display_name:
                authUser.display_name?.trim() || authUser.username || "Bạn",
              avatar_url: authUser.avatar_url ?? null,
              is_speaking: !isSelfMuted && voice.localIsSpeaking,
              is_muted: isSelfMuted,
              is_deafened: voice.isDeafened || voice.serverDeafened,
              is_self: true,
            });
            if (peer) {
              participants.push({
                id: peer.id,
                display_name:
                  peer.display_name?.trim() || peer.username || "Đối phương",
                avatar_url: peer.avatar_url ?? null,
                is_speaking: false,
                is_muted: false,
                is_deafened: false,
                is_self: false,
              });
            }
          }
        } else {
          channelName = voice.activeChannelName?.trim() || "Phòng thoại";
          const chat = useChatStore.getState();
          const presences = voice.activeChannelId
            ? (chat.voicePresenceByChannel[voice.activeChannelId] ?? [])
            : [];
          const members = voice.activeServerId
            ? (chat.membersByServer[voice.activeServerId] ?? [])
            : [];

          participants = voice.participants.map((p) => {
            const isSelf = p.isLocal || (authUser ? p.identity === authUser.id : false);
            const presence = presences.find((vp) => vp.user_id === p.identity);
            const member = members.find((m) => m.user_id === p.identity);
            const isMuted = isSelf
              ? voice.isMuted || voice.serverMuted || p.isMuted
              : p.isMuted || Boolean(presence?.muted);
            return {
              id: p.identity,
              display_name:
                p.name ||
                presence?.display_name ||
                presence?.username ||
                member?.display_name ||
                member?.username ||
                (isSelf
                  ? authUser?.display_name || authUser?.username
                  : undefined) ||
                p.identity,
              avatar_url: isSelf
                ? (authUser?.avatar_url ?? presence?.avatar_url ?? null)
                : (presence?.avatar_url ?? member?.avatar_url ?? null),
              is_speaking: !isMuted && p.isSpeaking,
              is_muted: isMuted,
              is_deafened: isSelf
                ? voice.isDeafened || voice.serverDeafened
                : Boolean(presence?.deafened),
              is_self: isSelf,
            };
          });
        }
      } else {
        channelName = "Phòng thoại xem thử";
        participants = [
          {
            id: authUser?.id ?? "preview-self",
            display_name:
              authUser?.display_name?.trim() || authUser?.username || "Bạn",
            avatar_url: authUser?.avatar_url ?? null,
            is_speaking: true,
            is_muted: false,
            is_deafened: false,
            is_self: true,
          },
          {
            id: "preview-peer-1",
            display_name: "Minh Anh",
            avatar_url: null,
            is_speaking: true,
            is_muted: false,
            is_deafened: false,
            is_self: false,
          },
          {
            id: "preview-peer-2",
            display_name: "Hoàng Nam",
            avatar_url: null,
            is_speaking: false,
            is_muted: true,
            is_deafened: false,
            is_self: false,
          },
        ];
      }

      const snapshot: VoiceOverlaySnapshotPayload = {
        in_call: inCall,
        is_preview: isPreview,
        gaming_active: gamingActive,
        channel_name: channelName,
        participants,
      };

      const signature = JSON.stringify({ config, snapshot });
      if (signature === lastSignature) return;

      lastSignature = signature;
      void syncVoiceOverlay(config, snapshot);
    };

    const scheduleSync = () => {
      if (disposed || scheduled) return;
      scheduled = true;
      queueMicrotask(syncNow);
    };

    const unsubVoice = useVoiceStore.subscribe(scheduleSync);
    const unsubDmCall = useDmCallStore.subscribe(scheduleSync);
    const unsubGaming = useGamingModeStore.subscribe(scheduleSync);
    const unsubAuth = useAuthStore.subscribe(scheduleSync);
    const unsubChat = useChatStore.subscribe((state, prevState) => {
      const voice = useVoiceStore.getState();
      if (
        voice.connectionState === "disconnected" ||
        voice.activeCallMode !== "server"
      ) {
        return;
      }
      if (
        state.voicePresenceByChannel !== prevState.voicePresenceByChannel ||
        state.membersByServer !== prevState.membersByServer
      ) {
        scheduleSync();
      }
    });

    syncNow();

    return () => {
      disposed = true;
      unsubVoice();
      unsubDmCall();
      unsubGaming();
      unsubAuth();
      unsubChat();
      closeIfOpen();
    };
  }, [enabled]);
}
