import {
  AudioPresets,
  LocalAudioTrack,
  LocalVideoTrack,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  TrackPublication,
  VideoQuality,
  VideoTrack,
  type AudioCaptureOptions,
  type TrackPublishDefaults,
} from "livekit-client";
import { create } from "zustand";
import { api } from "../lib/api";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";
import {
  isMobileBrowser,
  RemoteAudioController,
  ZephordMicProcessor,
} from "../lib/audioPipeline";
import { formatVietnameseError } from "../lib/errorMessages";
import { hasPermission, PERM } from "../lib/permissions";
import {
  playPttBeep,
  playSoundboardAudio,
  setSoundboardOutputDevice,
} from "../lib/sound";
import {
  playDeafenToggle,
  playMuteToggle,
  playPeerVoiceJoin,
  playPeerVoiceLeave,
  playVoiceJoin,
  playVoiceLeave,
} from "../lib/uiSounds";
import {
  startProcessLoopbackAudio,
  type ProcessLoopbackAudioSession,
} from "../lib/processLoopbackAudio";
import {
  checkProcessLoopbackSupport,
  hideScreenShareBar,
  isTauriRuntime,
  isTauriWindows,
  listenTauri,
  startNativeScreenShare as invokeStartNativeScreenShare,
  stopNativeScreenShare as invokeStopNativeScreenShare,
  stopProcessLoopbackCapture,
  TAURI_EVENTS,
} from "../lib/tauriBridge";
import { wsClient } from "../lib/ws";
import type {
  CaptureSource,
  Channel,
  MicMode,
  NativeScreenStats,
  ScreenShareQuality,
  ServerWithChannels,
  VoiceParticipantState,
  VoiceVideoSource,
} from "../types/api";
import { useDmCallStore } from "./useDmCallStore";
import { useGamingModeStore } from "./gamingModeStore";
import { useSettingsStore } from "./settingsStore";

export interface VoiceVideoTrackItem {
  key: string;
  participantId: string;
  publisherIdentity: string;
  participantName: string;
  isLocal: boolean;
  source: VoiceVideoSource;
  track: VideoTrack | null;
  trackSid: string | null;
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
    degradationPreference: "maintain-resolution" | "maintain-framerate";
  }
> = {
  "720p60": {
    width: 1280,
    height: 720,
    frameRate: 60,
    maxBitrate: 3_200_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  "1080p30": {
    width: 1920,
    height: 1080,
    frameRate: 30,
    maxBitrate: 3_500_000,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
  "1080p60": {
    width: 1920,
    height: 1080,
    frameRate: 60,
    maxBitrate: 5_500_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  "1080p120": {
    width: 1920,
    height: 1080,
    frameRate: 120,
    maxBitrate: 8_500_000,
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
let localSpeakingListener: ((speaking: boolean) => void) | null = null;
let pttReleaseTimer: number | null = null;
let pingPollTimer: number | null = null;
let pingWarmTimer: number | null = null;
let pingPowerUnsubscribe: (() => void) | null = null;
let hideShareBarTimer: number | null = null;
let screenTrackEndedCleanup: (() => void) | null = null;
let activeProcessLoopback: ProcessLoopbackAudioSession | null = null;
let activeProcessLoopbackTrack: MediaStreamTrack | null = null;
let streamNoticeTimer: number | null = null;
let streamVisibilityCleanup: (() => void) | null = null;
let nativeAudioWarningUnlisten: (() => void) | null = null;
let nativeAudioWarningSeq = 0;
const pendingScreenGraceTimers = new Map<string, number>();
const SCREEN_SWITCH_GRACE_MS = 3800;

const SCREEN_TOKEN_TTL_MS = 30 * 60 * 1000;
let cachedScreenToken: {
  channelId: string;
  url: string;
  token: string;
  fetchedAt: number;
} | null = null;
let pendingScreenTokenFetch: {
  channelId: string;
  promise: Promise<{ token: string; url: string }>;
} | null = null;

const MAX_WATCHED_STREAMS = 4;
const MAX_WATCHED_STREAMS_TOAST =
  "Chỉ có thể xem tối đa 4 luồng phát trực tiếp cùng lúc để giữ mượt mà.";

export type StreamLayoutMode = "grid" | "spotlight";

export interface StreamAudioSettings {
  muted: boolean;
  volume: number;
}

export { MAX_WATCHED_STREAMS };

function normalizeStreamKey(streamId: string): string {
  const trimmed = streamId.trim();
  if (!trimmed) return trimmed;
  const sepIndex = trimmed.lastIndexOf(":");
  if (sepIndex > 0) {
    const rawPid = trimmed.slice(0, sepIndex);
    const source = trimmed.slice(sepIndex + 1);
    const ownerId = rawPid.endsWith("__screen")
      ? rawPid.slice(0, -"__screen".length)
      : rawPid;
    return `${ownerId}:${source}`;
  }
  const ownerId = trimmed.endsWith("__screen")
    ? trimmed.slice(0, -"__screen".length)
    : trimmed;
  return `${ownerId}:screen_share`;
}

function extractOwnerIdFromStreamKey(streamKey: string): string {
  const normalized = normalizeStreamKey(streamKey);
  const sepIndex = normalized.lastIndexOf(":");
  return sepIndex > 0 ? normalized.slice(0, sepIndex) : normalized;
}

function buildWatchedKeyMap(
  watchedStreamIds: string[],
): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const id of watchedStreamIds) {
    map[id] = true;
  }
  return map;
}

function isScreenSharePublication(
  pub: TrackPublication,
  isScreenPublisher: boolean,
  participantIdentity: string,
): boolean {
  if (pub.source === Track.Source.Microphone) return false;
  return (
    pub.source === Track.Source.ScreenShare ||
    pub.source === Track.Source.ScreenShareAudio ||
    isScreenPublisher ||
    participantIdentity.endsWith("__screen")
  );
}

function isStreamIdWatched(
  watchedSet: Set<string>,
  ownerId: string,
  participantIdentity: string,
): boolean {
  return (
    watchedSet.has(`${ownerId}:screen_share`) ||
    watchedSet.has(ownerId) ||
    watchedSet.has(participantIdentity)
  );
}

function shouldPauseWatchedVideoForGaming(): boolean {
  return (
    typeof document !== "undefined" &&
    document.hidden &&
    useGamingModeStore.getState().isActive
  );
}

export function syncStreamSubscriptions(
  room: Room,
  watchedStreamIds: string[],
): void {
  const watchedSet = new Set<string>();
  for (const rawId of watchedStreamIds) {
    const normalized = normalizeStreamKey(rawId);
    watchedSet.add(rawId);
    watchedSet.add(normalized);
  }
  const localId = room.localParticipant?.identity ?? "";
  const pauseVideoForGaming = shouldPauseWatchedVideoForGaming();

  for (const remote of room.remoteParticipants.values()) {
    const { ownerId, isScreenPublisher } = resolvePublisherOwner(room, remote);
    const isSelfScreen = Boolean(localId) && ownerId === localId;
    const isWatched = isStreamIdWatched(watchedSet, ownerId, remote.identity);

    for (const pub of remote.trackPublications.values()) {
      if (!(pub instanceof RemoteTrackPublication)) continue;
      // Never touch microphone voice tracks
      if (pub.source === Track.Source.Microphone) continue;
      if (!isScreenSharePublication(pub, isScreenPublisher, remote.identity)) {
        continue;
      }

      const isAudioPub =
        pub.kind === Track.Kind.Audio ||
        pub.source === Track.Source.ScreenShareAudio;

      // Never subscribe to our own screen-share audio to prevent echo
      if (isSelfScreen && isAudioPub) {
        if (pub.isSubscribed) {
          pub.setSubscribed(false);
        }
        remoteAudioController.detach(`${ownerId}:screen_audio`);
        continue;
      }

      if (isWatched) {
        if (!pub.isSubscribed) {
          pub.setSubscribed(true);
        }
        if (pub.kind === Track.Kind.Video) {
          pub.setVideoQuality(VideoQuality.HIGH);
          pub.setEnabled(!pauseVideoForGaming);
        }
      } else {
        if (pub.isSubscribed) {
          pub.setSubscribed(false);
        }
        if (isAudioPub) {
          remoteAudioController.detach(`${ownerId}:screen_audio`);
        }
      }
    }
  }
}

function syncWatchedScreenVideoEnabled(
  room: Room,
  watchedStreamIds: string[],
): void {
  const watchedSet = new Set<string>();
  for (const rawId of watchedStreamIds) {
    watchedSet.add(rawId);
    watchedSet.add(normalizeStreamKey(rawId));
  }
  const shouldEnable = !shouldPauseWatchedVideoForGaming();

  for (const remote of room.remoteParticipants.values()) {
    const { ownerId, isScreenPublisher } = resolvePublisherOwner(room, remote);
    if (!isStreamIdWatched(watchedSet, ownerId, remote.identity)) continue;

    for (const pub of remote.videoTrackPublications.values()) {
      if (!(pub instanceof RemoteTrackPublication)) continue;
      if (!isScreenSharePublication(pub, isScreenPublisher, remote.identity)) {
        continue;
      }
      if (pub.isSubscribed) {
        pub.setEnabled(shouldEnable);
      }
    }
  }
}

const remoteAudioController = new RemoteAudioController();

function clearScreenTokenCache(): void {
  cachedScreenToken = null;
  pendingScreenTokenFetch = null;
}

function clearStreamVisibilityListener(): void {
  if (streamVisibilityCleanup) {
    streamVisibilityCleanup();
    streamVisibilityCleanup = null;
  }
}

function cleanupNativeAudioWarningListener(): void {
  nativeAudioWarningSeq += 1;
  if (nativeAudioWarningUnlisten) {
    nativeAudioWarningUnlisten();
    nativeAudioWarningUnlisten = null;
  }
}

function clearStreamNoticeTimer(): void {
  if (streamNoticeTimer !== null) {
    window.clearTimeout(streamNoticeTimer);
    streamNoticeTimer = null;
  }
}

function findRemotePublishersForStream(
  room: Room,
  participantId: string,
): RemoteParticipant[] {
  const screenIdentity = `${participantId}__screen`;
  const candidates: RemoteParticipant[] = [];
  for (const remote of room.remoteParticipants.values()) {
    const { ownerId } = resolvePublisherOwner(room, remote);
    if (
      ownerId === participantId ||
      remote.identity === participantId ||
      remote.identity === screenIdentity
    ) {
      candidates.push(remote);
    }
  }
  return candidates;
}

function findScreenVideoPublication(
  participant: Participant,
  isScreenPublisher: boolean,
): TrackPublication | undefined {
  const screenPub = participant.getTrackPublication(Track.Source.ScreenShare);
  if (
    screenPub &&
    !screenPub.isMuted &&
    (screenPub.track || screenPub.trackSid)
  ) {
    return screenPub;
  }
  if (isScreenPublisher) {
    const camPub = participant.getTrackPublication(Track.Source.Camera);
    if (camPub && !camPub.isMuted && (camPub.track || camPub.trackSid)) {
      return camPub;
    }
    for (const pub of participant.videoTrackPublications.values()) {
      if (!pub.isMuted && (pub.track || pub.trackSid)) {
        return pub;
      }
    }
    return undefined;
  }
  for (const pub of participant.videoTrackPublications.values()) {
    if (
      pub.source !== Track.Source.Camera &&
      !pub.isMuted &&
      (pub.track || pub.trackSid)
    ) {
      return pub;
    }
  }
  return undefined;
}

function findScreenAudioPublication(
  participant: Participant,
  isScreenPublisher: boolean,
): TrackPublication | undefined {
  const screenAudioPub = participant.getTrackPublication(
    Track.Source.ScreenShareAudio,
  );
  if (screenAudioPub && (screenAudioPub.track || screenAudioPub.trackSid)) {
    return screenAudioPub;
  }
  if (isScreenPublisher) {
    for (const pub of participant.audioTrackPublications.values()) {
      if (pub.track || pub.trackSid) {
        return pub;
      }
    }
  }
  return undefined;
}

function subscribeRemoteStream(
  room: Room,
  streamKey: string,
  includeAudio: boolean,
): void {
  const sepIndex = streamKey.lastIndexOf(":");
  if (sepIndex <= 0) return;
  const participantId = streamKey.slice(0, sepIndex);
  const source = streamKey.slice(sepIndex + 1);
  const candidates = findRemotePublishersForStream(room, participantId);
  if (candidates.length === 0) return;

  for (const remote of candidates) {
    const { isScreenPublisher } = resolvePublisherOwner(room, remote);
    if (source === "screen_share") {
      const videoPub = findScreenVideoPublication(remote, isScreenPublisher);
      if (videoPub instanceof RemoteTrackPublication) {
        videoPub.setSubscribed(true);
        videoPub.setVideoQuality(VideoQuality.HIGH);
      }
      if (includeAudio && participantId !== room.localParticipant.identity) {
        const audioPub = findScreenAudioPublication(remote, isScreenPublisher);
        if (audioPub instanceof RemoteTrackPublication) {
          audioPub.setSubscribed(true);
        }
      }
    } else if (source === "camera" && !isScreenPublisher) {
      const camPub = remote.getTrackPublication(Track.Source.Camera);
      if (camPub instanceof RemoteTrackPublication) {
        camPub.setSubscribed(true);
        camPub.setVideoQuality(VideoQuality.HIGH);
      }
    }
  }
}

function clearPttReleaseTimer(): void {
  if (pttReleaseTimer !== null) {
    window.clearTimeout(pttReleaseTimer);
    pttReleaseTimer = null;
  }
}

function stopPingPolling(): void {
  if (pingPowerUnsubscribe) {
    pingPowerUnsubscribe();
    pingPowerUnsubscribe = null;
  }
  if (pingWarmTimer !== null) {
    window.clearTimeout(pingWarmTimer);
    pingWarmTimer = null;
  }
  if (pingPollTimer !== null) {
    window.clearTimeout(pingPollTimer);
    pingPollTimer = null;
  }
}

function stopHideShareBarLoop(): void {
  if (hideShareBarTimer !== null) {
    window.clearInterval(hideShareBarTimer);
    hideShareBarTimer = null;
  }
}

function clearScreenEndedListener(): void {
  if (screenTrackEndedCleanup) {
    screenTrackEndedCleanup();
    screenTrackEndedCleanup = null;
  }
}

async function cleanupProcessLoopbackAudio(
  room: Room | null = activeRoom,
  forceStopIpc = false,
): Promise<void> {
  const session = activeProcessLoopback;
  const publishedTrack = activeProcessLoopbackTrack;
  activeProcessLoopback = null;
  activeProcessLoopbackTrack = null;

  if (session) {
    await session.stop();
  } else if (forceStopIpc && isTauriWindows()) {
    await stopProcessLoopbackCapture();
  }

  if (room && publishedTrack) {
    try {
      const pub = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShareAudio,
      );
      if (pub?.track && pub.track.mediaStreamTrack === publishedTrack) {
        await room.localParticipant.unpublishTrack(pub.track, true);
      } else {
        await room.localParticipant.unpublishTrack(publishedTrack, true);
      }
    } catch {
      // Ignore if room already closed or track already unpublished
    }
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

function normalizeStreamVolumePercent(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 100;
  if (!Number.isInteger(raw) && raw > 0 && raw <= 2) {
    return Math.max(0, Math.min(200, Math.round(raw * 100)));
  }
  return Math.max(0, Math.min(200, Math.round(raw)));
}

function getVolumeForStreamKey(streamKey: string): number {
  const settings = useSettingsStore.getState();
  if (streamKey.endsWith(":screen_audio")) {
    const pid = streamKey.slice(0, -":screen_audio".length);
    const streamId = `${pid}:screen_share`;
    const audioState = useVoiceStore.getState().streamAudioById[streamId];
    if (audioState) {
      if (audioState.muted) return 0;
      return Math.max(0, Math.min(200, Math.round(audioState.volume * 100)));
    }
    return normalizeStreamVolumePercent(settings.streamVolumes[pid]);
  }
  if (streamKey.endsWith(":mic")) {
    const pid = streamKey.slice(0, -":mic".length);
    if (settings.localMutedUsers[pid]) return 0;
    return settings.userVolumes[pid] ?? 100;
  }
  return 100;
}

const LIVEKIT_REGION_NAMES: Array<[RegExp, string]> = [
  [/^(sin|sg|sgp|singapore|ap-southeast-1)\b/i, "Singapore"],
  [/^(hkg|hong[-_]?kong)\b/i, "Hong Kong"],
  [/^(tyo|nrt|tokyo|ap-northeast-1)\b/i, "Tokyo"],
  [/^(icn|seoul|ap-northeast-2)\b/i, "Seoul"],
  [/^(syd|sydney|ap-southeast-2)\b/i, "Sydney"],
  [/^(bom|mumbai|ap-south-1)\b/i, "Mumbai"],
  [/^(fra|frankfurt|eu-central-1)\b/i, "Frankfurt"],
  [/^(lon|lhr|london|eu-west-2)\b/i, "London"],
  [/^(ams|amsterdam)\b/i, "Amsterdam"],
  [/^(iad|ashburn|us-east)/i, "Mỹ (Đông)"],
  [/^(sjc|lax|sea|us-west)/i, "Mỹ (Tây)"],
  [/^(ord|dfw|us-central)/i, "Mỹ (Trung)"],
];

function formatVoiceRegion(room: Room, fallbackUrl: string): string | null {
  const internalRoom = room as unknown as {
    serverInfo?: { region?: string; nodeId?: string };
    regionUrl?: string;
    engine?: { url?: string };
  };

  const rawRegion = internalRoom.serverInfo?.region?.trim();
  if (rawRegion) {
    for (const [pattern, friendlyName] of LIVEKIT_REGION_NAMES) {
      if (pattern.test(rawRegion)) {
        return friendlyName;
      }
    }
    return rawRegion;
  }

  const candidateUrl =
    internalRoom.regionUrl?.trim() ||
    internalRoom.engine?.url?.trim() ||
    fallbackUrl.trim();
  if (candidateUrl) {
    try {
      const normalized = candidateUrl.replace(/^wss?:\/\//i, "https://");
      const hostname = new URL(normalized).hostname;
      if (hostname) {
        const firstSegment = hostname.split(".")[0] ?? "";
        for (const [pattern, friendlyName] of LIVEKIT_REGION_NAMES) {
          if (pattern.test(firstSegment)) {
            return `${friendlyName} (${hostname})`;
          }
        }
        return hostname;
      }
    } catch {
      // Ignore malformed URL
    }
  }

  return null;
}

interface WebRtcMetrics {
  pingMs: number | null;
  transportType: string | null;
}

interface IceCandidateLike {
  candidateType?: string;
  protocol?: string;
}

async function readRoomWebRtcMetrics(room: Room): Promise<WebRtcMetrics> {
  try {
    const engine = (
      room as unknown as {
        engine?: {
          pcManager?: {
            publisher?: { getStats?: () => Promise<RTCStatsReport> | undefined };
            subscriber?: { getStats?: () => Promise<RTCStatsReport> | undefined };
          };
        };
      }
    ).engine;

    const transports = [engine?.pcManager?.publisher, engine?.pcManager?.subscriber];

    for (const transport of transports) {
      if (!transport || typeof transport.getStats !== "function") continue;
      const stats = await transport.getStats();
      if (!stats) continue;

      const selectedPairIds = new Set<string>();
      for (const report of stats.values()) {
        if (report.type === "transport") {
          const selectedId = (report as { selectedCandidatePairId?: string })
            .selectedCandidatePairId;
          if (selectedId) {
            selectedPairIds.add(selectedId);
          }
        }
      }

      for (const report of stats.values()) {
        if (report.type !== "candidate-pair") continue;
        const pair = report as RTCIceCandidatePairStats & {
          nominated?: boolean;
          localCandidateId?: string;
          remoteCandidateId?: string;
        };
        if (pair.state !== "succeeded") continue;
        if (!pair.nominated && !selectedPairIds.has(pair.id)) continue;

        let transportType: string | null = null;
        const localCandidate = pair.localCandidateId
          ? (stats.get(pair.localCandidateId) as IceCandidateLike | undefined)
          : undefined;
        const remoteCandidate = pair.remoteCandidateId
          ? (stats.get(pair.remoteCandidateId) as IceCandidateLike | undefined)
          : undefined;

        if (
          localCandidate?.candidateType === "relay" ||
          remoteCandidate?.candidateType === "relay"
        ) {
          transportType = "Relay/TURN";
        } else if (localCandidate?.protocol?.toLowerCase() === "tcp") {
          transportType = "TCP trực tiếp";
        } else if (localCandidate || remoteCandidate) {
          transportType = "UDP trực tiếp";
        }

        if (
          typeof pair.currentRoundTripTime === "number" &&
          pair.currentRoundTripTime >= 0
        ) {
          return {
            pingMs: Math.round(pair.currentRoundTripTime * 1000),
            transportType,
          };
        }
      }

      for (const report of stats.values()) {
        if (report.type === "remote-inbound-rtp") {
          const rttSec = (report as { roundTripTime?: number }).roundTripTime;
          if (typeof rttSec === "number" && rttSec >= 0) {
            return {
              pingMs: Math.round(rttSec * 1000),
              transportType: null,
            };
          }
        }
      }
    }
  } catch {
    // Ignore stats errors during disconnect/reconnect
  }
  return { pingMs: null, transportType: null };
}

function isParticipantMuted(participant: Participant): boolean {
  const audioPub = participant.getTrackPublication(Track.Source.Microphone);
  if (!audioPub) return true;
  return audioPub.isMuted;
}

function parseParticipantMetadata(
  raw: string | undefined,
): { isScreenPublisher?: boolean; ownerUserId?: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as { isScreenPublisher?: boolean; ownerUserId?: string };
    }
  } catch {
    // Ignore non-JSON metadata
  }
  return null;
}

function resolvePublisherOwner(
  room: Room,
  participant: Participant,
): {
  ownerId: string;
  isScreenPublisher: boolean;
  ownerName: string;
} {
  const meta = parseParticipantMetadata(participant.metadata);
  const endsWithSuffix = participant.identity.endsWith("__screen");
  const isScreenPublisher =
    endsWithSuffix || meta?.isScreenPublisher === true;

  const ownerId = isScreenPublisher
    ? (typeof meta?.ownerUserId === "string" && meta.ownerUserId.trim()
        ? meta.ownerUserId.trim()
        : participant.identity.replace(/__screen$/, ""))
    : participant.identity;

  let ownerName = participant.name || ownerId;
  if (isScreenPublisher) {
    if (room.localParticipant?.identity === ownerId) {
      ownerName = room.localParticipant.name || ownerName;
    } else {
      const ownerRemote = room.remoteParticipants.get(ownerId);
      if (ownerRemote?.name) {
        ownerName = ownerRemote.name;
      }
    }
  }

  return { ownerId, isScreenPublisher, ownerName };
}

function isParticipantScreenSharing(
  participant: Participant,
  isScreenPublisher = false,
): boolean {
  return Boolean(findScreenVideoPublication(participant, isScreenPublisher));
}

function isParticipantCameraOn(
  participant: Participant,
  isScreenPublisher = false,
): boolean {
  if (isScreenPublisher) return false;
  const pub = participant.getTrackPublication(Track.Source.Camera);
  return Boolean(pub && !pub.isMuted && (pub.track || pub.trackSid));
}

function buildParticipantList(
  room: Room,
  volumes: Record<string, number>,
  localMutedOverride?: boolean,
  localSpeakingOverride?: boolean,
): VoiceParticipantState[] {
  const list: VoiceParticipantState[] = [];
  const screenPublisherOwners = new Set<string>();

  if (room.localParticipant) {
    const resolved = resolvePublisherOwner(room, room.localParticipant);
    if (
      resolved.isScreenPublisher &&
      isParticipantScreenSharing(room.localParticipant, true)
    ) {
      screenPublisherOwners.add(resolved.ownerId);
    }
  }
  for (const remote of room.remoteParticipants.values()) {
    const resolved = resolvePublisherOwner(room, remote);
    if (
      resolved.isScreenPublisher &&
      isParticipantScreenSharing(remote, true)
    ) {
      screenPublisherOwners.add(resolved.ownerId);
    }
  }

  const local = room.localParticipant;
  if (local && local.identity) {
    const resolved = resolvePublisherOwner(room, local);
    if (!resolved.isScreenPublisher) {
      const effectiveMuted = localMutedOverride ?? isParticipantMuted(local);
      list.push({
        identity: local.identity,
        name: local.name || local.identity,
        isLocal: true,
        isSpeaking:
          !effectiveMuted &&
          (Boolean(localSpeakingOverride) || local.isSpeaking),
        isMuted: effectiveMuted,
        isScreenSharing:
          isParticipantScreenSharing(local, false) ||
          screenPublisherOwners.has(local.identity),
        isCameraOn: isParticipantCameraOn(local, false),
        volume: 100,
      });
    }
  }

  for (const remote of room.remoteParticipants.values()) {
    const resolved = resolvePublisherOwner(room, remote);
    if (resolved.isScreenPublisher) {
      continue;
    }
    list.push({
      identity: remote.identity,
      name: remote.name || remote.identity,
      isLocal: false,
      isSpeaking: remote.isSpeaking,
      isMuted: isParticipantMuted(remote),
      isScreenSharing:
        isParticipantScreenSharing(remote, false) ||
        screenPublisherOwners.has(remote.identity),
      isCameraOn: isParticipantCameraOn(remote, false),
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
    const resolved = resolvePublisherOwner(room, participant);
    const ownerId = resolved.ownerId;
    const ownerName = resolved.ownerName;
    const ownerIsLocal =
      isLocal || ownerId === room.localParticipant?.identity;

    const screenPub = findScreenVideoPublication(
      participant,
      resolved.isScreenPublisher,
    );
    const screenAudioPub = findScreenAudioPublication(
      participant,
      resolved.isScreenPublisher,
    );
    if (
      screenPub &&
      !screenPub.isMuted &&
      (isLocal || ownerIsLocal || screenPub.track || screenPub.trackSid)
    ) {
      const screenKey = `${ownerId}:screen_share`;
      if (!tracks.some((t) => t.key === screenKey)) {
        tracks.push({
          key: screenKey,
          participantId: ownerId,
          publisherIdentity: pid,
          participantName: ownerName,
          isLocal: ownerIsLocal,
          source: "screen_share",
          track: (screenPub.track as VideoTrack | undefined) ?? null,
          trackSid: screenPub.trackSid || null,
          hasAudio: Boolean(screenAudioPub?.track && !screenAudioPub.isMuted),
        });
      }
    }

    if (!resolved.isScreenPublisher) {
      const camPub = participant.getTrackPublication(Track.Source.Camera);
      if (
        camPub &&
        !camPub.isMuted &&
        (isLocal || camPub.track || camPub.trackSid)
      ) {
        tracks.push({
          key: `${ownerId}:camera`,
          participantId: ownerId,
          publisherIdentity: pid,
          participantName: ownerName,
          isLocal: ownerIsLocal,
          source: "camera",
          track: (camPub.track as VideoTrack | undefined) ?? null,
          trackSid: camPub.trackSid || null,
          hasAudio: false,
        });
      }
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

const SPEECH_PUBLISH_DEFAULTS: TrackPublishDefaults = {
  audioPreset: {
    ...AudioPresets.speech,
    maxBitrate: 64_000,
  },
  dtx: true,
  red: true,
};

function getMicCaptureOptions(
  audioInputId?: string,
  aiNoiseSuppression = true,
): AudioCaptureOptions {
  if (isMobileBrowser()) {
    return {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      channelCount: 1,
      sampleRate: 48_000,
    };
  }
  return {
    ...(audioInputId ? { deviceId: audioInputId } : {}),
    echoCancellation: true,
    autoGainControl: false,
    noiseSuppression: !aiNoiseSuppression,
    channelCount: 1,
    sampleRate: 48_000,
  };
}

function ensureMicProcessorConfig(): ZephordMicProcessor {
  const settings = useSettingsStore.getState();
  remoteAudioController.setMasterVolume(settings.masterOutputVolume);
  const cfg = {
    aiNoiseSuppression: settings.aiNoiseSuppression,
    highPassFilter: true,
    noiseGateEnabled: settings.inputMode === "voice_activity",
    voiceThresholdDb: settings.voiceThresholdDb,
    micGainPercent: settings.micGain,
    limiterEnabled: settings.micLimiterEnabled,
    onSpeakingChange: (speaking: boolean) => {
      localSpeakingListener?.(speaking);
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

async function attachMicProcessorIfPresent(
  room: Room,
  shouldSuspend = false,
): Promise<void> {
  if (isMobileBrowser()) return;
  const pub = room.localParticipant.getTrackPublication(
    Track.Source.Microphone,
  );
  const track = pub?.track;
  if (!(track instanceof LocalAudioTrack)) return;
  const processor = ensureMicProcessorConfig();
  processor.setSuspended(shouldSuspend);
  if (track.getProcessor() === processor) return;
  try {
    await track.setProcessor(processor);
  } catch (err) {
    console.warn("Could not attach Web Audio DSP mic processor:", err);
  }
}

function shouldSuspendMicProcessor(state: {
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  canSpeak: boolean;
  isPttActive: boolean;
}): boolean {
  const inputMode = useSettingsStore.getState().inputMode;
  return (
    state.isDeafened ||
    state.serverDeafened ||
    state.serverMuted ||
    !state.canSpeak ||
    state.isMuted ||
    (inputMode === "push_to_talk" && !state.isPttActive)
  );
}

interface VoiceState {
  connectionState: "disconnected" | "connecting" | "connected";
  activeCallMode: "none" | "server" | "dm";
  activeServerId: string | null;
  activeChannelId: string | null;
  activeDmChannelId: string | null;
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
  localIsSpeaking: boolean;
  voicePingMs: number | null;
  voiceRegion: string | null;
  voiceTransportType: string | null;
  isScreenSharing: boolean;
  isNativeScreenSharing: boolean;
  nativeScreenStats: NativeScreenStats | null;
  isCameraOn: boolean;
  screenShareQuality: ScreenShareQuality;
  screenShareAudio: boolean;
  screenShareSeparateAudio: boolean;
  videoTracks: VoiceVideoTrackItem[];
  watchedStreamIds: string[];
  watchingStreamId: string | null;
  watchedStreamKeys: Record<string, boolean>;
  streamLayoutMode: StreamLayoutMode;
  spotlightStreamId: string | null;
  spotlightTrackKey: string | null;
  showVoiceStage: boolean;
  streamAudioById: Record<string, StreamAudioSettings>;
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
  joinDmCallRoom: (
    token: string,
    dmChannelId: string,
    peerDisplayName: string,
  ) => Promise<void>;
  sendDmSoundboardPacket: (payload: {
    audio_url: string;
    name: string;
    emoji: string;
    triggered_by_name: string;
  }) => Promise<void>;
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
  reset: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  setParticipantVolume: (identity: string, volume: number) => void;
  setParticipantLocalMuted: (identity: string, muted: boolean) => void;
  setStreamVolume: (participantId: string, volume: number) => void;
  setMicMode: (mode: MicMode) => Promise<void>;
  setPttActive: (active: boolean) => Promise<void>;
  startScreenShare: (options?: {
    quality?: ScreenShareQuality;
    audio?: boolean;
    separateAudio?: boolean;
    mode?: "fps" | "detail";
  }) => Promise<void>;
  startNativeScreenShare: (
    token: string,
    options: {
      source: CaptureSource;
      quality?: ScreenShareQuality;
      audio?: boolean;
      mode?: "fps" | "detail";
    },
  ) => Promise<void>;
  stopScreenShare: () => Promise<void>;
  handleNativeScreenStopped: (reason?: string) => void;
  setNativeScreenStats: (stats: NativeScreenStats | null) => void;
  prewarmScreenToken: (
    token: string,
    channelId?: string | null,
  ) => Promise<{ token: string; url: string } | null>;
  toggleCamera: () => Promise<void>;
  setScreenShareQuality: (quality: ScreenShareQuality) => void;
  setScreenShareAudio: (enabled: boolean) => void;
  setScreenShareSeparateAudio: (enabled: boolean) => void;
  setStreamLayoutMode: (mode: StreamLayoutMode) => void;
  setSpotlightStreamId: (streamId: string | null) => void;
  setSpotlightTrackKey: (key: string | null) => void;
  setShowVoiceStage: (show: boolean) => void;
  watchStream: (streamId: string) => void;
  unwatchStream: (streamId: string) => void;
  toggleWatchStream: (streamId: string) => void;
  unwatchAllStreams: () => void;
  setStreamMuted: (streamId: string, muted: boolean) => void;
  startWatchingStream: (streamKey: string) => void;
  stopWatchingStream: (streamKey: string) => void;
  resubscribeStream: (streamKey: string) => void;
  stopSelfStreamPreview: () => void;
  clearWatchedStreams: () => void;
  applyAudioDeviceChanges: () => Promise<void>;
  applyVideoDeviceChange: () => Promise<void>;
  applyMicProcessingSettings: () => Promise<void>;
  applyMicGainLive: () => void;
  applyMasterOutputVolumeLive: () => void;
  prewarmLiveKit: (url: string | null | undefined) => void;
  syncVoicePresenceToWs: () => void;
  streamNotice: string | null;
  clearStreamNotice: () => void;
  clearError: () => void;
}

export const useVoiceStore = create<VoiceState>((set, get) => {
  const syncParticipants = () => {
    if (!activeRoom) {
      set({
        participants: [],
        localIsSpeaking: false,
        videoTracks: [],
        watchedStreamIds: [],
        watchingStreamId: null,
        watchedStreamKeys: {},
        isScreenSharing: false,
        isCameraOn: false,
        spotlightStreamId: null,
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
      state.localIsSpeaking,
    );
    const nextVideoTracks = buildVideoTrackList(activeRoom);
    const localInList = nextParticipants.find((p) => p.isLocal);
    const nextScreenSharing =
      isParticipantScreenSharing(activeRoom.localParticipant) ||
      Boolean(localInList?.isScreenSharing) ||
      state.isNativeScreenSharing;
    const nextCameraOn = isParticipantCameraOn(activeRoom.localParticipant);

    const liveKeySet = new Set(nextVideoTracks.map((t) => t.key));
    const nextWatchedIds = state.watchedStreamIds.filter((id) => {
      if (liveKeySet.has(id)) return true;
      if (id.endsWith(":screen_share")) {
        const ownerId = id.slice(0, -":screen_share".length);
        return pendingScreenGraceTimers.has(ownerId);
      }
      return false;
    });
    const watchedChanged =
      nextWatchedIds.length !== state.watchedStreamIds.length;
    const prunedWatched = watchedChanged
      ? buildWatchedKeyMap(nextWatchedIds)
      : state.watchedStreamKeys;

    const currentSpotlight = state.spotlightStreamId ?? state.spotlightTrackKey;
    const spotlightStillExists = currentSpotlight
      ? liveKeySet.has(currentSpotlight)
      : false;
    const nextSpotlight = spotlightStillExists
      ? currentSpotlight
      : (nextWatchedIds[0] ?? null);
    const nextWatchingStreamId = nextSpotlight ?? nextWatchedIds[0] ?? null;

    const shouldAutoOpenStage =
      state.videoTracks.length === 0 && nextVideoTracks.length > 0;
    const shouldAutoCloseStage =
      state.videoTracks.length > 0 &&
      nextVideoTracks.length === 0 &&
      pendingScreenGraceTimers.size === 0;

    set({
      participants: nextParticipants,
      videoTracks: nextVideoTracks,
      ...(watchedChanged
        ? {
            watchedStreamIds: nextWatchedIds,
            watchedStreamKeys: prunedWatched,
          }
        : {}),
      isScreenSharing: nextScreenSharing,
      isCameraOn: nextCameraOn,
      spotlightStreamId: nextSpotlight,
      spotlightTrackKey: nextSpotlight,
      watchingStreamId: nextWatchingStreamId,
      ...(shouldAutoOpenStage
        ? { showVoiceStage: true }
        : shouldAutoCloseStage
          ? { showVoiceStage: false }
          : {}),
    });

    if (watchedChanged && activeRoom) {
      syncStreamSubscriptions(activeRoom, nextWatchedIds);
    }
  };

  localSpeakingListener = (speaking: boolean) => {
    const state = get();
    const effectiveSpeaking =
      Boolean(activeRoom) &&
      speaking &&
      !state.isMuted &&
      !state.isDeafened &&
      !state.serverMuted &&
      !state.serverDeafened;
    if (state.localIsSpeaking !== effectiveSpeaking) {
      set({ localIsSpeaking: effectiveSpeaking });
      syncParticipants();
    }
  };

  const clearScreenGraceTimer = (ownerId: string) => {
    const timer = pendingScreenGraceTimers.get(ownerId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingScreenGraceTimers.delete(ownerId);
    }
  };

  const clearAllScreenGraceTimers = () => {
    for (const timer of pendingScreenGraceTimers.values()) {
      window.clearTimeout(timer);
    }
    pendingScreenGraceTimers.clear();
  };

  const showTemporaryStreamNotice = (message: string, durationMs = 5000) => {
    clearStreamNoticeTimer();
    streamNoticeTimer = window.setTimeout(() => {
      streamNoticeTimer = null;
      set({ streamNotice: null });
    }, durationMs);
    set({ streamNotice: message });
  };

  const detachCurrentRoom = async () => {
    set({ localIsSpeaking: false });
    clearPttReleaseTimer();
    stopPingPolling();
    stopHideShareBarLoop();
    clearScreenEndedListener();
    clearStreamVisibilityListener();
    cleanupNativeAudioWarningListener();
    clearScreenTokenCache();
    clearAllScreenGraceTimers();
    await cleanupProcessLoopbackAudio(activeRoom);
    if (get().isNativeScreenSharing) {
      set({ isNativeScreenSharing: false, nativeScreenStats: null });
      void invokeStopNativeScreenShare();
    }
    if (activeRoom) {
      const roomToClose = activeRoom;
      activeRoom = null;
      roomToClose.removeAllListeners();
      await roomToClose.disconnect();
    }
    if (activeMicProcessor) {
      const processorToDestroy = activeMicProcessor;
      activeMicProcessor = null;
      await processorToDestroy.destroy().catch(() => {});
    }
    remoteAudioController.cleanupAll();
  };

  const notifyWsVoiceStateChange = (muted: boolean, deafened: boolean) => {
    if (
      get().connectionState === "connected" &&
      get().activeCallMode === "server"
    ) {
      wsClient.send({
        type: "voice_state_change",
        muted,
        deafened,
      });
    }
  };

  const fetchScreenTokenForActiveMode = async (
    token: string,
    channelId: string,
  ): Promise<{ token: string; url: string }> => {
    if (get().activeCallMode === "dm") {
      const dmRes = await api.createDmCallToken(token, channelId, true);
      return { token: dmRes.token, url: dmRes.url.trim() };
    }
    const res = await api.createScreenToken(token, channelId);
    return { token: res.token, url: res.url.trim() };
  };

  const connectLiveKitRoom = async (params: {
    mode: "server" | "dm";
    token: string;
    serverId: string | null;
    channelId: string;
    channelName: string;
    lkToken: string;
    livekitUrl: string;
    joinSeq: number;
    options?: {
      serverMuted?: boolean;
      serverDeafened?: boolean;
      canSpeak?: boolean;
      canStream?: boolean;
      canUseSoundboard?: boolean;
    };
  }) => {
    const {
      mode,
      token,
      channelId,
      lkToken,
      livekitUrl,
      joinSeq,
      options,
    } = params;

    const settings = useSettingsStore.getState();
    remoteAudioController.setMasterVolume(settings.masterOutputVolume);
    if (settings.audioOutputId) {
      void remoteAudioController.setOutputDevice(settings.audioOutputId);
    }

    const room = new Room({
      adaptiveStream: false,
      dynacast: true,
      audioCaptureDefaults: getMicCaptureOptions(
        settings.audioInputId,
        settings.aiNoiseSuppression,
      ),
      publishDefaults: SPEECH_PUBLISH_DEFAULTS,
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

    const autoWatchDmRemoteScreen = (
      pub: RemoteTrackPublication,
      participant: RemoteParticipant,
    ) => {
      if (mode !== "dm") return;
      if (pub.kind !== Track.Kind.Video) return;
      const { ownerId, isScreenPublisher } = resolvePublisherOwner(
        room,
        participant,
      );
      const localId = room.localParticipant?.identity;
      if (!ownerId) return;
      const isSelfScreenPreview =
        ownerId === localId &&
        isScreenPublisher &&
        !useSettingsStore.getState().gamingMode;
      if (ownerId === localId && !isSelfScreenPreview) return;

      const sourceKey =
        pub.source === Track.Source.Camera && !isScreenPublisher
          ? "camera"
          : "screen_share";
      const key = `${ownerId}:${sourceKey}`;
      pub.setSubscribed(true);
      pub.setVideoQuality(VideoQuality.HIGH);

      if (sourceKey === "screen_share" && ownerId !== localId) {
        const audioPub = findScreenAudioPublication(
          participant,
          isScreenPublisher,
        );
        if (audioPub instanceof RemoteTrackPublication) {
          audioPub.setSubscribed(true);
        }
      }
      if (!get().watchedStreamIds.includes(key)) {
        get().watchStream(key);
      }
    };

    const isOwnerInVoiceRoom = (targetRoom: Room, ownerId: string): boolean => {
      if (targetRoom.localParticipant.identity === ownerId) return true;
      for (const remote of targetRoom.remoteParticipants.values()) {
        if (remote.identity === ownerId) return true;
      }
      return false;
    };

    const scheduleScreenGraceOrUnwatch = (targetRoom: Room, ownerId: string) => {
      const streamKey = `${ownerId}:screen_share`;
      remoteAudioController.detach(`${ownerId}:screen_audio`);
      const isWatching = get().watchedStreamIds.includes(streamKey);
      if (isWatching && isOwnerInVoiceRoom(targetRoom, ownerId)) {
        clearScreenGraceTimer(ownerId);
        const timer = window.setTimeout(() => {
          pendingScreenGraceTimers.delete(ownerId);
          if (!activeRoom) return;
          const stillHasScreen = buildVideoTrackList(activeRoom).some(
            (t) => t.key === streamKey,
          );
          if (!stillHasScreen) {
            get().unwatchStream(streamKey);
            syncParticipants();
          }
        }, SCREEN_SWITCH_GRACE_MS);
        pendingScreenGraceTimers.set(ownerId, timer);
        return;
      }
      clearScreenGraceTimer(ownerId);
      get().unwatchStream(streamKey);
    };

    room.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
      const resolved = resolvePublisherOwner(room, participant);
      if (
        !resolved.isScreenPublisher &&
        get().connectionState === "connected" &&
        get().activeCallMode === "server" &&
        useSettingsStore.getState().voiceSoundsEnabled
      ) {
        playPeerVoiceJoin();
      }
      syncParticipants();
    });
    room.on(
      RoomEvent.ParticipantDisconnected,
      (participant: RemoteParticipant) => {
        const resolved = resolvePublisherOwner(room, participant);
        if (
          !resolved.isScreenPublisher &&
          get().connectionState === "connected" &&
          get().activeCallMode === "server" &&
          useSettingsStore.getState().voiceSoundsEnabled
        ) {
          playPeerVoiceLeave();
        }
        if (resolved.isScreenPublisher) {
          scheduleScreenGraceOrUnwatch(room, resolved.ownerId);
        } else {
          clearScreenGraceTimer(participant.identity);
          remoteAudioController.detachPrefix(`${participant.identity}:`);
          const prefix = `${participant.identity}:`;
          const toUnwatch = get().watchedStreamIds.filter((id) =>
            id.startsWith(prefix),
          );
          for (const id of toUnwatch) {
            get().unwatchStream(id);
          }
        }
        syncParticipants();
      },
    );
    room.on(RoomEvent.ActiveSpeakersChanged, () => syncParticipants());
    room.on(RoomEvent.TrackMuted, () => syncParticipants());
    room.on(RoomEvent.TrackUnmuted, () => syncParticipants());
    room.on(RoomEvent.TrackPublished, (pub, participant) => {
      const { ownerId, isScreenPublisher } = resolvePublisherOwner(
        room,
        participant,
      );
      if (
        pub.kind === Track.Kind.Video &&
        (isScreenPublisher || pub.source !== Track.Source.Camera)
      ) {
        clearScreenGraceTimer(ownerId);
      }
      autoWatchDmRemoteScreen(pub, participant);
      syncStreamSubscriptions(room, get().watchedStreamIds);
      syncParticipants();
    });
    room.on(RoomEvent.TrackUnpublished, (pub, participant) => {
      const { ownerId, isScreenPublisher } = resolvePublisherOwner(
        room,
        participant,
      );
      const sourceKey =
        pub.kind === Track.Kind.Video
          ? isScreenPublisher || pub.source !== Track.Source.Camera
            ? "screen_share"
            : "camera"
          : null;
      if (sourceKey === "screen_share") {
        scheduleScreenGraceOrUnwatch(room, ownerId);
      } else if (sourceKey) {
        get().unwatchStream(`${ownerId}:${sourceKey}`);
      }
      syncParticipants();
    });
    room.on(RoomEvent.LocalTrackPublished, () => {
      void attachMicProcessorIfPresent(room);
      syncParticipants();
    });
    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare) {
        clearScreenEndedListener();
        void cleanupProcessLoopbackAudio(room);
      }
      const sourceKey =
        pub.source === Track.Source.ScreenShare
          ? "screen_share"
          : pub.source === Track.Source.Camera
            ? "camera"
            : null;
      const localId = room.localParticipant.identity;
      if (sourceKey && localId) {
        get().unwatchStream(`${localId}:${sourceKey}`);
      }
      syncParticipants();
    });

    if (mode === "dm") {
      room.on(RoomEvent.DataReceived, (payload: Uint8Array) => {
        try {
          const raw = new TextDecoder().decode(payload);
          const parsed = JSON.parse(raw) as {
            type?: string;
            audio_url?: string;
            name?: string;
            emoji?: string;
            triggered_by_name?: string;
          };
          if (parsed.type === "dm_soundboard" && parsed.audio_url) {
            const latestSettings = useSettingsStore.getState();
            if (!get().isDeafened && !latestSettings.soundboardMuted) {
              playSoundboardAudio(
                parsed.audio_url,
                latestSettings.soundboardVolume,
                latestSettings.audioOutputId,
              );
            }
            useDmCallStore.getState().showDmSoundToast({
              emoji: parsed.emoji || "🔊",
              name: parsed.name || "Âm thanh",
              triggeredByName: parsed.triggered_by_name || "Đối phương",
            });
          }
        } catch {
          // Ignore invalid data packet
        }
      });
    }

    room.on(
      RoomEvent.TrackSubscribed,
      (
        track: RemoteTrack,
        pub: RemoteTrackPublication,
        participant: RemoteParticipant,
      ) => {
        try {
          if (typeof track.setPlayoutDelay === "function") {
            track.setPlayoutDelay(0);
          }
          const receiver = (
            track as unknown as {
              receiver?: RTCRtpReceiver & { playoutDelayHint?: number };
            }
          ).receiver;
          if (receiver && "playoutDelayHint" in receiver) {
            receiver.playoutDelayHint = 0;
          }
        } catch {
          // Ignore unsupported playoutDelayHint
        }

        if (track.kind === Track.Kind.Video) {
          autoWatchDmRemoteScreen(pub, participant);
        }

        if (track.kind === Track.Kind.Audio) {
          const { ownerId, isScreenPublisher } = resolvePublisherOwner(
            room,
            participant,
          );
          const isScreenAudio =
            isScreenPublisher || pub.source === Track.Source.ScreenShareAudio;
          const localId = room.localParticipant.identity;
          if (
            isScreenAudio &&
            (ownerId === localId ||
              (Boolean(localId) &&
                participant.identity === `${localId}__screen`))
          ) {
            pub.setSubscribed(false);
            remoteAudioController.detach(`${ownerId}:screen_audio`);
            syncParticipants();
            return;
          }
          const streamKey = isScreenAudio
            ? `${ownerId}:screen_audio`
            : `${ownerId}:mic`;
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
          const { ownerId, isScreenPublisher } = resolvePublisherOwner(
            room,
            participant,
          );
          const isScreenAudio =
            isScreenPublisher || pub.source === Track.Source.ScreenShareAudio;
          const streamKey = isScreenAudio
            ? `${ownerId}:screen_audio`
            : `${ownerId}:mic`;
          remoteAudioController.detach(streamKey);
        }
        syncParticipants();
      },
    );

    room.on(RoomEvent.Disconnected, () => {
      if (activeRoom !== room) return;
      const wasServer = get().activeCallMode === "server";
      clearPttReleaseTimer();
      stopPingPolling();
      stopHideShareBarLoop();
      clearScreenEndedListener();
      clearStreamVisibilityListener();
      cleanupNativeAudioWarningListener();
      clearScreenTokenCache();
      clearAllScreenGraceTimers();
      void cleanupProcessLoopbackAudio(null);
      if (get().isNativeScreenSharing) {
        void invokeStopNativeScreenShare();
      }
      activeRoom = null;
      if (activeMicProcessor) {
        const procToClose = activeMicProcessor;
        activeMicProcessor = null;
        void procToClose.destroy().catch(() => {});
      }
      remoteAudioController.cleanupAll();
      if (wasServer) {
        wsClient.send({ type: "voice_leave" });
      }
      set({
        connectionState: "disconnected",
        activeCallMode: "none",
        activeServerId: null,
        activeChannelId: null,
        activeDmChannelId: null,
        activeChannelName: null,
        participants: [],
        videoTracks: [],
        watchedStreamIds: [],
        watchingStreamId: null,
        watchedStreamKeys: {},
        isScreenSharing: false,
        isNativeScreenSharing: false,
        nativeScreenStats: null,
        isCameraOn: false,
        spotlightStreamId: null,
        spotlightTrackKey: null,
        streamAudioById: {},
        showVoiceStage: false,
        serverMuted: false,
        serverDeafened: false,
        canSpeak: true,
        canStream: true,
        canUseSoundboard: true,
        isPttActive: false,
        voicePingMs: null,
        voiceRegion: null,
        voiceTransportType: null,
      });
    });

    await room.connect(livekitUrl, lkToken, { autoSubscribe: true });

    if (activeRoom !== room || joinSeq !== activeJoinSeq) {
      room.removeAllListeners();
      await room.disconnect();
      return;
    }

    if (mode === "dm") {
      for (const remote of room.remoteParticipants.values()) {
        for (const pub of remote.videoTrackPublications.values()) {
          if (pub instanceof RemoteTrackPublication) {
            autoWatchDmRemoteScreen(pub, remote);
          }
        }
      }
    }

    syncStreamSubscriptions(room, get().watchedStreamIds);

    clearStreamVisibilityListener();
    if (typeof document !== "undefined") {
      const handleVisibilityChange = () => {
        if (activeRoom !== room) return;
        syncWatchedScreenVideoEnabled(room, get().watchedStreamIds);
      };
      document.addEventListener("visibilitychange", handleVisibilityChange);
      streamVisibilityCleanup = () => {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      };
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
      voiceRegion: formatVoiceRegion(room, livekitUrl),
    });
    syncParticipants();

    if (mode === "server") {
      wsClient.send({
        type: "voice_join",
        channel_id: channelId,
        muted: finalMuted,
        deafened: effectiveDeafened,
      });
      if (settings.voiceSoundsEnabled) {
        playVoiceJoin();
      }
    }

    if (isTauriRuntime() && canStream && !serverMuted) {
      void get().prewarmScreenToken(token, channelId);
    }

    if (shouldEnableMic) {
      void (async () => {
        try {
          await room.localParticipant.setMicrophoneEnabled(true);
          if (activeRoom !== room || joinSeq !== activeJoinSeq) return;
          await attachMicProcessorIfPresent(
            room,
            shouldSuspendMicProcessor(get()),
          );
          syncParticipants();
        } catch (micErr) {
          console.warn("Could not initialize microphone:", micErr);
          if (activeRoom === room && joinSeq === activeJoinSeq) {
            activeMicProcessor?.setSuspended(true);
            set({ isMuted: true });
            syncParticipants();
            notifyWsVoiceStateChange(true, get().isDeafened);
          }
        }
      })();
    } else {
      activeMicProcessor?.setSuspended(true);
    }

    stopPingPolling();
    const refreshMetrics = () => {
      if (activeRoom !== room) return;
      void readRoomWebRtcMetrics(room).then(({ pingMs, transportType }) => {
        if (activeRoom !== room) return;
        const current = get();
        const nextRegion =
          formatVoiceRegion(room, livekitUrl) ?? current.voiceRegion;
        const pingChanged =
          pingMs !== null &&
          (current.voicePingMs === null ||
            Math.abs(pingMs - current.voicePingMs) >= 2);
        const transportChanged =
          transportType !== null &&
          transportType !== current.voiceTransportType;
        const regionChanged = nextRegion !== current.voiceRegion;

        if (pingChanged || transportChanged || regionChanged) {
          set({
            ...(pingChanged ? { voicePingMs: pingMs } : {}),
            ...(transportChanged ? { voiceTransportType: transportType } : {}),
            ...(regionChanged ? { voiceRegion: nextRegion } : {}),
          });
        }
      });
    };

    const getPingPollDelayMs = (): number => {
      if (isAppBackgroundPaused()) return 12_000;
      if (useSettingsStore.getState().gamingMode) return 10_000;
      return 3_500;
    };

    const scheduleNextPingPoll = () => {
      if (activeRoom !== room) return;
      if (pingPollTimer !== null) {
        window.clearTimeout(pingPollTimer);
      }
      pingPollTimer = window.setTimeout(() => {
        pingPollTimer = null;
        if (activeRoom !== room) return;
        refreshMetrics();
        scheduleNextPingPoll();
      }, getPingPollDelayMs());
    };

    refreshMetrics();
    pingWarmTimer = window.setTimeout(refreshMetrics, 1200);
    scheduleNextPingPoll();
    pingPowerUnsubscribe = subscribeAppPower((paused) => {
      if (activeRoom !== room) return;
      if (!paused) {
        refreshMetrics();
      }
      scheduleNextPingPoll();
    });
  };

  return {
    connectionState: "disconnected",
    activeCallMode: "none",
    activeServerId: null,
    activeChannelId: null,
    activeDmChannelId: null,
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
    localIsSpeaking: false,
    voicePingMs: null,
    voiceRegion: null,
    voiceTransportType: null,
    isScreenSharing: false,
    isNativeScreenSharing: false,
    nativeScreenStats: null,
    isCameraOn: false,
    screenShareQuality: "1080p60",
    screenShareAudio: true,
    screenShareSeparateAudio: true,
    videoTracks: [],
    watchedStreamIds: [],
    watchingStreamId: null,
    watchedStreamKeys: {},
    streamLayoutMode: "grid",
    spotlightStreamId: null,
    spotlightTrackKey: null,
    showVoiceStage: false,
    streamAudioById: {},
    streamVolumes: useSettingsStore.getState().streamVolumes,
    streamNotice: null,
    error: null,

    joinVoiceChannel: async (token, serverId, channel, options) => {
      if (
        get().activeCallMode === "server" &&
        get().activeChannelId === channel.id &&
        get().connectionState !== "disconnected"
      ) {
        return;
      }

      if (useDmCallStore.getState().status !== "idle") {
        await useDmCallStore.getState().endCall(token, { silent: true });
      }

      const joinSeq = ++activeJoinSeq;
      const wasConnectedBefore =
        get().connectionState === "connected" &&
        get().activeCallMode === "server" &&
        get().activeChannelId !== null;

      // Optimistic UI at 0ms before detaching previous room or fetching token
      set({
        connectionState: "connecting",
        activeCallMode: "server",
        activeServerId: serverId,
        activeChannelId: channel.id,
        activeDmChannelId: null,
        activeChannelName: channel.name,
        participants: [],
        videoTracks: [],
        watchedStreamIds: [],
        watchingStreamId: null,
        watchedStreamKeys: {},
        isScreenSharing: false,
        isNativeScreenSharing: false,
        nativeScreenStats: null,
        isCameraOn: false,
        spotlightStreamId: null,
        spotlightTrackKey: null,
        streamAudioById: {},
        showVoiceStage: false,
        isPttActive: false,
        voicePingMs: null,
        voiceRegion: null,
        voiceTransportType: null,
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

        await connectLiveKitRoom({
          mode: "server",
          token,
          serverId,
          channelId: channel.id,
          channelName: channel.name,
          lkToken,
          livekitUrl,
          joinSeq,
          options,
        });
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
          activeCallMode: "none",
          activeServerId: null,
          activeChannelId: null,
          activeDmChannelId: null,
          activeChannelName: null,
          participants: [],
          videoTracks: [],
          watchedStreamIds: [],
          watchingStreamId: null,
          watchedStreamKeys: {},
          isScreenSharing: false,
          isNativeScreenSharing: false,
          nativeScreenStats: null,
          isCameraOn: false,
          spotlightStreamId: null,
          spotlightTrackKey: null,
          streamAudioById: {},
          showVoiceStage: false,
          serverMuted: false,
          serverDeafened: false,
          canSpeak: true,
          canStream: true,
          canUseSoundboard: true,
          isPttActive: false,
          voicePingMs: null,
          voiceRegion: null,
          voiceTransportType: null,
          error: errorMessage,
        });
      }
    },

    joinDmCallRoom: async (token, dmChannelId, peerDisplayName) => {
      if (
        get().activeCallMode === "dm" &&
        get().activeDmChannelId === dmChannelId &&
        get().connectionState !== "disconnected"
      ) {
        return;
      }

      const joinSeq = ++activeJoinSeq;
      const wasServerConnected =
        get().connectionState === "connected" &&
        get().activeCallMode === "server";
      if (wasServerConnected) {
        wsClient.send({ type: "voice_leave" });
      }

      set({
        connectionState: "connecting",
        activeCallMode: "dm",
        activeServerId: null,
        activeChannelId: dmChannelId,
        activeDmChannelId: dmChannelId,
        activeChannelName: peerDisplayName,
        participants: [],
        videoTracks: [],
        watchedStreamIds: [],
        watchingStreamId: null,
        watchedStreamKeys: {},
        isScreenSharing: false,
        isNativeScreenSharing: false,
        nativeScreenStats: null,
        isCameraOn: false,
        spotlightStreamId: null,
        spotlightTrackKey: null,
        streamAudioById: {},
        showVoiceStage: false,
        isPttActive: false,
        voicePingMs: null,
        voiceRegion: null,
        voiceTransportType: null,
        error: null,
      });

      let livekitUrl = "";
      try {
        const [, tokenResponse] = await Promise.all([
          detachCurrentRoom(),
          api.createDmCallToken(token, dmChannelId, false),
        ]);

        if (joinSeq !== activeJoinSeq) {
          return;
        }

        const { token: lkToken, url } = tokenResponse;
        livekitUrl = url.trim();

        await connectLiveKitRoom({
          mode: "dm",
          token,
          serverId: null,
          channelId: dmChannelId,
          channelName: peerDisplayName,
          lkToken,
          livekitUrl,
          joinSeq,
        });
      } catch (err) {
        console.error("[DM Call] LiveKit connection failed:", {
          dmChannelId,
          url: livekitUrl,
          error: err,
        });

        await detachCurrentRoom();
        set({
          connectionState: "disconnected",
          activeCallMode: "none",
          activeServerId: null,
          activeChannelId: null,
          activeDmChannelId: null,
          activeChannelName: null,
          participants: [],
          videoTracks: [],
          watchedStreamIds: [],
          watchingStreamId: null,
          watchedStreamKeys: {},
          isScreenSharing: false,
          isNativeScreenSharing: false,
          nativeScreenStats: null,
          isCameraOn: false,
          spotlightStreamId: null,
          spotlightTrackKey: null,
          streamAudioById: {},
          showVoiceStage: false,
          serverMuted: false,
          serverDeafened: false,
          canSpeak: true,
          canStream: true,
          canUseSoundboard: true,
          isPttActive: false,
          voicePingMs: null,
          voiceRegion: null,
          voiceTransportType: null,
          error: formatVietnameseError(
            err,
            "Không thể kết nối âm thanh cuộc gọi 1-1.",
          ),
        });
      }
    },

    sendDmSoundboardPacket: async (payload) => {
      if (!activeRoom || get().activeCallMode !== "dm") return;
      const bytes = new TextEncoder().encode(
        JSON.stringify({ type: "dm_soundboard", ...payload }),
      );
      await activeRoom.localParticipant.publishData(bytes, { reliable: true });
    },

    disconnect: async () => {
      activeJoinSeq += 1;
      const wasServerVoice =
        get().connectionState !== "disconnected" &&
        get().activeCallMode === "server";
      await detachCurrentRoom();
      if (wasServerVoice) {
        wsClient.send({ type: "voice_leave" });
        if (useSettingsStore.getState().voiceSoundsEnabled) {
          playVoiceLeave();
        }
      }
      set({
        connectionState: "disconnected",
        activeCallMode: "none",
        activeServerId: null,
        activeChannelId: null,
        activeDmChannelId: null,
        activeChannelName: null,
        participants: [],
        videoTracks: [],
        watchedStreamIds: [],
        watchingStreamId: null,
        watchedStreamKeys: {},
        isScreenSharing: false,
        isNativeScreenSharing: false,
        nativeScreenStats: null,
        isCameraOn: false,
        spotlightStreamId: null,
        spotlightTrackKey: null,
        streamAudioById: {},
        showVoiceStage: false,
        serverMuted: false,
        serverDeafened: false,
        canSpeak: true,
        canStream: true,
        canUseSoundboard: true,
        isPttActive: false,
        voicePingMs: null,
        voiceRegion: null,
        voiceTransportType: null,
      });
    },

    reset: async () => {
      await get().disconnect();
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
        activeMicProcessor?.setSuspended(true);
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
        activeMicProcessor?.setSuspended(
          shouldSuspendMicProcessor({
            ...state,
            canSpeak: nextCanSpeak,
          }),
        );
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
        activeMicProcessor?.setSuspended(true);
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(false);
        } catch (err) {
          console.warn("Failed to apply server voice moderation mute:", err);
        }
      } else {
        activeMicProcessor?.setSuspended(
          shouldSuspendMicProcessor({
            isMuted: nextMuted,
            isDeafened: nextDeafened,
            serverMuted: nextServerMuted,
            serverDeafened: nextServerDeafened,
            canSpeak: state.canSpeak,
            isPttActive: false,
          }),
        );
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
        activeMicProcessor?.setSuspended(!canOpenMic);
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(canOpenMic);
            if (canOpenMic) {
              await attachMicProcessorIfPresent(activeRoom, false);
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
          playDeafenToggle(false);
        }
        return;
      }

      if (micMode === "push_to_talk") {
        return;
      }

      const nextMuted = !state.isMuted;
      activeMicProcessor?.setSuspended(nextMuted);
      if (activeRoom) {
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(!nextMuted);
          if (!nextMuted) {
            await attachMicProcessorIfPresent(activeRoom, false);
          }
        } catch (err) {
          activeMicProcessor?.setSuspended(state.isMuted);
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
        playMuteToggle(nextMuted);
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
        activeMicProcessor?.setSuspended(true);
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
          playDeafenToggle(true);
        }
      } else {
        const shouldOpenMic =
          !state.serverMuted &&
          state.canSpeak &&
          settings.inputMode === "voice_activity" &&
          !state.wasMutedBeforeDeafen;
        activeMicProcessor?.setSuspended(!shouldOpenMic);
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(
              shouldOpenMic,
            );
            if (shouldOpenMic) {
              await attachMicProcessorIfPresent(activeRoom, false);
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
          playDeafenToggle(false);
        }
      }
      syncParticipants();
    },

    setParticipantVolume: (identity, volume) => {
      const clamped = Math.max(0, Math.min(200, Math.round(volume)));
      const settings = useSettingsStore.getState();
      if (clamped > 0 && settings.localMutedUsers[identity]) {
        settings.setUserLocalMuted(identity, false);
      }
      settings.setUserVolume(identity, clamped);
      const effectiveVolume =
        useSettingsStore.getState().localMutedUsers[identity] ? 0 : clamped;
      remoteAudioController.setVolume(
        `${identity}:mic`,
        effectiveVolume,
        get().isDeafened,
      );
      syncParticipants();
    },

    setParticipantLocalMuted: (identity, muted) => {
      const settings = useSettingsStore.getState();
      settings.setUserLocalMuted(identity, muted);
      let restoredVolume = settings.userVolumes[identity] ?? 100;
      if (!muted && restoredVolume === 0) {
        restoredVolume = 100;
        settings.setUserVolume(identity, 100);
      }
      remoteAudioController.setVolume(
        `${identity}:mic`,
        muted ? 0 : restoredVolume,
        get().isDeafened,
      );
      syncParticipants();
    },

    setStreamVolume: (streamId, volumePercent) => {
      const key = normalizeStreamKey(streamId);
      const ownerId = extractOwnerIdFromStreamKey(key);
      const percent = Number.isFinite(volumePercent)
        ? Math.max(0, Math.min(200, Math.round(volumePercent)))
        : 100;
      const ratio = percent / 100;

      const prevState = get();
      const prevAudio = prevState.streamAudioById[key];
      const nextMuted = percent > 0 ? false : (prevAudio?.muted ?? false);

      useSettingsStore.getState().setStreamVolume(ownerId, percent);
      remoteAudioController.setVolume(
        `${ownerId}:screen_audio`,
        nextMuted ? 0 : percent,
        prevState.isDeafened,
      );
      set({
        streamAudioById: {
          ...prevState.streamAudioById,
          [key]: { muted: nextMuted, volume: ratio },
        },
        streamVolumes: useSettingsStore.getState().streamVolumes,
      });
    },

    setMicMode: async (mode) => {
      useSettingsStore.getState().updateSettings({ inputMode: mode });
      clearPttReleaseTimer();
      ensureMicProcessorConfig();

      const state = get();
      if (mode === "push_to_talk") {
        activeMicProcessor?.setSuspended(true);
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
        activeMicProcessor?.setSuspended(!shouldOpenMic);
        if (activeRoom) {
          try {
            await activeRoom.localParticipant.setMicrophoneEnabled(
              shouldOpenMic,
            );
            if (shouldOpenMic) {
              await attachMicProcessorIfPresent(activeRoom, false);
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
          activeMicProcessor?.setSuspended(false);
          await activeRoom.localParticipant.setMicrophoneEnabled(true);
          await attachMicProcessorIfPresent(activeRoom, false);
          set({ isPttActive: true, isMuted: false });
          syncParticipants();
          notifyWsVoiceStateChange(false, state.isDeafened);
        } catch (err) {
          activeMicProcessor?.setSuspended(true);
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
          activeMicProcessor?.setSuspended(true);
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
      const targetRoom = activeRoom;
      const state = get();
      if (!state.canStream || state.serverMuted) {
        set({
          error: "Bạn không có quyền chia sẻ màn hình trong kênh Voice này.",
        });
        return;
      }

      const quality = options?.quality ?? state.screenShareQuality;
      const shareAudio = options?.audio ?? state.screenShareAudio;
      const separateAudio =
        options?.separateAudio ?? state.screenShareSeparateAudio;
      const preset = SCREEN_SHARE_PRESETS[quality];
      const effectiveContentHint =
        options?.mode === "detail"
          ? "detail"
          : options?.mode === "fps"
            ? "motion"
            : preset.contentHint;
      const effectiveDegradation =
        options?.mode === "detail"
          ? "maintain-resolution"
          : options?.mode === "fps"
            ? "maintain-framerate"
            : preset.degradationPreference;

      set({
        screenShareQuality: quality,
        screenShareAudio: shareAudio,
        screenShareSeparateAudio: separateAudio,
      });

      try {
        clearScreenEndedListener();
        stopHideShareBarLoop();
        cleanupNativeAudioWarningListener();
        await cleanupProcessLoopbackAudio(targetRoom);
        if (get().isNativeScreenSharing) {
          set({ isNativeScreenSharing: false, nativeScreenStats: null });
          await invokeStopNativeScreenShare();
        }
        if (
          activeRoom !== targetRoom ||
          get().connectionState !== "connected"
        ) {
          return;
        }

        let loopbackSession: ProcessLoopbackAudioSession | null = null;
        let fallbackNotice: string | null = null;

        if (isTauriWindows() && shareAudio && separateAudio) {
          const support = await checkProcessLoopbackSupport();
          if (
            activeRoom !== targetRoom ||
            get().connectionState !== "connected"
          ) {
            return;
          }
          if (!support.supported) {
            fallbackNotice = support.reason
              ? `Đang dùng thu âm hệ thống mặc định: ${support.reason}`
              : "Thiết bị chưa hỗ trợ tách tiếng Zephord, đã chuyển sang thu âm mặc định.";
          } else {
            try {
              const session = await startProcessLoopbackAudio({
                mode: "exclude_self",
                onEnded: (reason) => {
                  if (activeProcessLoopback !== session) return;
                  void cleanupProcessLoopbackAudio(activeRoom).then(() => {
                    showTemporaryStreamNotice(
                      reason ||
                        "Thiết bị phát âm thanh đã ngắt kết nối, đã dừng âm thanh chia sẻ màn hình.",
                      5500,
                    );
                    syncParticipants();
                  });
                },
              });
              if (
                activeRoom !== targetRoom ||
                get().connectionState !== "connected"
              ) {
                await session.stop();
                return;
              }
              loopbackSession = session;
              activeProcessLoopback = session;
            } catch (loopbackErr) {
              console.warn(
                "[Voice] Process Loopback audio failed, falling back to getDisplayMedia audio:",
                loopbackErr,
              );
              const detail =
                loopbackErr instanceof Error && loopbackErr.message.trim()
                  ? loopbackErr.message.trim()
                  : "Không thể bật bộ thu âm tách tiếng.";
              fallbackNotice = `Đang dùng thu âm mặc định (${detail})`;
            }
          }
        }

        const useDisplayAudio = shareAudio && !loopbackSession;
        const pub = await targetRoom.localParticipant.setScreenShareEnabled(
          true,
          {
            audio: useDisplayAudio,
            systemAudio: useDisplayAudio ? "include" : "exclude",
            resolution: {
              width: preset.width,
              height: preset.height,
              frameRate: preset.frameRate,
            },
            contentHint: effectiveContentHint,
          },
          {
            videoCodec: "h264",
            backupCodec: false,
            simulcast: false,
            screenShareEncoding: {
              maxBitrate: preset.maxBitrate,
              maxFramerate: preset.frameRate,
            },
            degradationPreference: effectiveDegradation,
          },
        );

        if (
          activeRoom !== targetRoom ||
          get().connectionState !== "connected" ||
          !pub?.track
        ) {
          await cleanupProcessLoopbackAudio(targetRoom);
          return;
        }

        if (loopbackSession) {
          if (
            activeProcessLoopback === loopbackSession &&
            loopbackSession.audioTrack.readyState === "live"
          ) {
            try {
              activeProcessLoopbackTrack = loopbackSession.audioTrack;
              await targetRoom.localParticipant.publishTrack(
                loopbackSession.audioTrack,
                {
                  name: "screen_audio",
                  source: Track.Source.ScreenShareAudio,
                  audioPreset: AudioPresets.musicHighQualityStereo,
                  dtx: false,
                  red: false,
                  forceStereo: true,
                },
              );
            } catch (audioPubErr) {
              console.warn(
                "[Voice] Could not publish Process Loopback ScreenShareAudio:",
                audioPubErr,
              );
              await cleanupProcessLoopbackAudio(targetRoom);
              fallbackNotice =
                "Không thể phát âm thanh tách tiếng lên phòng thoại, tiếp tục chia sẻ hình ảnh.";
            }
          } else {
            await cleanupProcessLoopbackAudio(targetRoom);
          }
        }

        const mediaTrack = pub.track.mediaStreamTrack;
        if (mediaTrack) {
          if ("contentHint" in mediaTrack) {
            mediaTrack.contentHint = effectiveContentHint;
          }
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

        const localVideo = pub.track as LocalVideoTrack | undefined;
        const sender = localVideo?.sender;
        if (sender && typeof sender.getParameters === "function") {
          try {
            const params = sender.getParameters();
            params.degradationPreference = effectiveDegradation;
            if (params.encodings && params.encodings.length > 0) {
              params.encodings[0].maxBitrate = preset.maxBitrate;
              params.encodings[0].maxFramerate = preset.frameRate;
            }
            await sender.setParameters(params);
          } catch (paramErr) {
            console.warn("Could not apply RTCRtpSender parameters:", paramErr);
          }
        }

        if (isTauriRuntime()) {
          let attempts = 0;
          const tryHideShareBar = async () => {
            attempts += 1;
            const hidden = await hideScreenShareBar();
            if (hidden || attempts >= 16) {
              stopHideShareBarLoop();
            }
          };
          void tryHideShareBar();
          hideShareBarTimer = window.setInterval(() => {
            void tryHideShareBar();
          }, 250);
        }

        set({ showVoiceStage: true });
        if (fallbackNotice) {
          showTemporaryStreamNotice(fallbackNotice, 6000);
        }
        syncParticipants();
      } catch (err) {
        stopHideShareBarLoop();
        await cleanupProcessLoopbackAudio(targetRoom);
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

    prewarmScreenToken: async (token, channelId) => {
      const state = get();
      const targetChannelId = channelId ?? state.activeChannelId;
      if (
        !isTauriRuntime() ||
        !token ||
        !targetChannelId ||
        !state.canStream ||
        state.serverMuted
      ) {
        return null;
      }

      const now = Date.now();
      const cacheKey = `${state.activeCallMode}:${targetChannelId}`;
      if (
        cachedScreenToken &&
        cachedScreenToken.channelId === cacheKey &&
        now - cachedScreenToken.fetchedAt < SCREEN_TOKEN_TTL_MS
      ) {
        return {
          token: cachedScreenToken.token,
          url: cachedScreenToken.url,
        };
      }

      if (
        pendingScreenTokenFetch &&
        pendingScreenTokenFetch.channelId === cacheKey
      ) {
        try {
          return await pendingScreenTokenFetch.promise;
        } catch {
          return null;
        }
      }

      const promise = fetchScreenTokenForActiveMode(token, targetChannelId)
        .then((res) => {
          cachedScreenToken = {
            channelId: cacheKey,
            url: res.url,
            token: res.token,
            fetchedAt: Date.now(),
          };
          return {
            token: cachedScreenToken.token,
            url: cachedScreenToken.url,
          };
        })
        .finally(() => {
          if (pendingScreenTokenFetch?.promise === promise) {
            pendingScreenTokenFetch = null;
          }
        });

      pendingScreenTokenFetch = {
        channelId: cacheKey,
        promise,
      };

      try {
        return await promise;
      } catch {
        return null;
      }
    },

    startNativeScreenShare: async (token, options) => {
      const state = get();
      if (
        !activeRoom ||
        state.connectionState !== "connected" ||
        !state.activeChannelId
      ) {
        return;
      }
      if (!state.canStream || state.serverMuted) {
        set({
          error: "Bạn không có quyền chia sẻ màn hình trong kênh Voice này.",
        });
        return;
      }

      const targetChannelId = state.activeChannelId;
      const cacheKey = `${state.activeCallMode}:${targetChannelId}`;
      const quality = options.quality ?? state.screenShareQuality;
      const shareAudio = options.audio ?? state.screenShareAudio;
      const preset = SCREEN_SHARE_PRESETS[quality];

      clearStreamNoticeTimer();
      set({
        screenShareQuality: quality,
        screenShareAudio: shareAudio,
        isScreenSharing: true,
        isNativeScreenSharing: true,
        nativeScreenStats: null,
        showVoiceStage: true,
        streamNotice: null,
        error: null,
      });

      try {
        stopHideShareBarLoop();
        clearScreenEndedListener();
        cleanupNativeAudioWarningListener();
        await cleanupProcessLoopbackAudio(activeRoom, true);
        if (
          activeRoom &&
          isParticipantScreenSharing(activeRoom.localParticipant)
        ) {
          await activeRoom.localParticipant
            .setScreenShareEnabled(false)
            .catch(() => {});
        }

        if (isTauriRuntime() && shareAudio) {
          const listenerSeq = nativeAudioWarningSeq;
          void listenTauri<string | undefined>(
            TAURI_EVENTS.NATIVE_SCREEN_AUDIO_WARNING,
            (warningMsg) => {
              if (
                listenerSeq !== nativeAudioWarningSeq ||
                !get().isNativeScreenSharing
              ) {
                return;
              }
              const notice =
                typeof warningMsg === "string" && warningMsg.trim()
                  ? warningMsg.trim()
                  : "Không thể thu âm thanh hệ thống cho luồng phát (hình ảnh vẫn tiếp tục chia sẻ).";
              showTemporaryStreamNotice(notice, 6000);
            },
          ).then((unlisten) => {
            if (
              listenerSeq !== nativeAudioWarningSeq ||
              !get().isNativeScreenSharing
            ) {
              unlisten();
            } else {
              nativeAudioWarningUnlisten = unlisten;
            }
          });
        }

        let tokenResponse: { token: string; url: string };
        const now = Date.now();
        if (
          cachedScreenToken &&
          cachedScreenToken.channelId === cacheKey &&
          now - cachedScreenToken.fetchedAt < SCREEN_TOKEN_TTL_MS
        ) {
          tokenResponse = {
            token: cachedScreenToken.token,
            url: cachedScreenToken.url,
          };
        } else if (
          pendingScreenTokenFetch &&
          pendingScreenTokenFetch.channelId === cacheKey
        ) {
          tokenResponse = await pendingScreenTokenFetch.promise;
        } else {
          const fresh = await fetchScreenTokenForActiveMode(
            token,
            targetChannelId,
          );
          cachedScreenToken = {
            channelId: cacheKey,
            url: fresh.url,
            token: fresh.token,
            fetchedAt: Date.now(),
          };
          tokenResponse = {
            token: cachedScreenToken.token,
            url: cachedScreenToken.url,
          };
        }

        await invokeStartNativeScreenShare({
          livekit_url: tokenResponse.url,
          token: tokenResponse.token,
          source_kind: options.source.kind,
          source_id: options.source.id,
          source_title: options.source.title,
          target_width: preset.width,
          target_height: preset.height,
          target_fps: preset.frameRate,
          max_bitrate_kbps: Math.round(preset.maxBitrate / 1000),
          include_audio: shareAudio,
          source_pid: options.source.pid,
          device_name: options.source.device_name ?? null,
          hmonitor: options.source.hmonitor ?? null,
          source_x: options.source.x ?? null,
          source_y: options.source.y ?? null,
          source_width: options.source.width,
          source_height: options.source.height,
          stream_mode:
            options.mode ?? (quality === "1080p30" ? "detail" : "fps"),
        });
        syncParticipants();
      } catch (err) {
        cleanupNativeAudioWarningListener();
        clearScreenTokenCache();
        set({
          isScreenSharing: false,
          isNativeScreenSharing: false,
          nativeScreenStats: null,
          error: formatVietnameseError(
            err,
            "Không thể bắt đầu chia sẻ màn hình Native.",
          ),
        });
        syncParticipants();
      }
    },

    stopScreenShare: async () => {
      stopHideShareBarLoop();
      clearScreenEndedListener();
      cleanupNativeAudioWarningListener();
      await cleanupProcessLoopbackAudio(activeRoom);

      const wasNative = get().isNativeScreenSharing;
      if (wasNative || isTauriRuntime()) {
        set({
          isNativeScreenSharing: false,
          nativeScreenStats: null,
          isScreenSharing: false,
        });
        await invokeStopNativeScreenShare();
      }

      if (!activeRoom) {
        set({ isScreenSharing: false, isNativeScreenSharing: false });
        return;
      }
      if (isParticipantScreenSharing(activeRoom.localParticipant)) {
        try {
          await activeRoom.localParticipant.setScreenShareEnabled(false);
        } catch (err) {
          console.warn("Error stopping screen share:", err);
        }
      }
      syncParticipants();
    },

    handleNativeScreenStopped: (reason) => {
      cleanupNativeAudioWarningListener();
      const wasActiveNative = get().isNativeScreenSharing;
      if (!wasActiveNative && !get().nativeScreenStats) return;

      const trimmedReason = typeof reason === "string" ? reason.trim() : "";
      const formatStopNotice = (raw: string): string => {
        if (!raw) {
          return "Nguồn phát đã kết thúc, đã dừng chia sẻ màn hình.";
        }
        const lower = raw.toLowerCase();
        if (
          lower.includes("màn hình đang chia sẻ đã bị ngắt kết nối") ||
          (lower.includes("monitor") &&
            (lower.includes("disconnect") ||
              lower.includes("unplug") ||
              lower.includes("removed")))
        ) {
          return "Màn hình rời đã bị rút hoặc ngắt kết nối, đã dừng chia sẻ màn hình.";
        }
        if (
          lower.includes("gpu") ||
          lower.includes("d3d") ||
          lower.includes("dxgi") ||
          lower.includes("device removed") ||
          lower.includes("driver")
        ) {
          return "Nguồn phát bị ngắt hoặc trình điều khiển GPU đã khởi động lại, đã dừng chia sẻ màn hình.";
        }
        if (
          lower.includes("cửa sổ") ||
          lower.includes("window") ||
          lower.includes("closed")
        ) {
          return "Cửa sổ đang phát đã đóng, đã dừng chia sẻ màn hình.";
        }
        if (lower.includes("kết thúc bất ngờ") || lower.includes("unexpected")) {
          return "Luồng quay màn hình Windows kết thúc bất ngờ, đã dừng chia sẻ màn hình.";
        }
        return raw;
      };
      const noticeText = wasActiveNative
        ? formatStopNotice(trimmedReason)
        : null;

      if (noticeText) {
        clearStreamNoticeTimer();
        streamNoticeTimer = window.setTimeout(() => {
          streamNoticeTimer = null;
          set({ streamNotice: null });
        }, 5000);
      }

      set({
        isNativeScreenSharing: false,
        isScreenSharing: false,
        nativeScreenStats: null,
        ...(noticeText ? { streamNotice: noticeText } : {}),
      });
      syncParticipants();
    },

    setNativeScreenStats: (stats) => {
      set({ nativeScreenStats: stats });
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
    setScreenShareSeparateAudio: (enabled) =>
      set({ screenShareSeparateAudio: enabled }),
    setStreamLayoutMode: (mode) => set({ streamLayoutMode: mode }),
    setSpotlightStreamId: (streamId) => {
      if (!streamId) {
        const firstWatched = get().watchedStreamIds[0] ?? null;
        set({
          spotlightStreamId: null,
          spotlightTrackKey: null,
          watchingStreamId: firstWatched,
        });
        return;
      }
      const key = normalizeStreamKey(streamId);
      set({
        spotlightStreamId: key,
        spotlightTrackKey: key,
        watchingStreamId: key,
      });
    },
    setSpotlightTrackKey: (key) => get().setSpotlightStreamId(key),
    setShowVoiceStage: (show) => set({ showVoiceStage: show }),
    watchStream: (streamId) => {
      const key = normalizeStreamKey(streamId);
      if (!key) return;
      const state = get();
      if (state.watchedStreamIds.includes(key)) return;

      if (state.watchedStreamIds.length >= MAX_WATCHED_STREAMS) {
        clearStreamNoticeTimer();
        streamNoticeTimer = window.setTimeout(() => {
          streamNoticeTimer = null;
          set({ streamNotice: null });
        }, 4000);
        set({ streamNotice: MAX_WATCHED_STREAMS_TOAST });
        return;
      }

      const isFirstStream = state.watchedStreamIds.length === 0;
      const ownerId = extractOwnerIdFromStreamKey(key);
      const savedRaw = useSettingsStore.getState().streamVolumes[ownerId];
      const resolvedPercent =
        savedRaw !== undefined ? normalizeStreamVolumePercent(savedRaw) : 100;
      const prevAudio = state.streamAudioById[key];
      const volume = prevAudio ? prevAudio.volume : resolvedPercent / 100;
      const muted = !isFirstStream;

      const nextWatchedIds = [...state.watchedStreamIds, key];
      const nextWatchedKeys = {
        ...state.watchedStreamKeys,
        [key]: true,
      };
      const nextAudioById = {
        ...state.streamAudioById,
        [key]: { muted, volume },
      };
      const nextWatchingStreamId =
        state.spotlightStreamId ?? nextWatchedIds[0] ?? null;

      set({
        watchedStreamIds: nextWatchedIds,
        watchedStreamKeys: nextWatchedKeys,
        watchingStreamId: nextWatchingStreamId,
        streamAudioById: nextAudioById,
      });

      remoteAudioController.setVolume(
        `${ownerId}:screen_audio`,
        muted ? 0 : Math.round(volume * 100),
        state.isDeafened,
      );

      if (!activeRoom) return;
      if (key.endsWith(":camera")) {
        subscribeRemoteStream(activeRoom, key, true);
      } else {
        syncStreamSubscriptions(activeRoom, nextWatchedIds);
      }
      syncParticipants();
    },
    unwatchStream: (streamId) => {
      const key = normalizeStreamKey(streamId);
      if (!key) return;
      const state = get();
      const wasWatched =
        state.watchedStreamIds.includes(key) || Boolean(state.watchedStreamKeys[key]);
      if (wasWatched) {
        const nextWatchedIds = state.watchedStreamIds.filter((id) => id !== key);
        const nextWatchedKeys = buildWatchedKeyMap(nextWatchedIds);
        const nextSpotlight =
          state.spotlightStreamId === key
            ? (nextWatchedIds[0] ?? null)
            : state.spotlightStreamId;
        const nextWatchingStreamId =
          nextSpotlight ?? nextWatchedIds[0] ?? null;
        set({
          watchedStreamIds: nextWatchedIds,
          watchedStreamKeys: nextWatchedKeys,
          spotlightStreamId: nextSpotlight,
          spotlightTrackKey: nextSpotlight,
          watchingStreamId: nextWatchingStreamId,
        });
      }

      if (!activeRoom) return;
      const sepIndex = key.lastIndexOf(":");
      if (sepIndex <= 0) return;
      const participantId = key.slice(0, sepIndex);
      const source = key.slice(sepIndex + 1);

      if (source === "screen_share") {
        remoteAudioController.detach(`${participantId}:screen_audio`);
        syncStreamSubscriptions(activeRoom, get().watchedStreamIds);
      } else if (source === "camera" && useSettingsStore.getState().gamingMode) {
        const candidates = findRemotePublishersForStream(
          activeRoom,
          participantId,
        );
        for (const remote of candidates) {
          const { isScreenPublisher } = resolvePublisherOwner(
            activeRoom,
            remote,
          );
          if (!isScreenPublisher) {
            const camPub = remote.getTrackPublication(Track.Source.Camera);
            if (camPub instanceof RemoteTrackPublication) {
              camPub.setSubscribed(false);
            }
          }
        }
      }
      syncParticipants();
    },
    toggleWatchStream: (streamId) => {
      const key = normalizeStreamKey(streamId);
      if (!key) return;
      if (get().watchedStreamIds.includes(key)) {
        get().unwatchStream(key);
      } else {
        get().watchStream(key);
      }
    },
    unwatchAllStreams: () => {
      const currentIds = get().watchedStreamIds;
      for (const id of currentIds) {
        const ownerId = extractOwnerIdFromStreamKey(id);
        remoteAudioController.detach(`${ownerId}:screen_audio`);
      }
      set({
        watchedStreamIds: [],
        watchedStreamKeys: {},
        spotlightStreamId: null,
        spotlightTrackKey: null,
        watchingStreamId: null,
      });
      if (activeRoom) {
        syncStreamSubscriptions(activeRoom, []);
        syncParticipants();
      }
    },
    setStreamMuted: (streamId, muted) => {
      const key = normalizeStreamKey(streamId);
      const ownerId = extractOwnerIdFromStreamKey(key);
      const state = get();
      const prevAudio = state.streamAudioById[key];
      const savedRaw = useSettingsStore.getState().streamVolumes[ownerId];
      const resolvedPercent =
        savedRaw !== undefined ? normalizeStreamVolumePercent(savedRaw) : 100;
      const volume = prevAudio ? prevAudio.volume : resolvedPercent / 100;

      set({
        streamAudioById: {
          ...state.streamAudioById,
          [key]: { muted, volume },
        },
      });
      remoteAudioController.setVolume(
        `${ownerId}:screen_audio`,
        muted ? 0 : Math.round(volume * 100),
        state.isDeafened,
      );
    },
    startWatchingStream: (streamKey) => {
      get().watchStream(streamKey);
    },
    resubscribeStream: (streamKey) => {
      const key = normalizeStreamKey(streamKey);
      if (!activeRoom || !get().watchedStreamIds.includes(key)) return;
      subscribeRemoteStream(activeRoom, key, true);
      syncParticipants();
    },
    stopWatchingStream: (streamKey) => {
      get().unwatchStream(streamKey);
    },
    stopSelfStreamPreview: () => {
      const localId = activeRoom?.localParticipant.identity ?? null;
      const candidateKeys = new Set<string>();
      if (localId) {
        candidateKeys.add(`${localId}:screen_share`);
      }
      for (const item of get().videoTracks) {
        if (item.isLocal && item.source === "screen_share") {
          candidateKeys.add(item.key);
        }
      }
      for (const key of candidateKeys) {
        if (get().watchedStreamIds.includes(key)) {
          get().unwatchStream(key);
        }
      }
    },
    clearWatchedStreams: () => {
      get().unwatchAllStreams();
    },

    applyAudioDeviceChanges: async () => {
      const settings = useSettingsStore.getState();
      remoteAudioController.setMasterVolume(settings.masterOutputVolume);
      await remoteAudioController.setOutputDevice(settings.audioOutputId);
      void setSoundboardOutputDevice(settings.audioOutputId);
      if (!activeRoom) return;

      try {
        await activeRoom.switchActiveDevice(
          "audioinput",
          settings.audioInputId || "default",
        );
      } catch (err) {
        console.warn("Failed to switch active audio input device:", err);
      }

      try {
        await activeRoom.switchActiveDevice(
          "audiooutput",
          settings.audioOutputId || "default",
        );
      } catch (err) {
        console.warn("Failed to switch active audio output device:", err);
      }

      try {
        if (activeMicProcessor) {
          const oldProc = activeMicProcessor;
          activeMicProcessor = null;
          await oldProc.destroy().catch(() => {});
        }
        await attachMicProcessorIfPresent(
          activeRoom,
          shouldSuspendMicProcessor(get()),
        );
      } catch (err) {
        console.warn("Failed to re-attach mic processor after device change:", err);
      }
    },

    applyMicGainLive: () => {
      if (!isMobileBrowser()) {
        ensureMicProcessorConfig();
      }
    },

    applyMasterOutputVolumeLive: () => {
      const settings = useSettingsStore.getState();
      remoteAudioController.setMasterVolume(settings.masterOutputVolume);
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
      const mobile = isMobileBrowser();
      if (!mobile) {
        ensureMicProcessorConfig();
      }
      if (!activeRoom) return;

      const settings = useSettingsStore.getState();
      remoteAudioController.setMasterVolume(settings.masterOutputVolume);
      const pub = activeRoom.localParticipant.getTrackPublication(
        Track.Source.Microphone,
      );
      const track = pub?.track;
      if (track instanceof LocalAudioTrack) {
        try {
          if (typeof track.stopProcessor === "function") {
            await track.stopProcessor().catch(() => {});
          }
          if (activeMicProcessor) {
            const oldProc = activeMicProcessor;
            activeMicProcessor = null;
            await oldProc.destroy().catch(() => {});
          }
          await track.restartTrack(
            getMicCaptureOptions(
              settings.audioInputId,
              settings.aiNoiseSuppression,
            ),
          );
          if (!mobile) {
            await attachMicProcessorIfPresent(
              activeRoom,
              shouldSuspendMicProcessor(get()),
            );
          }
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
        prewarmRoom = new Room({ adaptiveStream: false, dynacast: true });
      }
      void prewarmRoom.prepareConnection(trimmed).catch(() => {
        if (prewarmedUrl === trimmed) {
          prewarmedUrl = null;
        }
      });
    },

    syncVoicePresenceToWs: () => {
      const state = get();
      if (
        state.connectionState === "connected" &&
        state.activeCallMode === "server" &&
        state.activeChannelId
      ) {
        wsClient.send({
          type: "voice_join",
          channel_id: state.activeChannelId,
          muted: state.isMuted,
          deafened: state.isDeafened,
        });
      }
    },

    clearStreamNotice: () => {
      clearStreamNoticeTimer();
      set({ streamNotice: null });
    },
    clearError: () => set({ error: null }),
  };
});
