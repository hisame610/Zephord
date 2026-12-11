import {
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { create } from "zustand";
import { api } from "../lib/api";
import { hasPermission, PERM } from "../lib/permissions";
import { wsClient } from "../lib/ws";
import type {
  Channel,
  MicMode,
  ServerWithChannels,
  VoiceParticipantState,
} from "../types/api";

const MIC_MODE_KEY = "zephord_mic_mode";
const PTT_KEY_STORAGE = "zephord_ptt_key";
const VOLUMES_KEY = "zephord_participant_volumes";

function loadSavedMicMode(): MicMode {
  const saved = localStorage.getItem(MIC_MODE_KEY);
  return saved === "push_to_talk" ? "push_to_talk" : "voice_activity";
}

function loadSavedPttKey(): string {
  return localStorage.getItem(PTT_KEY_STORAGE) || "Space";
}

function loadSavedVolumes(): Record<string, number> {
  try {
    const raw = localStorage.getItem(VOLUMES_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, number>;
  } catch {
    return {};
  }
}

let activeRoom: Room | null = null;
const remoteAudioElements = new Map<string, Set<HTMLAudioElement>>();

function cleanupAllAudioElements(): void {
  for (const elements of remoteAudioElements.values()) {
    for (const el of elements) {
      el.pause();
      el.srcObject = null;
      el.remove();
    }
  }
  remoteAudioElements.clear();
}

function applyAudioSettings(
  identity: string,
  volumePercent: number,
  isDeafened: boolean,
): void {
  const elements = remoteAudioElements.get(identity);
  if (!elements) return;
  const clamped = Math.max(0, Math.min(100, volumePercent));
  for (const el of elements) {
    el.muted = isDeafened;
    el.volume = clamped / 100;
  }
}

function applyDeafenToAllAudio(isDeafened: boolean): void {
  for (const elements of remoteAudioElements.values()) {
    for (const el of elements) {
      el.muted = isDeafened;
    }
  }
}

function isParticipantMuted(participant: Participant): boolean {
  const audioPub = participant.getTrackPublication(Track.Source.Microphone);
  if (!audioPub) return true;
  return audioPub.isMuted;
}

function buildParticipantList(
  room: Room,
  volumes: Record<string, number>,
  localMutedOverride?: boolean,
): VoiceParticipantState[] {
  const list: VoiceParticipantState[] = [];

  const local = room.localParticipant;
  if (local && local.identity) {
    list.push({
      identity: local.identity,
      name: local.name || local.identity,
      isLocal: true,
      isSpeaking: local.isSpeaking,
      isMuted: localMutedOverride ?? isParticipantMuted(local),
      volume: 100,
    });
  }

  for (const remote of room.remoteParticipants.values()) {
    list.push({
      identity: remote.identity,
      name: remote.name || remote.identity,
      isLocal: false,
      isSpeaking: remote.isSpeaking,
      isMuted: isParticipantMuted(remote),
      volume: volumes[remote.identity] ?? 100,
    });
  }

  return list;
}

interface VoiceState {
  connectionState: "disconnected" | "connecting" | "connected";
  activeServerId: string | null;
  activeChannelId: string | null;
  activeChannelName: string | null;
  participants: VoiceParticipantState[];
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  canSpeak: boolean;
  wasMutedBeforeDeafen: boolean;
  micMode: MicMode;
  pttKey: string;
  isPttActive: boolean;
  participantVolumes: Record<string, number>;
  error: string | null;

  joinVoiceChannel: (
    token: string,
    serverId: string,
    channel: Channel,
    options?: {
      serverMuted?: boolean;
      serverDeafened?: boolean;
      canSpeak?: boolean;
    },
  ) => Promise<void>;
  applyServerVoiceModeration: (
    token: string,
    server: ServerWithChannels | undefined,
    payload: {
      server_muted: boolean;
      server_deafened: boolean;
      move_to_channel_id: string | null;
    },
  ) => Promise<void>;
  syncVoiceChannelPermissions: (
    channel: Channel | undefined,
    isOwner: boolean,
  ) => Promise<void>;
  disconnect: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  setParticipantVolume: (identity: string, volume: number) => void;
  setMicMode: (mode: MicMode) => Promise<void>;
  setPttKey: (keyCode: string) => void;
  setPttActive: (active: boolean) => Promise<void>;
  syncVoicePresenceToWs: () => void;
  clearError: () => void;
}

export const useVoiceStore = create<VoiceState>((set, get) => {
  const syncParticipants = () => {
    if (!activeRoom) {
      set({ participants: [] });
      return;
    }
    const state = get();
    set({
      participants: buildParticipantList(
        activeRoom,
        state.participantVolumes,
        state.isMuted,
      ),
    });
  };

  const detachCurrentRoom = async () => {
    if (activeRoom) {
      const roomToClose = activeRoom;
      activeRoom = null;
      roomToClose.removeAllListeners();
      await roomToClose.disconnect();
    }
    cleanupAllAudioElements();
  };

  const notifyWsVoiceStateChange = (muted: boolean, deafened: boolean) => {
    if (get().connectionState === "connected") {
      wsClient.send({
        type: "voice_state_change",
        muted,
        deafened,
      });
    }
  };

  return {
    connectionState: "disconnected",
    activeServerId: null,
    activeChannelId: null,
    activeChannelName: null,
    participants: [],
    isMuted: false,
    isDeafened: false,
    serverMuted: false,
    serverDeafened: false,
    canSpeak: true,
    wasMutedBeforeDeafen: false,
    micMode: loadSavedMicMode(),
    pttKey: loadSavedPttKey(),
    isPttActive: false,
    participantVolumes: loadSavedVolumes(),
    error: null,

    joinVoiceChannel: async (token, serverId, channel, options) => {
      if (
        get().activeChannelId === channel.id &&
        get().connectionState !== "disconnected"
      ) {
        return;
      }

      const wasConnectedBefore =
        get().connectionState === "connected" && get().activeChannelId !== null;

      await detachCurrentRoom();

      set({
        connectionState: "connecting",
        activeServerId: serverId,
        activeChannelId: channel.id,
        activeChannelName: channel.name,
        participants: [],
        isPttActive: false,
        error: null,
      });

      let livekitUrl = "";

      try {
        const { token: lkToken, url } = await api.createVoiceToken(
          token,
          channel.id,
        );
        livekitUrl = url.trim();

        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
        });
        activeRoom = room;

        room.on(RoomEvent.ParticipantConnected, () => syncParticipants());
        room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
          const els = remoteAudioElements.get(participant.identity);
          if (els) {
            for (const el of els) {
              el.pause();
              el.srcObject = null;
              el.remove();
            }
            remoteAudioElements.delete(participant.identity);
          }
          syncParticipants();
        });
        room.on(RoomEvent.ActiveSpeakersChanged, () => syncParticipants());
        room.on(RoomEvent.TrackMuted, () => syncParticipants());
        room.on(RoomEvent.TrackUnmuted, () => syncParticipants());
        room.on(RoomEvent.LocalTrackPublished, () => syncParticipants());
        room.on(RoomEvent.LocalTrackUnpublished, () => syncParticipants());

        room.on(
          RoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            _pub: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            if (track.kind !== Track.Kind.Audio) return;
            const el = track.attach() as HTMLAudioElement;
            el.autoplay = true;
            el.style.display = "none";
            document.body.appendChild(el);

            let setForParticipant = remoteAudioElements.get(
              participant.identity,
            );
            if (!setForParticipant) {
              setForParticipant = new Set();
              remoteAudioElements.set(participant.identity, setForParticipant);
            }
            setForParticipant.add(el);

            const { participantVolumes, isDeafened } = get();
            applyAudioSettings(
              participant.identity,
              participantVolumes[participant.identity] ?? 100,
              isDeafened,
            );
            syncParticipants();
          },
        );

        room.on(
          RoomEvent.TrackUnsubscribed,
          (
            track: RemoteTrack,
            _pub: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            if (track.kind !== Track.Kind.Audio) return;
            const detached = track.detach();
            const setForParticipant = remoteAudioElements.get(
              participant.identity,
            );
            for (const el of detached) {
              if (el instanceof HTMLAudioElement) {
                el.pause();
                el.srcObject = null;
                setForParticipant?.delete(el);
              }
              el.remove();
            }
            syncParticipants();
          },
        );

        room.on(RoomEvent.Disconnected, () => {
          if (activeRoom !== room) return;
          activeRoom = null;
          cleanupAllAudioElements();
          wsClient.send({ type: "voice_leave" });
          set({
            connectionState: "disconnected",
            activeServerId: null,
            activeChannelId: null,
            activeChannelName: null,
            participants: [],
            isPttActive: false,
          });
        });

        await room.connect(livekitUrl, lkToken);

        // If user cancelled or switched room while connecting
        if (activeRoom !== room) {
          room.removeAllListeners();
          await room.disconnect();
          return;
        }

        const { micMode, isDeafened } = get();
        const serverMuted = Boolean(options?.serverMuted);
        const serverDeafened = Boolean(options?.serverDeafened);
        const canSpeak = options?.canSpeak !== false;
        const effectiveDeafened = serverDeafened || isDeafened;
        const shouldEnableMic =
          micMode === "voice_activity" &&
          !effectiveDeafened &&
          !serverMuted &&
          canSpeak;

        if (effectiveDeafened) {
          applyDeafenToAllAudio(true);
        }

        try {
          await room.localParticipant.setMicrophoneEnabled(shouldEnableMic);
        } catch (micErr) {
          console.warn("Could not initialize microphone:", micErr);
        }

        const finalMuted = !shouldEnableMic;
        set({
          connectionState: "connected",
          isMuted: finalMuted,
          isDeafened: effectiveDeafened,
          serverMuted,
          serverDeafened,
          canSpeak,
          isPttActive: false,
        });
        syncParticipants();
        wsClient.send({
          type: "voice_join",
          channel_id: channel.id,
          muted: finalMuted,
          deafened: effectiveDeafened,
        });
      } catch (err) {
        console.error("[Voice] LiveKit connection failed:", {
          channelId: channel.id,
          channelName: channel.name,
          url: livekitUrl,
          error: err,
        });

        let errorMessage =
          err instanceof Error ? err.message : "Không thể kết nối phòng Voice";
        if (typeof err === "object" && err !== null) {
          const details: string[] = [];
          if (
            "statusCode" in err &&
            typeof (err as { statusCode?: unknown }).statusCode === "number"
          ) {
            details.push(
              `status=${(err as { statusCode: number }).statusCode}`,
            );
          }
          if (
            "reason" in err &&
            typeof (err as { reason?: unknown }).reason === "string" &&
            (err as { reason: string }).reason.trim()
          ) {
            details.push(`reason=${(err as { reason: string }).reason}`);
          }
          if (details.length > 0) {
            errorMessage = `${errorMessage} (${details.join(", ")})`;
          }
        }

        await detachCurrentRoom();
        if (wasConnectedBefore) {
          wsClient.send({ type: "voice_leave" });
        }
        set({
          connectionState: "disconnected",
          activeServerId: null,
          activeChannelId: null,
          activeChannelName: null,
          participants: [],
          serverMuted: false,
          serverDeafened: false,
          canSpeak: true,
          isPttActive: false,
          error: errorMessage,
        });
      }
    },

    disconnect: async () => {
      const wasConnected = get().connectionState !== "disconnected";
      await detachCurrentRoom();
      if (wasConnected) {
        wsClient.send({ type: "voice_leave" });
      }
      set({
        connectionState: "disconnected",
        activeServerId: null,
        activeChannelId: null,
        activeChannelName: null,
        participants: [],
        serverMuted: false,
        serverDeafened: false,
        canSpeak: true,
        isPttActive: false,
      });
    },

    syncVoiceChannelPermissions: async (channel, isOwner) => {
      const state = get();
      if (state.connectionState === "disconnected" || !state.activeChannelId) {
        return;
      }

      const canAccess =
        Boolean(channel) &&
        (isOwner ||
          (hasPermission(channel!.my_permissions, PERM.VIEW_CHANNEL) &&
            hasPermission(channel!.my_permissions, PERM.CONNECT_VOICE)));

      if (!canAccess) {
        await get().disconnect();
        set({
          error:
            "Bạn không còn quyền truy cập phòng Voice này nên đã bị ngắt kết nối.",
        });
        return;
      }

      const nextCanSpeak =
        isOwner || hasPermission(channel!.my_permissions, PERM.SPEAK_VOICE);
      if (!nextCanSpeak && (state.canSpeak || !state.isMuted)) {
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(false);
          } catch (err) {
            console.warn("Failed to disable mic on SPEAK_VOICE revoke:", err);
          }
        }
        set({
          canSpeak: false,
          isMuted: true,
          isPttActive: false,
          error: "Bạn không còn quyền nói trong phòng Voice này.",
        });
        syncParticipants();
        notifyWsVoiceStateChange(true, state.isDeafened);
      } else if (nextCanSpeak !== state.canSpeak) {
        set({ canSpeak: nextCanSpeak });
      }
    },

    applyServerVoiceModeration: async (token, server, payload) => {
      const state = get();
      if (state.connectionState === "disconnected" || !state.activeServerId) {
        return;
      }

      if (payload.move_to_channel_id && server && server.id === state.activeServerId) {
        const targetChannel = server.channels.find(
          (c) => c.id === payload.move_to_channel_id && c.kind === "voice",
        );
        if (targetChannel && targetChannel.id !== state.activeChannelId) {
          await get().joinVoiceChannel(token, server.id, targetChannel, {
            serverMuted: payload.server_muted,
            serverDeafened: payload.server_deafened,
          });
          return;
        }
      }

      const nextServerMuted = payload.server_muted;
      const nextServerDeafened = payload.server_deafened;
      const nextDeafened = nextServerDeafened
        ? true
        : state.serverDeafened
          ? false
          : state.isDeafened;
      const nextMuted =
        nextServerMuted || nextDeafened ? true : state.isMuted;

      applyDeafenToAllAudio(nextDeafened);
      if (activeRoom && (nextServerMuted || nextDeafened)) {
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(false);
        } catch (err) {
          console.warn("Failed to apply server voice moderation mute:", err);
        }
      }

      set({
        serverMuted: nextServerMuted,
        serverDeafened: nextServerDeafened,
        isDeafened: nextDeafened,
        isMuted: nextMuted,
        isPttActive: false,
        ...(nextServerMuted || nextServerDeafened
          ? {
              error: nextServerDeafened
                ? "Quản trị viên đã tắt loa (Server Deafen) của bạn."
                : "Quản trị viên đã tắt mic (Server Mute) của bạn.",
            }
          : {}),
      });
      syncParticipants();
      notifyWsVoiceStateChange(nextMuted, nextDeafened);
    },

    toggleMute: async () => {
      const state = get();
      if (state.serverMuted || state.serverDeafened || !state.canSpeak) {
        set({
          error: state.serverDeafened
            ? "Bạn đang bị Server Deafen bởi quản trị viên."
            : state.serverMuted
              ? "Bạn đang bị Server Mute bởi quản trị viên."
              : "Bạn không có quyền nói trong phòng Voice này.",
        });
        return;
      }
      if (state.isDeafened) {
        // Clicking unmute while deafened also un-deafens
        applyDeafenToAllAudio(false);
        const canOpenMic = state.micMode === "voice_activity";
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(canOpenMic);
          } catch (err) {
            console.warn("Failed to toggle mic:", err);
          }
        }
        set({
          isDeafened: false,
          isMuted: !canOpenMic,
          isPttActive: false,
        });
        syncParticipants();
        notifyWsVoiceStateChange(!canOpenMic, false);
        return;
      }

      if (state.micMode === "push_to_talk") {
        // In PTT mode, clicking mute switches to Voice Activity unmuted or stays muted
        return;
      }

      const nextMuted = !state.isMuted;
      if (activeRoom) {
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(!nextMuted);
        } catch (err) {
          set({
            error:
              err instanceof Error ? err.message : "Không thể bật/tắt micro",
          });
          return;
        }
      }
      set({ isMuted: nextMuted });
      syncParticipants();
      notifyWsVoiceStateChange(nextMuted, state.isDeafened);
    },

    toggleDeafen: async () => {
      const state = get();
      if (state.serverDeafened) {
        set({
          error: "Bạn đang bị Server Deafen bởi quản trị viên.",
        });
        return;
      }
      const nextDeafened = !state.isDeafened;
      applyDeafenToAllAudio(nextDeafened);

      if (nextDeafened) {
        const prevMuted = state.isMuted;
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(false);
          } catch (err) {
            console.warn("Failed to mute mic on deafen:", err);
          }
        }
        set({
          isDeafened: true,
          wasMutedBeforeDeafen: prevMuted,
          isMuted: true,
          isPttActive: false,
        });
        notifyWsVoiceStateChange(true, true);
      } else {
        const shouldOpenMic =
          !state.serverMuted &&
          state.canSpeak &&
          state.micMode === "voice_activity" &&
          !state.wasMutedBeforeDeafen;
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(shouldOpenMic);
          } catch (err) {
            console.warn("Failed to restore mic on undeafen:", err);
          }
        }
        set({
          isDeafened: false,
          isMuted: !shouldOpenMic,
        });
        notifyWsVoiceStateChange(!shouldOpenMic, false);
      }
      syncParticipants();
    },

    setParticipantVolume: (identity, volume) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volume)));
      const nextVolumes = {
        ...get().participantVolumes,
        [identity]: clamped,
      };
      localStorage.setItem(VOLUMES_KEY, JSON.stringify(nextVolumes));
      applyAudioSettings(identity, clamped, get().isDeafened);
      set({ participantVolumes: nextVolumes });
      syncParticipants();
    },

    setMicMode: async (mode) => {
      localStorage.setItem(MIC_MODE_KEY, mode);
      const state = get();

      if (mode === "push_to_talk") {
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(false);
          } catch (err) {
            console.warn("Failed to mute mic for PTT:", err);
          }
        }
        set({ micMode: mode, isMuted: true, isPttActive: false });
        notifyWsVoiceStateChange(true, state.isDeafened);
      } else {
        const shouldOpenMic =
          !state.isDeafened && !state.serverMuted && state.canSpeak;
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(shouldOpenMic);
          } catch (err) {
            console.warn("Failed to enable mic for Voice Activity:", err);
          }
        }
        set({
          micMode: mode,
          isMuted: !shouldOpenMic,
          isPttActive: false,
        });
        notifyWsVoiceStateChange(!shouldOpenMic, state.isDeafened);
      }
      syncParticipants();
    },

    setPttKey: (keyCode) => {
      localStorage.setItem(PTT_KEY_STORAGE, keyCode);
      set({ pttKey: keyCode });
    },

    setPttActive: async (active) => {
      const state = get();
      if (
        state.micMode !== "push_to_talk" ||
        state.connectionState !== "connected" ||
        state.isDeafened ||
        state.serverMuted ||
        state.serverDeafened ||
        !state.canSpeak ||
        !activeRoom
      ) {
        if (state.isPttActive) {
          set({ isPttActive: false });
        }
        return;
      }

      if (state.isPttActive === active) return;

      try {
        await activeRoom.localParticipant.setMicrophoneEnabled(active);
        set({ isPttActive: active, isMuted: !active });
        syncParticipants();
        notifyWsVoiceStateChange(!active, state.isDeafened);
      } catch (err) {
        console.warn("Failed to update PTT microphone state:", err);
      }
    },

    syncVoicePresenceToWs: () => {
      const state = get();
      if (state.connectionState === "connected" && state.activeChannelId) {
        wsClient.send({
          type: "voice_join",
          channel_id: state.activeChannelId,
          muted: state.isMuted,
          deafened: state.isDeafened,
        });
      }
    },

    clearError: () => set({ error: null }),
  };
});
