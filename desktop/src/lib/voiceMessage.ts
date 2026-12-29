export const MAX_VOICE_MESSAGE_SECS = 60;
export const MIN_VOICE_MESSAGE_SECS = 1;

export type VoiceMessageExt = "webm" | "ogg" | "m4a";

export interface SupportedVoiceMime {
  mimeType: string;
  ext: VoiceMessageExt;
}

export interface VoiceMessageMeta {
  isVoiceMessage: boolean;
  durationSecs: number | null;
}

const VOICE_MIME_CANDIDATES: readonly SupportedVoiceMime[] = [
  { mimeType: "audio/webm;codecs=opus", ext: "webm" },
  { mimeType: "audio/webm", ext: "webm" },
  { mimeType: "audio/ogg;codecs=opus", ext: "ogg" },
  { mimeType: "audio/mp4", ext: "m4a" },
];

const VOICE_FILENAME_REGEX =
  /^voice-\d+-(\d+)s\.(webm|ogg|opus|m4a|mp4|mp3|wav)$/i;

const AUDIO_EXT_REGEX = /\.(mp3|wav|ogg|opus|m4a|aac|flac)$/i;

export function pickSupportedVoiceMime(): SupportedVoiceMime | null {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return null;
  }
  for (const candidate of VOICE_MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
      return candidate;
    }
  }
  return null;
}

export function buildVoiceMessageFilename(
  durationSecs: number,
  ext: string,
): string {
  const safeSecs = Number.isFinite(durationSecs)
    ? Math.round(durationSecs)
    : MIN_VOICE_MESSAGE_SECS;
  const clampedSecs = Math.min(
    MAX_VOICE_MESSAGE_SECS,
    Math.max(MIN_VOICE_MESSAGE_SECS, safeSecs),
  );
  const cleanExt = ext.replace(/^\./, "").trim().toLowerCase() || "webm";
  return `voice-${Date.now()}-${clampedSecs}s.${cleanExt}`;
}

export function parseVoiceMessageMeta(
  filename: string,
  mimeType?: string | null,
): VoiceMessageMeta {
  if (!filename) {
    return { isVoiceMessage: false, durationSecs: null };
  }
  const normalizedMime = mimeType?.trim().toLowerCase() ?? "";
  if (normalizedMime.startsWith("image/") || normalizedMime.startsWith("text/")) {
    return { isVoiceMessage: false, durationSecs: null };
  }
  const basename = filename.split(/[\\/]/).pop() ?? filename;
  const match = VOICE_FILENAME_REGEX.exec(basename);
  if (!match) {
    return { isVoiceMessage: false, durationSecs: null };
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { isVoiceMessage: false, durationSecs: null };
  }
  return { isVoiceMessage: true, durationSecs: parsed };
}

export function isAudioAttachment(
  filename: string,
  mimeType?: string | null,
): boolean {
  const normalizedMime = mimeType?.trim().toLowerCase() ?? "";
  if (normalizedMime.startsWith("audio/")) {
    return true;
  }
  if (parseVoiceMessageMeta(filename, mimeType).isVoiceMessage) {
    return true;
  }
  const basename = filename.split(/[\\/]/).pop() ?? filename;
  return AUDIO_EXT_REGEX.test(basename);
}

export function formatVoiceDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

type VoicePlaybackListener = (activeId: string) => void;
const voicePlaybackListeners = new Set<VoicePlaybackListener>();

export function notifyVoicePlaybackStart(playerId: string): void {
  for (const listener of voicePlaybackListeners) {
    listener(playerId);
  }
}

export function subscribeVoicePlaybackStart(
  listener: VoicePlaybackListener,
): () => void {
  voicePlaybackListeners.add(listener);
  return () => {
    voicePlaybackListeners.delete(listener);
  };
}

export function buildDeterministicWaveform(
  seed: string,
  barCount = 28,
): number[] {
  const count = Math.max(1, Math.floor(barCount));
  const input = seed || "voice";
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const bars: number[] = [];
  for (let i = 0; i < count; i += 1) {
    hash = Math.imul(hash ^ (i + 1), 1664525) + 1013904223;
    const raw = ((hash >>> 0) % 1000) / 1000;
    const envelope = Math.sin(((i + 0.5) / count) * Math.PI);
    const height = 0.22 + (0.28 * envelope + 0.5 * raw);
    bars.push(Math.min(1, Math.max(0.22, Number(height.toFixed(3)))));
  }
  return bars;
}

export function isSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return true;
  }
  return trimmed.startsWith("/") && !trimmed.startsWith("//");
}

export function formatPollPreviewText(question: string): string {
  const trimmed = question.trim();
  const clipped = trimmed.length > 80 ? `${trimmed.slice(0, 80)}…` : trimmed;
  return clipped ? `Bình chọn: ${clipped}` : "Bình chọn";
}

export function formatMessagePreviewText(
  content: string,
  attachments?: ReadonlyArray<{
    filename: string;
    content_type?: string | null;
  }> | null,
  poll?: { question: string } | null,
): string {
  if (poll) {
    return formatPollPreviewText(poll.question);
  }
  if (content.trim()) {
    return content;
  }
  if (attachments && attachments.length > 0) {
    const audioAtt = attachments.find((att) =>
      isAudioAttachment(att.filename, att.content_type),
    );
    if (audioAtt) {
      const meta = parseVoiceMessageMeta(
        audioAtt.filename,
        audioAtt.content_type,
      );
      return meta.durationSecs !== null
        ? `Tin nhắn thoại (${formatVoiceDuration(meta.durationSecs)})`
        : "Tin nhắn thoại";
    }
  }
  return "[Tệp đính kèm]";
}
