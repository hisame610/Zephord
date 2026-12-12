import {
  LocalAudioTrack,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  VideoTrack,
} from "livekit-client";
import { create } from "zustand";
import { api } from "../lib/api";
import { RemoteAudioController, ZephordMicProcessor } from "../lib/audioPipeline";
import { formatVietnameseError } from "../lib/errorMessages";
import { hasPermission, PERM } from "../lib/permissions";
import { playPttBeep, playVoiceCue } from "../lib/sound";
import { wsClient } from "../lib/ws";
import type {
  Channel,
  MicMode,
  ScreenShareQuality,
  ServerWithChannels,
  VoiceParticipantState,
  VoiceVideoSource,
} from "../types/api";
import { useSettingsStore } from "./settingsStore";

export interface VoiceVideoTrackItem {
  key: string;
  participantId: string;
  participantName: string;
  isLocal: boolean;
  source: VoiceVideoSource;
  track: VideoTrack;
  hasAudio: boolean;
}

const SCREEN_SHARE_PRESETS: Record<
  ScreenShareQuality,
  {
    width: number;
    height: number;
    frameRate: number;
    maxBitrate: number;
    contentHint: "detail" | "motion";
    degradationPreference: "balanced" | "maintain-framerate";
  }
> = {
  "720p30": {
    width: 1280,
    height: 720,
    frameRate: 30,
    maxBitrate: 2_500_000,
    contentHint: "detail",
    degradationPreference: "balanced",
  },
  "1080p30": {
    width: 1920,
    height: 1080,
    frameRate: 30,
    maxBitrate: 4_000_000,
    contentHint: "detail",
    degradationPreference: "balanced",
  },
  "1080p60": {
    width: 1920,
    height: 1080,
    frameRate: 60,
    maxBitrate: 6_000_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  "1080p120": {
    width: 1920,
    height: 1080,
    frameRate: 120,
    maxBitrate: 10_000_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  "1440p60": {
    width: 2560,
    height: 1440,
    frameRate: 60,
    maxBitrate: 10_000_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
};

let activeRoom: Room | null = null;
let prewarmRoom: Room | null = null;
let prewarmedUrl: string | null = null;
let activeJoinSeq = 0;
let activeMicProcessor: ZephordMicProcessor | null = null;
let pttReleaseTimer: number | null = null;
let pingPollTimer: number | null = null;
let screenTrackEndedCleanup: (() => void) | null = null;

const remoteAudioController = new RemoteAudioController();

function clearPttReleaseTimer(): void {
  if (pttReleaseTimer !== null) {
    window.clearTimeout(pttReleaseTimer);
    pttReleaseTimer = null;
  }
}

function stopPingPolling(): void {
  if (pingPollTimer !== null) {
    window.clearInterval(pingPollTimer);
    pingPollTimer = null;
  }
}

function clearScreenEndedListener(): void {
  if (screenTrackEndedCleanup) {
    screenTrackEndedCleanup();
    screenTrackEndedCleanup = null;
  }
}

function isUserCancelledCaptureError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const name = err.name.toLowerCase();
  const msg = err.message.toLowerCase();
  return (
    name === "aborterror" ||
    name === "notallowederror" ||
    msg.includes("permission denied") ||
    msg.includes("cancelled") ||
    msg.includes("canceled") ||
    msg.includes("user denied")
  );
}

function getVolumeForStreamKey(streamKey: string): number {
  const settings = useSettingsStore.getState();
  if (streamKey.endsWith(":screen_audio")) {
    const pid = streamKey.slice(0, -":screen_audio".length);
    return settings.streamVolumes[pid] ?? 100;
  }
  if (streamKey.endsWith(":mic")) {
    const pid = streamKey.slice(0, -":mic".length);
    return settings.userVolumes[pid] ?? 100;
  }
  return 100;
}

async function readRoomPingMs(room: Room): Promise<number | null> {
  try {
    const engine = (
      room as unknown as {
        engine?: {
          client?: { rtt?: number };
          pcManager?: {
            subscriber?: { getStats: () => Promise<RTCStatsReport> };
            publisher?: { getStats: () => Promise<RTCStatsReport> };
          };
        };
      }
    ).engine;

    const transport =
      engine?.pcManager?.subscriber ?? engine?.pcManager?.publisher;
    if (transport && typeof transport.getStats === "function") {
      const stats = await transport.getStats();
      for (const report of stats.values()) {
        if (
          report.type === "candidate-pair" &&
          (report as RTCIceCandidatePairStats).state === "succeeded"
        ) {
          const rttSec = (report as RTCIceCandidatePairStats)
            .currentRoundTripTime;
          if (typeof rttSec === "number" && rttSec >= 0) {
            return Math.round(rttSec * 1000);
          }
        }
      }
    }

    const sigRtt = engine?.client?.rtt;
    if (typeof sigRtt === "number" && sigRtt > 0) {
      return Math.round(sigRtt);
    }
  } catch {
    // Ignore stats errors during disconnect/reconnect
  }
  return null;
}

function isParticipantMuted(participant: Participant): boolean {
  const audioPub = participant.getTrackPublication(Track.Source.Microphone);
  if (!audioPub) return true;
  return audioPub.isMuted;
}

function isParticipantScreenSharing(participant: Participant): boolean {
  const pub = participant.getTrackPublication(Track.Source.ScreenShare);
  return Boolean(pub?.track && !pub.isMuted);
}

function isParticipantCameraOn(participant: Participant): boolean {
  const pub = participant.getTrackPublication(Track.Source.Camera);
  return Boolean(pub?.track && !pub.isMuted);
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
      isScreenSharing: isParticipantScreenSharing(local),
      isCameraOn: isParticipantCameraOn(local),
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
      isScreenSharing: isParticipantScreenSharing(remote),
      isCameraOn: isParticipantCameraOn(remote),
      volume: volumes[remote.identity] ?? 100,
    });
  }

  return list;
}

function buildVideoTrackList(room: Room): VoiceVideoTrackItem[] {
  const tracks: VoiceVideoTrackItem[] = [];

  const collectForParticipant = (participant: Participant, isLocal: boolean) => {
    const pid = participant.identity;
    if (!pid) return;
    const pname = participant.name || pid;

    const screenPub = participant.getTrackPublication(Track.Source.ScreenShare);
    const screenAudioPub = participant.getTrackPublication(
      Track.Source.ScreenShareAudio,
    );
    if (screenPub?.track && !screenPub.isMuted) {
      tracks.push({
        key: `${pid}:screen_share`,
        participantId: pid,
        participantName: pname,
        isLocal,
        source: "screen_share",
        track: screenPub.track as VideoTrack,
        hasAudio: Boolean(screenAudioPub?.track && !screenAudioPub.isMuted),
      });
    }

    const camPub = participant.getTrackPublication(Track.Source.Camera);
    if (camPub?.track && !camPub.isMuted) {
      tracks.push({
        key: `${pid}:camera`,
        participantId: pid,
        participantName: pname,
        isLocal,
        source: "camera",
        track: camPub.track as VideoTrack,
        hasAudio: false,
      });
    }
  };

  if (room.localParticipant) {
    collectForParticipant(room.localParticipant, true);
  }
  for (const remote of room.remoteParticipants.values()) {
    collectForParticipant(remote, false);
  }

  return tracks;
}

function ensureMicProcessorConfig(): ZephordMicProcessor {
  const settings = useSettingsStore.getState();
  remoteAudioController.setMasterVolume(settings.masterOutputVolume);
  const cfg = {
    highPassFilter: true,
    noiseGateEnabled: settings.inputMode === "voice_activity",
    voiceThresholdDb: settings.voiceThresholdDb,
    micGainPercent: settings.micGain,
    limiterEnabled: settings.micLimiterEnabled,
    onSpeakingChange: (speaking: boolean) => {
      const duckEnabled = useSettingsStore.getState().voiceAttenuationEnabled;
      remoteAudioController.setAttenuated(speaking && duckEnabled);
    },
  };
  if (!activeMicProcessor) {
    activeMicProcessor = new ZephordMicProcessor(cfg);
  } else {
    activeMicProcessor.updateConfig(cfg);
  }
  return activeMicProcessor;
}

async function attachMicProcessorIfPresent(room: Room): Promise<void> {
  const pub = room.localParticipant.getTrackPublication(
    Track.Source.Microphone,
  );
  const track = pub?.track;
  if (!(track instanceof LocalAudioTrack)) return;
  const processor = ensureMicProcessorConfig();
  if (track.getProcessor() === processor) return;
  try {
    await track.setProcessor(processor);
  } catch (err) {
    console.warn("Could not attach Web Audio DSP mic processor:", err);
  }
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
  canStream: boolean;
  canUseSoundboard: boolean;
  wasMutedBeforeDeafen: boolean;
  isPttActive: boolean;
  voicePingMs: number | null;
  isScreenSharing: boolean;
  isCameraOn: boolean;
  screenShareQuality: ScreenShareQuality;
  screenShareAudio: boolean;
  videoTracks: VoiceVideoTrackItem[];
  spotlightTrackKey: string | null;
  showVoiceStage: boolean;
  streamVolumes: Record<string, number>;
  error: string | null;

  joinVoiceChannel: (
    token: string,
    serverId: string,
    channel: Channel,
    options?: {
      serverMuted?: boolean;
      serverDeafened?: boolean;
      canSpeak?: boolean;
      canStream?: boolean;
      canUseSoundboard?: boolean;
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
  setStreamVolume: (participantId: string, volume: number) => void;
  setMicMode: (mode: MicMode) => Promise<void>;
  setPttActive: (active: boolean) => Promise<void>;
  startScreenShare: (options?: {
    quality?: ScreenShareQuality;
    audio?: boolean;
  }) => Promise<void>;
  stopScreenShare: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  setScreenShareQuality: (quality: ScreenShareQuality) => void;
  setScreenShareAudio: (enabled: boolean) => void;
  setSpotlightTrackKey: (key: string | null) => void;
  setShowVoiceStage: (show: boolean) => void;
  applyAudioDeviceChanges: () => Promise<void>;
  applyVideoDeviceChange: () => Promise<void>;
  applyMicProcessingSettings: () => Promise<void>;
  prewarmLiveKit: (url: string | null | undefined) => void;
  syncVoicePresenceToWs: () => void;
  clearError: () => void;
}

export const useVoiceStore = create<VoiceState>((set, get) => {
  const syncParticipants = () => {
    if (!activeRoom) {
      set({
        participants: [],
        videoTracks: [],
        isScreenSharing: false,
        isCameraOn: false,
        spotlightTrackKey: null,
      });
      return;
    }
    const state = get();
    const volumes = useSettingsStore.getState().userVolumes;
    const nextParticipants = buildParticipantList(
      activeRoom,
      volumes,
      state.isMuted,
    );
    const nextVideoTracks = buildVideoTrackList(activeRoom);
    const nextScreenSharing = isParticipantScreenSharing(
      activeRoom.localParticipant,
    );
    const nextCameraOn = isParticipantCameraOn(activeRoom.localParticipant);

    const spotlightStillExists = state.spotlightTrackKey
      ? nextVideoTracks.some((t) => t.key === state.spotlightTrackKey)
      : false;

    const shouldAutoOpenStage =
      state.videoTracks.length === 0 && nextVideoTracks.length > 0;
    const shouldAutoCloseStage =
      state.videoTracks.length > 0 && nextVideoTracks.length === 0;

    set({
      participants: nextParticipants,
      videoTracks: nextVideoTracks,
      isScreenSharing: nextScreenSharing,
      isCameraOn: nextCameraOn,
      spotlightTrackKey: spotlightStillExists ? state.spotlightTrackKey : null,
      ...(shouldAutoOpenStage
        ? { showVoiceStage: true }
        : shouldAutoCloseStage
          ? { showVoiceStage: false }
          : {}),
    });
  };

  const detachCurrentRoom = async () => {
    clearPttReleaseTimer();
    stopPingPolling();
    clearScreenEndedListener();
    if (activeRoom) {
      const roomToClose = activeRoom;
      activeRoom = null;
      roomToClose.removeAllListeners();
      await roomToClose.disconnect();
    }
    if (activeMicProcessor) {
      await activeMicProcessor.destroy().catch(() => {});
    }
    remoteAudioController.cleanupAll();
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
    canStream: true,
    canUseSoundboard: true,
    wasMutedBeforeDeafen: false,
    isPttActive: false,
    voicePingMs: null,
    isScreenSharing: false,
    isCameraOn: false,
    screenShareQuality: "1080p60",
    screenShareAudio: true,
    videoTracks: [],
    spotlightTrackKey: null,
    showVoiceStage: false,
    streamVolumes: useSettingsStore.getState().streamVolumes,
    error: null,

    joinVoiceChannel: async (token, serverId, channel, options) => {
      if (
        get().activeChannelId === channel.id &&
        get().connectionState !== "disconnected"
      ) {
        return;
      }

      const joinSeq = ++activeJoinSeq;
      const wasConnectedBefore =
        get().connectionState === "connected" && get().activeChannelId !== null;

      // Optimistic UI at 0ms before detaching previous room or fetching token
      set({
        connectionState: "connecting",
        activeServerId: serverId,
        activeChannelId: channel.id,
        activeChannelName: channel.name,
        participants: [],
        videoTracks: [],
        isScreenSharing: false,
        isCameraOn: false,
        spotlightTrackKey: null,
        showVoiceStage: false,
        isPttActive: false,
        voicePingMs: null,
        error: null,
      });

      let livekitUrl = "";

      try {
        const [, tokenResponse] = await Promise.all([
          detachCurrentRoom(),
          api.createVoiceToken(token, channel.id),
        ]);

        if (joinSeq !== activeJoinSeq) {
          return;
        }

        const { token: lkToken, url } = tokenResponse;
        livekitUrl = url.trim();

        const settings = useSettingsStore.getState();
        remoteAudioController.setMasterVolume(settings.masterOutputVolume);
        if (settings.audioOutputId) {
          void remoteAudioController.setOutputDevice(settings.audioOutputId);
        }

        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: {
            ...(settings.audioInputId ? { deviceId: settings.audioInputId } : {}),
            noiseSuppression: true,
            echoCancellation: true,
            autoGainControl: true,
          },
          videoCaptureDefaults: {
            ...(settings.videoInputId ? { deviceId: settings.videoInputId } : {}),
            resolution:
              settings.cameraQuality === "1080p30"
                ? { width: 1920, height: 1080, frameRate: 30 }
                : { width: 1280, height: 720, frameRate: 30 },
          },
          ...(settings.audioOutputId
            ? { audioOutput: { deviceId: settings.audioOutputId } }
            : {}),
        });
        activeRoom = room;

        room.on(RoomEvent.ParticipantConnected, () => syncParticipants());
        room.on(
          RoomEvent.ParticipantDisconnected,
          (participant: RemoteParticipant) => {
            remoteAudioController.detachPrefix(`${participant.identity}:`);
            syncParticipants();
          },
        );
        room.on(RoomEvent.ActiveSpeakersChanged, () => syncParticipants());
        room.on(RoomEvent.TrackMuted, () => syncParticipants());
        room.on(RoomEvent.TrackUnmuted, () => syncParticipants());
        room.on(RoomEvent.LocalTrackPublished, () => {
          void attachMicProcessorIfPresent(room);
          syncParticipants();
        });
        room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
          if (pub.source === Track.Source.ScreenShare) {
            clearScreenEndedListener();
          }
          syncParticipants();
        });

        room.on(
          RoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            pub: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            if (track.kind === Track.Kind.Audio) {
              const isScreenAudio =
                pub.source === Track.Source.ScreenShareAudio;
              const streamKey = isScreenAudio
                ? `${participant.identity}:screen_audio`
                : `${participant.identity}:mic`;
              const volume = getVolumeForStreamKey(streamKey);
              remoteAudioController.attach(
                streamKey,
                track,
                volume,
                get().isDeafened,
              );
            }
            syncParticipants();
          },
        );

        room.on(
          RoomEvent.TrackUnsubscribed,
          (
            track: RemoteTrack,
            pub: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            if (track.kind === Track.Kind.Audio) {
              const isScreenAudio =
                pub.source === Track.Source.ScreenShareAudio;
              const streamKey = isScreenAudio
                ? `${participant.identity}:screen_audio`
                : `${participant.identity}:mic`;
              remoteAudioController.detach(streamKey);
            }
            syncParticipants();
          },
        );

        room.on(RoomEvent.Disconnected, () => {
          if (activeRoom !== room) return;
          clearPttReleaseTimer();
          stopPingPolling();
          clearScreenEndedListener();
          activeRoom = null;
          remoteAudioController.cleanupAll();
          wsClient.send({ type: "voice_leave" });
          set({
            connectionState: "disconnected",
            activeServerId: null,
            activeChannelId: null,
            activeChannelName: null,
            participants: [],
            videoTracks: [],
            isScreenSharing: false,
            isCameraOn: false,
            spotlightTrackKey: null,
            showVoiceStage: false,
            serverMuted: false,
            serverDeafened: false,
            canSpeak: true,
            canStream: true,
            canUseSoundboard: true,
            isPttActive: false,
            voicePingMs: null,
          });
        });

        await room.connect(livekitUrl, lkToken, { autoSubscribe: true });

        if (activeRoom !== room || joinSeq !== activeJoinSeq) {
          room.removeAllListeners();
          await room.disconnect();
          return;
        }

        const { isDeafened } = get();
        const micMode = useSettingsStore.getState().inputMode;
        const serverMuted = Boolean(options?.serverMuted);
        const serverDeafened = Boolean(options?.serverDeafened);
        const canSpeak = options?.canSpeak !== false;
        const canStream = options?.canStream !== false;
        const canUseSoundboard = options?.canUseSoundboard !== false;
        const effectiveDeafened = serverDeafened || isDeafened;
        const shouldEnableMic =
          micMode === "voice_activity" &&
          !effectiveDeafened &&
          !serverMuted &&
          canSpeak;

        if (effectiveDeafened) {
          remoteAudioController.setDeafenedAll(true, getVolumeForStreamKey);
        }

        const finalMuted = !shouldEnableMic;
        set({
          connectionState: "connected",
          isMuted: finalMuted,
          isDeafened: effectiveDeafened,
          serverMuted,
          serverDeafened,
          canSpeak,
          canStream,
          canUseSoundboard,
          isPttActive: false,
        });
        syncParticipants();
        wsClient.send({
          type: "voice_join",
          channel_id: channel.id,
          muted: finalMuted,
          deafened: effectiveDeafened,
        });
        if (settings.voiceSoundsEnabled) {
          playVoiceCue("join");
        }

        // Open hardware microphone asynchronously in background so incoming audio plays immediately
        if (shouldEnableMic) {
          void (async () => {
            try {
              await room.localParticipant.setMicrophoneEnabled(true);
              if (activeRoom !== room || joinSeq !== activeJoinSeq) return;
              await attachMicProcessorIfPresent(room);
              syncParticipants();
            } catch (micErr) {
              console.warn("Could not initialize microphone:", micErr);
              if (activeRoom === room && joinSeq === activeJoinSeq) {
                set({ isMuted: true });
                syncParticipants();
                notifyWsVoiceStateChange(true, get().isDeafened);
              }
            }
          })();
        }

        stopPingPolling();
        void readRoomPingMs(room).then((ms) => {
          if (activeRoom === room && ms !== null) {
            set({ voicePingMs: ms });
          }
        });
        pingPollTimer = window.setInterval(() => {
          if (activeRoom !== room) return;
          void readRoomPingMs(room).then((ms) => {
            if (activeRoom !== room || ms === null) return;
            const prev = get().voicePingMs;
            if (prev === null || Math.abs(ms - prev) >= 5) {
              set({ voicePingMs: ms });
            }
          });
        }, 4000);
      } catch (err) {
        console.error("[Voice] LiveKit connection failed:", {
          channelId: channel.id,
          channelName: channel.name,
          url: livekitUrl,
          error: err,
        });

        const baseMessage = formatVietnameseError(
          err,
          "Không thể kết nối phòng Voice.",
        );
        let errorMessage = baseMessage;
        if (typeof err === "object" && err !== null) {
          const details: string[] = [];
          if (
            "statusCode" in err &&
            typeof (err as { statusCode?: unknown }).statusCode === "number"
          ) {
            details.push(
              `mã=${(err as { statusCode: number }).statusCode}`,
            );
          }
          if (
            "reason" in err &&
            typeof (err as { reason?: unknown }).reason === "string" &&
            (err as { reason: string }).reason.trim()
          ) {
            details.push(`chi tiết=${(err as { reason: string }).reason}`);
          }
          if (
            details.length > 0 &&
            err instanceof Error &&
            baseMessage === err.message
          ) {
            errorMessage = `${baseMessage} (${details.join(", ")})`;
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
          videoTracks: [],
          isScreenSharing: false,
          isCameraOn: false,
          spotlightTrackKey: null,
          showVoiceStage: false,
          serverMuted: false,
          serverDeafened: false,
          canSpeak: true,
          canStream: true,
          canUseSoundboard: true,
          isPttActive: false,
          voicePingMs: null,
          error: errorMessage,
        });
      }
    },

    disconnect: async () => {
      activeJoinSeq += 1;
      const wasConnected = get().connectionState !== "disconnected";
      await detachCurrentRoom();
      if (wasConnected) {
        wsClient.send({ type: "voice_leave" });
        if (useSettingsStore.getState().voiceSoundsEnabled) {
          playVoiceCue("leave");
        }
      }
      set({
        connectionState: "disconnected",
        activeServerId: null,
        activeChannelId: null,
        activeChannelName: null,
        participants: [],
        videoTracks: [],
        isScreenSharing: false,
        isCameraOn: false,
        spotlightTrackKey: null,
        showVoiceStage: false,
        serverMuted: false,
        serverDeafened: false,
        canSpeak: true,
        canStream: true,
        canUseSoundboard: true,
        isPttActive: false,
        voicePingMs: null,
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
      const nextCanStream =
        isOwner || hasPermission(channel!.my_permissions, PERM.STREAM_VIDEO);
      const nextCanUseSoundboard =
        isOwner || hasPermission(channel!.my_permissions, PERM.USE_SOUNDBOARD);

      if (!nextCanStream && (state.isScreenSharing || state.isCameraOn)) {
        if (state.isScreenSharing) {
          void get().stopScreenShare();
        }
        if (state.isCameraOn && activeRoom) {
          void activeRoom.localParticipant
            .setCameraEnabled(false)
            .catch(() => {});
        }
      }

      if (!nextCanSpeak && (state.canSpeak || !state.isMuted)) {
        clearPttReleaseTimer();
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(false);
          } catch (err) {
            console.warn("Failed to disable mic on SPEAK_VOICE revoke:", err);
          }
        }
        set({
          canSpeak: false,
          canStream: nextCanStream,
          canUseSoundboard: nextCanUseSoundboard,
          isMuted: true,
          isPttActive: false,
          error: "Bạn không còn quyền nói trong phòng Voice này.",
        });
        syncParticipants();
        notifyWsVoiceStateChange(true, state.isDeafened);
      } else if (
        nextCanSpeak !== state.canSpeak ||
        nextCanStream !== state.canStream ||
        nextCanUseSoundboard !== state.canUseSoundboard
      ) {
        set({
          canSpeak: nextCanSpeak,
          canStream: nextCanStream,
          canUseSoundboard: nextCanUseSoundboard,
        });
      }
    },

    applyServerVoiceModeration: async (token, server, payload) => {
      const state = get();
      if (state.connectionState === "disconnected" || !state.activeServerId) {
        return;
      }

      if (
        payload.move_to_channel_id &&
        server &&
        server.id === state.activeServerId
      ) {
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
      const nextMuted = nextServerMuted || nextDeafened ? true : state.isMuted;

      remoteAudioController.setDeafenedAll(nextDeafened, getVolumeForStreamKey);
      if (activeRoom && (nextServerMuted || nextDeafened)) {
        clearPttReleaseTimer();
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
      const micMode = useSettingsStore.getState().inputMode;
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
        remoteAudioController.setDeafenedAll(false, getVolumeForStreamKey);
        const canOpenMic = micMode === "voice_activity";
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(canOpenMic);
            if (canOpenMic) {
              await attachMicProcessorIfPresent(activeRoom);
            }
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
        if (useSettingsStore.getState().voiceSoundsEnabled) {
          playVoiceCue("unmute");
        }
        return;
      }

      if (micMode === "push_to_talk") {
        return;
      }

      const nextMuted = !state.isMuted;
      if (activeRoom) {
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(!nextMuted);
          if (!nextMuted) {
            await attachMicProcessorIfPresent(activeRoom);
          }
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
      if (useSettingsStore.getState().voiceSoundsEnabled) {
        playVoiceCue(nextMuted ? "mute" : "unmute");
      }
    },

    toggleDeafen: async () => {
      const state = get();
      const settings = useSettingsStore.getState();
      if (state.serverDeafened) {
        set({
          error: "Bạn đang bị Server Deafen bởi quản trị viên.",
        });
        return;
      }
      const nextDeafened = !state.isDeafened;
      remoteAudioController.setDeafenedAll(nextDeafened, getVolumeForStreamKey);

      if (nextDeafened) {
        clearPttReleaseTimer();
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
        if (settings.voiceSoundsEnabled) {
          playVoiceCue("mute");
        }
      } else {
        const shouldOpenMic =
          !state.serverMuted &&
          state.canSpeak &&
          settings.inputMode === "voice_activity" &&
          !state.wasMutedBeforeDeafen;
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(
              shouldOpenMic,
            );
            if (shouldOpenMic) {
              await attachMicProcessorIfPresent(activeRoom);
            }
          } catch (err) {
            console.warn("Failed to restore mic on undeafen:", err);
          }
        }
        set({
          isDeafened: false,
          isMuted: !shouldOpenMic,
        });
        notifyWsVoiceStateChange(!shouldOpenMic, false);
        if (settings.voiceSoundsEnabled) {
          playVoiceCue("unmute");
        }
      }
      syncParticipants();
    },

    setParticipantVolume: (identity, volume) => {
      const clamped = Math.max(0, Math.min(200, Math.round(volume)));
      useSettingsStore.getState().setUserVolume(identity, clamped);
      remoteAudioController.setVolume(
        `${identity}:mic`,
        clamped,
        get().isDeafened,
      );
      syncParticipants();
    },

    setStreamVolume: (participantId, volume) => {
      const clamped = Math.max(0, Math.min(200, Math.round(volume)));
      useSettingsStore.getState().setStreamVolume(participantId, clamped);
      remoteAudioController.setVolume(
        `${participantId}:screen_audio`,
        clamped,
        get().isDeafened,
      );
      set({ streamVolumes: useSettingsStore.getState().streamVolumes });
    },

    setMicMode: async (mode) => {
      useSettingsStore.getState().updateSettings({ inputMode: mode });
      clearPttReleaseTimer();
      ensureMicProcessorConfig();

      const state = get();
      if (mode === "push_to_talk") {
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(false);
          } catch (err) {
            console.warn("Failed to mute mic for PTT:", err);
          }
        }
        set({ isMuted: true, isPttActive: false });
        notifyWsVoiceStateChange(true, state.isDeafened);
      } else {
        const shouldOpenMic =
          !state.isDeafened && !state.serverMuted && state.canSpeak;
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(
              shouldOpenMic,
            );
            if (shouldOpenMic) {
              await attachMicProcessorIfPresent(activeRoom);
            }
          } catch (err) {
            console.warn("Failed to enable mic for Voice Activity:", err);
          }
        }
        set({
          isMuted: !shouldOpenMic,
          isPttActive: false,
        });
        notifyWsVoiceStateChange(!shouldOpenMic, state.isDeafened);
      }
      syncParticipants();
    },

    setPttActive: async (active) => {
      const state = get();
      const settings = useSettingsStore.getState();

      if (
        settings.inputMode !== "push_to_talk" ||
        state.connectionState !== "connected" ||
        state.isDeafened ||
        state.serverMuted ||
        state.serverDeafened ||
        !state.canSpeak ||
        !activeRoom
      ) {
        clearPttReleaseTimer();
        if (state.isPttActive) {
          set({ isPttActive: false });
        }
        return;
      }

      if (active) {
        clearPttReleaseTimer();
        if (state.isPttActive) return;

        if (settings.voiceSoundsEnabled && settings.pttSoundEnabled) {
          playPttBeep(true);
        }
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(true);
          await attachMicProcessorIfPresent(activeRoom);
          set({ isPttActive: true, isMuted: false });
          syncParticipants();
          notifyWsVoiceStateChange(false, state.isDeafened);
        } catch (err) {
          console.warn("Failed to enable PTT microphone:", err);
        }
      } else {
        if (!state.isPttActive && pttReleaseTimer === null) return;
        clearPttReleaseTimer();
        pttReleaseTimer = window.setTimeout(() => {
          pttReleaseTimer = null;
          const latestState = get();
          const latestSettings = useSettingsStore.getState();
          if (
            !activeRoom ||
            latestState.connectionState !== "connected" ||
            latestSettings.inputMode !== "push_to_talk"
          ) {
            return;
          }
          if (
            latestSettings.voiceSoundsEnabled &&
            latestSettings.pttSoundEnabled
          ) {
            playPttBeep(false);
          }
          void activeRoom.localParticipant
            .setMicrophoneEnabled(false)
            .then(() => {
              set({ isPttActive: false, isMuted: true });
              syncParticipants();
              notifyWsVoiceStateChange(true, get().isDeafened);
            })
            .catch((err) => {
              console.warn("Failed to release PTT microphone:", err);
            });
        }, 180);
      }
    },

    startScreenShare: async (options) => {
      if (!activeRoom || get().connectionState !== "connected") return;
      const state = get();
      if (!state.canStream || state.serverMuted) {
        set({
          error: "Bạn không có quyền chia sẻ màn hình trong kênh Voice này.",
        });
        return;
      }

      const quality = options?.quality ?? state.screenShareQuality;
      const shareAudio = options?.audio ?? state.screenShareAudio;
      const preset = SCREEN_SHARE_PRESETS[quality];

      set({
        screenShareQuality: quality,
        screenShareAudio: shareAudio,
      });

      try {
        clearScreenEndedListener();
        const pub = await activeRoom.localParticipant.setScreenShareEnabled(
          true,
          {
            audio: shareAudio,
            systemAudio: shareAudio ? "include" : "exclude",
            resolution: {
              width: preset.width,
              height: preset.height,
              frameRate: preset.frameRate,
            },
            contentHint: preset.contentHint,
          },
          {
            screenShareEncoding: {
              maxBitrate: preset.maxBitrate,
              maxFramerate: preset.frameRate,
            },
            simulcast: false,
            degradationPreference: preset.degradationPreference,
          },
        );

        const mediaTrack = pub?.track?.mediaStreamTrack;
        if (mediaTrack) {
          void mediaTrack
            .applyConstraints({
              width: { ideal: preset.width },
              height: { ideal: preset.height },
              frameRate: {
                ideal: preset.frameRate,
                max: preset.frameRate,
              },
            })
            .catch(() => {});
          const onEnded = () => {
            void get().stopScreenShare();
          };
          mediaTrack.addEventListener("ended", onEnded, { once: true });
          screenTrackEndedCleanup = () => {
            mediaTrack.removeEventListener("ended", onEnded);
          };
        }

        set({ showVoiceStage: true });
        syncParticipants();
      } catch (err) {
        if (isUserCancelledCaptureError(err)) {
          // User closed or cancelled screen picker — ignore quietly
          return;
        }
        set({
          error: formatVietnameseError(
            err,
            "Không thể bắt đầu chia sẻ màn hình.",
          ),
        });
      }
    },

    stopScreenShare: async () => {
      clearScreenEndedListener();
      if (!activeRoom) {
        set({ isScreenSharing: false });
        return;
      }
      try {
        await activeRoom.localParticipant.setScreenShareEnabled(false);
      } catch (err) {
        console.warn("Error stopping screen share:", err);
      }
      syncParticipants();
    },

    toggleCamera: async () => {
      if (!activeRoom || get().connectionState !== "connected") return;
      const state = get();
      const nextEnabled = !state.isCameraOn;

      if (nextEnabled && (!state.canStream || state.serverMuted)) {
        set({
          error: "Bạn không có quyền phát camera trong kênh Voice này.",
        });
        return;
      }

      const settings = useSettingsStore.getState();
      try {
        await activeRoom.localParticipant.setCameraEnabled(
          nextEnabled,
          nextEnabled
            ? {
                ...(settings.videoInputId
                  ? { deviceId: settings.videoInputId }
                  : {}),
                resolution:
                  settings.cameraQuality === "1080p30"
                    ? { width: 1920, height: 1080, frameRate: 30 }
                    : { width: 1280, height: 720, frameRate: 30 },
              }
            : undefined,
        );
        if (nextEnabled) {
          set({ showVoiceStage: true });
        }
        syncParticipants();
      } catch (err) {
        if (isUserCancelledCaptureError(err)) {
          return;
        }
        set({
          error: formatVietnameseError(err, "Không thể bật/tắt Camera."),
        });
      }
    },

    setScreenShareQuality: (quality) => set({ screenShareQuality: quality }),
    setScreenShareAudio: (enabled) => set({ screenShareAudio: enabled }),
    setSpotlightTrackKey: (key) => set({ spotlightTrackKey: key }),
    setShowVoiceStage: (show) => set({ showVoiceStage: show }),

    applyAudioDeviceChanges: async () => {
      const settings = useSettingsStore.getState();
      remoteAudioController.setMasterVolume(settings.masterOutputVolume);
      await remoteAudioController.setOutputDevice(settings.audioOutputId);
      if (!activeRoom) return;

      try {
        if (settings.audioInputId) {
          await activeRoom.switchActiveDevice(
            "audioinput",
            settings.audioInputId,
          );
        }
        if (settings.audioOutputId) {
          await activeRoom.switchActiveDevice(
            "audiooutput",
            settings.audioOutputId,
          );
        }
        await attachMicProcessorIfPresent(activeRoom);
      } catch (err) {
        console.warn("Failed to switch active audio device:", err);
      }
    },

    applyVideoDeviceChange: async () => {
      if (!activeRoom) return;
      const settings = useSettingsStore.getState();
      try {
        if (settings.videoInputId) {
          await activeRoom.switchActiveDevice(
            "videoinput",
            settings.videoInputId,
          );
        }
      } catch (err) {
        console.warn("Failed to switch active video device:", err);
      }
    },

    applyMicProcessingSettings: async () => {
      ensureMicProcessorConfig();
      if (!activeRoom) return;

      const settings = useSettingsStore.getState();
      remoteAudioController.setMasterVolume(settings.masterOutputVolume);
      const pub = activeRoom.localParticipant.getTrackPublication(
        Track.Source.Microphone,
      );
      const track = pub?.track;
      if (track instanceof LocalAudioTrack) {
        try {
          await track.restartTrack({
            ...(settings.audioInputId ? { deviceId: settings.audioInputId } : {}),
            noiseSuppression: true,
            echoCancellation: true,
            autoGainControl: true,
          });
          await attachMicProcessorIfPresent(activeRoom);
        } catch (err) {
          console.warn("Failed to apply mic processing constraints:", err);
        }
      }
    },

    prewarmLiveKit: (url) => {
      const trimmed = url?.trim();
      if (!trimmed || prewarmedUrl === trimmed) return;
      prewarmedUrl = trimmed;
      if (!prewarmRoom) {
        prewarmRoom = new Room({ adaptiveStream: true, dynacast: true });
      }
      void prewarmRoom.prepareConnection(trimmed).catch(() => {
        if (prewarmedUrl === trimmed) {
          prewarmedUrl = null;
        }
      });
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
