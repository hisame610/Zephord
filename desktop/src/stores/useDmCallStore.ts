import { create } from "zustand";
import { api } from "../lib/api";
import {
  playCallConnectedCue,
  playCallEndedCue,
  startIncomingRingtone,
  startOutgoingRingback,
  stopAllCallTones,
} from "../lib/callSound";
import { formatVietnameseError } from "../lib/errorMessages";
import { sendNativeNotification } from "../lib/nativeNotify";
import type {
  DmPeerLike,
  PublicUserProfile,
  ServerWsEvent,
} from "../types/api";
import { useChatStore } from "./chatStore";
import { toFullPublicProfile, useSocialStore } from "./useSocialStore";
import { useVoiceStore } from "./voiceStore";

export type DmCallStatus =
  | "idle"
  | "outgoing_ringing"
  | "incoming_ringing"
  | "active";

export interface DmCallToast {
  id: string;
  message: string;
  dmChannelId?: string | null;
}

export interface DmSoundToast {
  id: string;
  emoji: string;
  name: string;
  triggeredByName: string;
}

interface DmCallState {
  status: DmCallStatus;
  dmChannelId: string | null;
  callId: string | null;
  peerUser: PublicUserProfile | null;
  startedAt: string | null;
  acceptedAt: string | null;
  stageCollapsed: boolean;
  stageTheater: boolean;
  pendingScreenShare: boolean;
  callToast: DmCallToast | null;
  dmSoundToast: DmSoundToast | null;

  startCall: (
    token: string,
    targetUserId: string,
    options?: { withScreenShare?: boolean },
  ) => Promise<void>;
  acceptIncomingCall: (token: string) => Promise<void>;
  declineIncomingCall: (token: string) => Promise<void>;
  endCall: (token: string | null, opts?: { silent?: boolean }) => Promise<void>;
  toggleStageCollapsed: () => void;
  setStageTheater: (theater: boolean) => void;
  consumePendingScreenShare: () => void;
  showToast: (message: string, dmChannelId?: string | null) => void;
  clearCallToast: () => void;
  showDmSoundToast: (payload: {
    emoji: string;
    name: string;
    triggeredByName: string;
  }) => void;
  clearDmSoundToast: () => void;
  handleWsEvent: (
    event: ServerWsEvent,
    currentUserId: string | null,
    token: string | null,
  ) => void;
  reset: () => void;
}

let toastTimer: number | null = null;
let dmSoundToastTimer: number | null = null;

function clearToastTimer(): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function clearDmSoundToastTimer(): void {
  if (dmSoundToastTimer !== null) {
    window.clearTimeout(dmSoundToastTimer);
    dmSoundToastTimer = null;
  }
}

function formatPeerDisplayName(
  peer: DmPeerLike | null | undefined,
): string {
  return (peer?.display_name || "").trim() || peer?.username || "Đối phương";
}

export const useDmCallStore = create<DmCallState>((set, get) => ({
  status: "idle",
  dmChannelId: null,
  callId: null,
  peerUser: null,
  startedAt: null,
  acceptedAt: null,
  stageCollapsed: false,
  stageTheater: false,
  pendingScreenShare: false,
  callToast: null,
  dmSoundToast: null,

  showToast: (message, dmChannelId = null) => {
    clearToastTimer();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set({
      callToast: { id, message, dmChannelId },
    });
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      set((state) => (state.callToast?.id === id ? { callToast: null } : state));
    }, 4500);
  },

  clearCallToast: () => {
    clearToastTimer();
    set({ callToast: null });
  },

  showDmSoundToast: ({ emoji, name, triggeredByName }) => {
    clearDmSoundToastTimer();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set({
      dmSoundToast: { id, emoji, name, triggeredByName },
    });
    dmSoundToastTimer = window.setTimeout(() => {
      dmSoundToastTimer = null;
      set((state) =>
        state.dmSoundToast?.id === id ? { dmSoundToast: null } : state,
      );
    }, 2800);
  },

  clearDmSoundToast: () => {
    clearDmSoundToastTimer();
    set({ dmSoundToast: null });
  },

  toggleStageCollapsed: () =>
    set((state) => ({
      stageCollapsed: !state.stageCollapsed,
      stageTheater: false,
    })),

  setStageTheater: (theater) =>
    set(theater ? { stageTheater: true, stageCollapsed: false } : { stageTheater: false }),

  consumePendingScreenShare: () => set({ pendingScreenShare: false }),

  startCall: async (token, targetUserId, options) => {
    const current = get();
    if (
      current.status !== "idle" &&
      current.peerUser?.id === targetUserId &&
      current.dmChannelId
    ) {
      await useSocialStore.getState().selectDmChannel(token, current.dmChannelId);
      if (options?.withScreenShare) {
        set({ pendingScreenShare: true, stageCollapsed: false });
      }
      return;
    }

    // Mutex: cleanly end previous DM call or Server Voice Channel before starting a new 1-1 call
    if (current.status !== "idle") {
      await get().endCall(token, { silent: true });
    } else if (useVoiceStore.getState().connectionState !== "disconnected") {
      await useVoiceStore.getState().disconnect();
    }

    const channel = await useSocialStore
      .getState()
      .openDmWithUser(token, targetUserId);

    const peerSummary = toFullPublicProfile(channel.peer);

    try {
      const call = await api.startDmCall(token, channel.id);
      const isImmediatelyActive = call.status === "active";

      set({
        status: isImmediatelyActive ? "active" : "outgoing_ringing",
        dmChannelId: channel.id,
        callId: call.call_id,
        peerUser: peerSummary,
        startedAt: call.started_at,
        acceptedAt: call.accepted_at,
        stageCollapsed: false,
        stageTheater: false,
        pendingScreenShare: Boolean(options?.withScreenShare),
      });

      useSocialStore.setState((social) => ({
        dmChannels: social.dmChannels.map((dc) =>
          dc.id === channel.id ? { ...dc, active_call: call } : dc,
        ),
      }));

      if (isImmediatelyActive) {
        stopAllCallTones();
        playCallConnectedCue();
        await useVoiceStore
          .getState()
          .joinDmCallRoom(
            token,
            channel.id,
            formatPeerDisplayName(peerSummary),
          );
      } else {
        startOutgoingRingback();
      }
    } catch (err) {
      stopAllCallTones();
      get().showToast(
        formatVietnameseError(err, "Không thể bắt đầu cuộc gọi 1-1."),
        channel.id,
      );
      throw err;
    }
  },

  acceptIncomingCall: async (token) => {
    const state = get();
    if (state.status !== "incoming_ringing" || !state.dmChannelId) {
      return;
    }

    const targetDmId = state.dmChannelId;
    const peerSummary = state.peerUser;
    const peerName = formatPeerDisplayName(peerSummary);

    stopAllCallTones();

    // Cleanly leave any active Server Voice or previous LiveKit room first
    if (useVoiceStore.getState().connectionState !== "disconnected") {
      await useVoiceStore.getState().disconnect();
    }

    try {
      const call = await api.acceptDmCall(token, targetDmId);
      const acceptedAt = call.accepted_at ?? new Date().toISOString();

      set({
        status: "active",
        dmChannelId: targetDmId,
        callId: call.call_id,
        peerUser: peerSummary,
        startedAt: call.started_at,
        acceptedAt,
        stageCollapsed: false,
        stageTheater: false,
        pendingScreenShare: false,
      });

      playCallConnectedCue();
      useChatStore.setState({ activeServerId: null });
      useSocialStore.getState().ensureDmChannel(targetDmId, peerSummary, {
        token,
        activeCall: call,
      });
      void useSocialStore
        .getState()
        .selectDmChannel(token, targetDmId, peerSummary);
      await useVoiceStore
        .getState()
        .joinDmCallRoom(token, targetDmId, peerName);
    } catch (err) {
      stopAllCallTones();
      set({
        status: "idle",
        dmChannelId: null,
        callId: null,
        peerUser: null,
        startedAt: null,
        acceptedAt: null,
        stageCollapsed: false,
        stageTheater: false,
        pendingScreenShare: false,
      });
      get().showToast(
        formatVietnameseError(err, "Không thể nhận cuộc gọi 1-1."),
        targetDmId,
      );
    }
  },

  declineIncomingCall: async (token) => {
    const targetDmId = get().dmChannelId;
    stopAllCallTones();
    set({
      status: "idle",
      dmChannelId: null,
      callId: null,
      peerUser: null,
      startedAt: null,
      acceptedAt: null,
      stageCollapsed: false,
      stageTheater: false,
      pendingScreenShare: false,
    });
    if (targetDmId) {
      await api.declineDmCall(token, targetDmId).catch(() => { });
    }
  },

  endCall: async (token, opts) => {
    const prevStatus = get().status;
    const targetDmId = get().dmChannelId;
    stopAllCallTones();

    set({
      status: "idle",
      dmChannelId: null,
      callId: null,
      peerUser: null,
      startedAt: null,
      acceptedAt: null,
      stageCollapsed: false,
      stageTheater: false,
      pendingScreenShare: false,
      dmSoundToast: null,
    });

    if (!opts?.silent && prevStatus !== "idle") {
      playCallEndedCue();
    }

    if (useVoiceStore.getState().activeCallMode === "dm") {
      await useVoiceStore.getState().disconnect();
    }

    if (targetDmId && token) {
      if (prevStatus === "incoming_ringing") {
        await api.declineDmCall(token, targetDmId).catch(() => { });
      } else {
        await api.endDmCall(token, targetDmId).catch(() => { });
      }
    }
  },

  handleWsEvent: (event, currentUserId, token) => {
    switch (event.type) {
      case "dm_call_incoming": {
        if (currentUserId && event.caller.id === currentUserId) {
          return;
        }
        const current = get();
        if (
          current.status === "outgoing_ringing" &&
          current.dmChannelId === event.dm_channel_id
        ) {
          return;
        }
        if (
          current.status === "active" &&
          current.dmChannelId !== event.dm_channel_id
        ) {
          get().showToast(
            `${formatPeerDisplayName(event.caller)} đang gọi cho bạn...`,
            event.dm_channel_id,
          );
          return;
        }
        const normalizedCaller = toFullPublicProfile(event.caller);
        set({
          status: "incoming_ringing",
          dmChannelId: event.dm_channel_id,
          callId: event.call_id,
          peerUser: normalizedCaller,
          startedAt: event.started_at,
          acceptedAt: null,
          stageCollapsed: false,
          stageTheater: false,
          pendingScreenShare: false,
        });
        startIncomingRingtone();
        void sendNativeNotification({
          title: "Cuộc gọi đến trên Zephord",
          body: `${formatPeerDisplayName(event.caller)} đang gọi thoại cho bạn...`,
        });
        break;
      }

      case "dm_call_accepted": {
        const current = get();
        const matchesCurrent =
          current.dmChannelId === event.dm_channel_id ||
          current.callId === event.call_id;
        if (!matchesCurrent) return;

        const wasAlreadyActive = current.status === "active";
        stopAllCallTones();

        set({
          status: "active",
          dmChannelId: event.dm_channel_id,
          callId: event.call_id,
          acceptedAt: event.accepted_at,
          stageCollapsed: false,
        });

        if (!wasAlreadyActive) {
          playCallConnectedCue();
        }

        const voiceState = useVoiceStore.getState();
        if (
          token &&
          (voiceState.activeCallMode !== "dm" ||
            voiceState.activeDmChannelId !== event.dm_channel_id ||
            voiceState.connectionState === "disconnected")
        ) {
          const peerName = formatPeerDisplayName(current.peerUser);
          void useVoiceStore
            .getState()
            .joinDmCallRoom(token, event.dm_channel_id, peerName);
        }
        break;
      }

      case "dm_call_declined": {
        const current = get();
        const matchesCurrent =
          current.dmChannelId === event.dm_channel_id ||
          current.callId === event.call_id;
        if (!matchesCurrent) return;

        const peerName = formatPeerDisplayName(current.peerUser);
        stopAllCallTones();
        if (current.status !== "idle") {
          playCallEndedCue();
        }
        if (!currentUserId || event.declined_by !== currentUserId) {
          get().showToast(
            `${peerName} đã từ chối cuộc gọi.`,
            event.dm_channel_id,
          );
        }

        set({
          status: "idle",
          dmChannelId: null,
          callId: null,
          peerUser: null,
          startedAt: null,
          acceptedAt: null,
          stageCollapsed: false,
          stageTheater: false,
          pendingScreenShare: false,
        });

        if (
          useVoiceStore.getState().activeCallMode === "dm" &&
          useVoiceStore.getState().activeDmChannelId === event.dm_channel_id
        ) {
          void useVoiceStore.getState().disconnect();
        }
        break;
      }

      case "dm_call_missed": {
        const current = get();
        const matchesCurrent =
          current.dmChannelId === event.dm_channel_id ||
          current.callId === event.call_id;
        if (!matchesCurrent) return;

        const peerName = formatPeerDisplayName(current.peerUser);
        stopAllCallTones();
        if (current.status !== "idle") {
          playCallEndedCue();
        }

        if (currentUserId && event.caller_id === currentUserId) {
          get().showToast(`${peerName} không nhấc máy.`, event.dm_channel_id);
        } else {
          get().showToast(
            `Bạn vừa bỏ lỡ cuộc gọi từ ${peerName}.`,
            event.dm_channel_id,
          );
        }

        set({
          status: "idle",
          dmChannelId: null,
          callId: null,
          peerUser: null,
          startedAt: null,
          acceptedAt: null,
          stageCollapsed: false,
          stageTheater: false,
          pendingScreenShare: false,
        });

        if (
          useVoiceStore.getState().activeCallMode === "dm" &&
          useVoiceStore.getState().activeDmChannelId === event.dm_channel_id
        ) {
          void useVoiceStore.getState().disconnect();
        }
        break;
      }

      case "dm_call_ended": {
        const current = get();
        const matchesCurrent =
          current.dmChannelId === event.dm_channel_id ||
          current.callId === event.call_id;
        if (!matchesCurrent) return;

        const peerName = formatPeerDisplayName(current.peerUser);
        stopAllCallTones();
        if (current.status !== "idle") {
          if (!currentUserId || event.ended_by !== currentUserId) {
            playCallEndedCue();
            get().showToast(
              `Cuộc gọi với ${peerName} đã kết thúc.`,
              event.dm_channel_id,
            );
          }
        }

        set({
          status: "idle",
          dmChannelId: null,
          callId: null,
          peerUser: null,
          startedAt: null,
          acceptedAt: null,
          stageCollapsed: false,
          stageTheater: false,
          pendingScreenShare: false,
          dmSoundToast: null,
        });

        if (
          useVoiceStore.getState().activeCallMode === "dm" &&
          useVoiceStore.getState().activeDmChannelId === event.dm_channel_id
        ) {
          void useVoiceStore.getState().disconnect();
        }
        break;
      }
    }
  },

  reset: () => {
    stopAllCallTones();
    clearToastTimer();
    clearDmSoundToastTimer();
    set({
      status: "idle",
      dmChannelId: null,
      callId: null,
      peerUser: null,
      startedAt: null,
      acceptedAt: null,
      stageCollapsed: false,
      stageTheater: false,
      pendingScreenShare: false,
      callToast: null,
      dmSoundToast: null,
    });
  },
}));
