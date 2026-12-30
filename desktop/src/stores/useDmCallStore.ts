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
  DmChannel,
  DmPeerLike,
  PublicUserProfile,
  ServerWsEvent,
} from "../types/api";
import { useChatStore } from "./chatStore";
import {
  getDmChannelTitle,
  toFullPublicProfile,
  useSocialStore,
} from "./useSocialStore";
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

export interface PendingIncomingCall {
  dmChannelId: string;
  callId: string;
  peerUser: PublicUserProfile;
  startedAt: string;
}

interface DmCallState {
  status: DmCallStatus;
  isGroupCall: boolean;
  dmChannelId: string | null;
  callId: string | null;
  peerUser: PublicUserProfile | null;
  incomingCall: PendingIncomingCall | null;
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
  joinGroupCall: (
    token: string,
    channel: DmChannel,
    currentUserId?: string | null,
    options?: { withScreenShare?: boolean },
  ) => Promise<void>;
  leaveGroupCall: (opts?: { silent?: boolean }) => Promise<void>;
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

const IDLE_CALL_FIELDS = {
  status: "idle" as DmCallStatus,
  isGroupCall: false,
  dmChannelId: null,
  callId: null,
  peerUser: null,
  startedAt: null,
  acceptedAt: null,
  stageCollapsed: false,
  stageTheater: false,
  pendingScreenShare: false,
};

export const useDmCallStore = create<DmCallState>((set, get) => ({
  ...IDLE_CALL_FIELDS,
  incomingCall: null,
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
      !current.isGroupCall &&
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

    if (!channel.peer) {
      throw new Error("Cuộc gọi 1-1 không khả dụng cho nhóm chat.");
    }
    const peerSummary = toFullPublicProfile(channel.peer);

    try {
      const call = await api.startDmCall(token, channel.id);
      const isImmediatelyActive = call.status === "active";

      set({
        status: isImmediatelyActive ? "active" : "outgoing_ringing",
        isGroupCall: false,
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

  joinGroupCall: async (token, channel, currentUserId, options) => {
    if (!channel.is_group) return;
    const current = get();
    const voice = useVoiceStore.getState();
    if (
      current.status === "active" &&
      current.isGroupCall &&
      current.dmChannelId === channel.id &&
      voice.activeCallMode === "dm" &&
      voice.activeDmChannelId === channel.id &&
      voice.connectionState !== "disconnected"
    ) {
      await useSocialStore.getState().selectDmChannel(token, channel.id);
      if (options?.withScreenShare) {
        set({ pendingScreenShare: true, stageCollapsed: false });
      }
      return;
    }

    if (current.status !== "idle") {
      if (current.isGroupCall) {
        await get().leaveGroupCall({ silent: true });
      } else {
        await get().endCall(token, { silent: true });
      }
    } else if (useVoiceStore.getState().connectionState !== "disconnected") {
      await useVoiceStore.getState().disconnect();
    }

    const groupTitle = getDmChannelTitle(channel, currentUserId);
    const nowIso = new Date().toISOString();

    stopAllCallTones();
    set({
      status: "active",
      isGroupCall: true,
      dmChannelId: channel.id,
      callId: null,
      peerUser: null,
      startedAt: nowIso,
      acceptedAt: nowIso,
      stageCollapsed: false,
      stageTheater: false,
      pendingScreenShare: Boolean(options?.withScreenShare),
    });

    playCallConnectedCue();
    await useVoiceStore
      .getState()
      .joinDmCallRoom(token, channel.id, groupTitle);

    const afterVoice = useVoiceStore.getState();
    if (
      afterVoice.connectionState === "disconnected" &&
      get().isGroupCall &&
      get().dmChannelId === channel.id
    ) {
      set(IDLE_CALL_FIELDS);
      get().showToast(
        afterVoice.error || "Không thể kết nối phòng thoại nhóm.",
        channel.id,
      );
    }
  },

  leaveGroupCall: async (opts) => {
    await get().endCall(null, opts);
  },

  acceptIncomingCall: async (token) => {
    const state = get();
    const pending = state.incomingCall;
    const isNormalIncoming =
      state.status === "incoming_ringing" && Boolean(state.dmChannelId);
    if (!pending && !isNormalIncoming) {
      return;
    }

    const targetDmId = pending ? pending.dmChannelId : state.dmChannelId!;
    const peerSummary = pending ? pending.peerUser : state.peerUser;
    const peerName = formatPeerDisplayName(peerSummary);

    stopAllCallTones();

    if (pending) {
      set({ incomingCall: null });
      if (state.status === "active" && state.isGroupCall) {
        // Leave group call LiveKit room cleanly without calling POST /call/end
        await get().leaveGroupCall({ silent: true });
      }
    }

    // Cleanly leave any active Server Voice or previous LiveKit room first
    if (useVoiceStore.getState().connectionState !== "disconnected") {
      await useVoiceStore.getState().disconnect();
    }

    try {
      const call = await api.acceptDmCall(token, targetDmId);
      const acceptedAt = call.accepted_at ?? new Date().toISOString();

      set({
        status: "active",
        isGroupCall: false,
        dmChannelId: targetDmId,
        callId: call.call_id,
        peerUser: peerSummary,
        incomingCall: null,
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
      set({ ...IDLE_CALL_FIELDS, incomingCall: null });
      get().showToast(
        formatVietnameseError(err, "Không thể nhận cuộc gọi 1-1."),
        targetDmId,
      );
    }
  },

  declineIncomingCall: async (token) => {
    const state = get();
    if (state.incomingCall) {
      const targetDmId = state.incomingCall.dmChannelId;
      stopAllCallTones();
      set({ incomingCall: null });
      await api.declineDmCall(token, targetDmId).catch(() => { });
      return;
    }

    const targetDmId = state.dmChannelId;
    stopAllCallTones();
    set(IDLE_CALL_FIELDS);
    if (targetDmId) {
      await api.declineDmCall(token, targetDmId).catch(() => { });
    }
  },

  endCall: async (token, opts) => {
    const prevStatus = get().status;
    const wasGroupCall = get().isGroupCall;
    const targetDmId = get().dmChannelId;
    stopAllCallTones();

    set({ ...IDLE_CALL_FIELDS, dmSoundToast: null });

    if (!opts?.silent && prevStatus !== "idle") {
      playCallEndedCue();
    }

    if (useVoiceStore.getState().activeCallMode === "dm") {
      await useVoiceStore.getState().disconnect();
    }

    if (!wasGroupCall && targetDmId && token) {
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
        const normalizedCaller = toFullPublicProfile(event.caller);
        if (current.status === "active" && current.isGroupCall) {
          set({
            incomingCall: {
              dmChannelId: event.dm_channel_id,
              callId: event.call_id,
              peerUser: normalizedCaller,
              startedAt: event.started_at,
            },
          });
          startIncomingRingtone();
          void sendNativeNotification({
            title: "Cuộc gọi đến trên Zephord",
            body: `${formatPeerDisplayName(event.caller)} đang gọi thoại cho bạn...`,
          });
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
        set({
          status: "incoming_ringing",
          isGroupCall: false,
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
        const matchesPending =
          current.incomingCall?.dmChannelId === event.dm_channel_id ||
          current.incomingCall?.callId === event.call_id;
        if (matchesPending && current.dmChannelId !== event.dm_channel_id) {
          stopAllCallTones();
          set({ incomingCall: null });
          break;
        }
        const matchesCurrent =
          current.dmChannelId === event.dm_channel_id ||
          current.callId === event.call_id;
        if (!matchesCurrent) return;

        const wasAlreadyActive = current.status === "active";
        stopAllCallTones();

        set({
          status: "active",
          isGroupCall: false,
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
        const matchesPending =
          current.incomingCall?.dmChannelId === event.dm_channel_id ||
          current.incomingCall?.callId === event.call_id;
        if (matchesPending && current.dmChannelId !== event.dm_channel_id) {
          stopAllCallTones();
          set({ incomingCall: null });
          break;
        }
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

        set(IDLE_CALL_FIELDS);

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
        const matchesPending =
          current.incomingCall?.dmChannelId === event.dm_channel_id ||
          current.incomingCall?.callId === event.call_id;
        if (matchesPending && current.dmChannelId !== event.dm_channel_id) {
          const pendingName = formatPeerDisplayName(
            current.incomingCall?.peerUser,
          );
          stopAllCallTones();
          set({ incomingCall: null });
          get().showToast(
            `Bạn vừa bỏ lỡ cuộc gọi từ ${pendingName}.`,
            event.dm_channel_id,
          );
          break;
        }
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

        set(IDLE_CALL_FIELDS);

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
        const matchesPending =
          current.incomingCall?.dmChannelId === event.dm_channel_id ||
          current.incomingCall?.callId === event.call_id;
        if (matchesPending && current.dmChannelId !== event.dm_channel_id) {
          stopAllCallTones();
          set({ incomingCall: null });
          break;
        }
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

        set({ ...IDLE_CALL_FIELDS, dmSoundToast: null });

        if (
          useVoiceStore.getState().activeCallMode === "dm" &&
          useVoiceStore.getState().activeDmChannelId === event.dm_channel_id
        ) {
          void useVoiceStore.getState().disconnect();
        }
        break;
      }

      case "dm_group_updated": {
        const current = get();
        if (
          current.isGroupCall &&
          current.dmChannelId === event.channel.id &&
          useVoiceStore.getState().activeCallMode === "dm" &&
          useVoiceStore.getState().activeDmChannelId === event.channel.id
        ) {
          useVoiceStore.setState({
            activeChannelName: getDmChannelTitle(event.channel, currentUserId),
          });
        }
        break;
      }

      case "dm_group_member_removed": {
        const current = get();
        if (
          currentUserId &&
          event.user_id === currentUserId &&
          current.isGroupCall &&
          current.dmChannelId === event.dm_channel_id
        ) {
          void get().leaveGroupCall();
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
      ...IDLE_CALL_FIELDS,
      incomingCall: null,
      callToast: null,
      dmSoundToast: null,
    });
  },
}));
