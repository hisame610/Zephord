import { ChangeEvent, FormEvent, useEffect, useRef, useState } from "react";
import {
  Loader2,
  Music,
  Plus,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  hasPermission,
  PERM,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { removeSoundboardBuffer } from "../lib/sound";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import type { Role, ServerSound } from "../types/api";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";
import { ZephordSlider } from "./ui/ZephordSlider";

interface SoundboardPopoverProps {
  serverId: string;
  channelId: string;
  onClose: () => void;
  onPlaySoundOverride?: (sound: ServerSound) => void;
  allowServerSwitch?: boolean;
  onChangeServerId?: (serverId: string) => void;
}

const EMPTY_SOUNDS: ServerSound[] = [];
const EMPTY_ROLES: Role[] = [];
const MAX_SOUND_BYTES = 1024 * 1024;
const QUICK_SOUND_EMOJIS = ["🔊", "😂", "🔥", "👏", "💀", "🎉", "🎺", "🥁"];

export function SoundboardPopover({
  serverId,
  channelId,
  onClose,
  onPlaySoundOverride,
  allowServerSwitch = false,
  onChangeServerId,
}: SoundboardPopoverProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);

  const sounds = useChatStore(
    (s) => s.soundsByServer[serverId] ?? EMPTY_SOUNDS,
  );
  const roles = useChatStore(
    (s) => s.rolesByServer[serverId] ?? EMPTY_ROLES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);
  const servers = useChatStore((s) => s.servers);
  const loadServerSounds = useChatStore((s) => s.loadServerSounds);
  const playSound = useChatStore((s) => s.playSound);

  const soundboardVolume = useSettingsStore((s) => s.soundboardVolume);
  const soundboardMuted = useSettingsStore((s) => s.soundboardMuted);
  const setSoundboardVolume = useSettingsStore((s) => s.setSoundboardVolume);
  const toggleSoundboardMuted = useSettingsStore(
    (s) => s.toggleSoundboardMuted,
  );

  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🔊");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteSound, setConfirmDeleteSound] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const server = servers.find((s) => s.id === serverId) ?? null;
  const { isEffectiveOwner, basePerms } = resolveEffectiveServerPermissions(
    server,
    currentUserId,
    roles,
    rolePreview,
  );
  const canManageAll = Boolean(
    server &&
      (isEffectiveOwner ||
        hasPermission(basePerms, PERM.ADMINISTRATOR) ||
        hasPermission(basePerms, PERM.MANAGE_SOUNDBOARD) ||
        hasPermission(basePerms, PERM.MANAGE_SERVER)),
  );

  useEffect(() => {
    if (token) {
      void loadServerSounds(token, serverId);
    }
  }, [token, serverId, loadServerSounds]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (confirmDeleteSound) return;
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmDeleteSound) {
        onClose();
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, confirmDeleteSound]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);

    if (file.size === 0) {
      setError("Tệp âm thanh bị rỗng.");
      return;
    }
    if (file.size > MAX_SOUND_BYTES) {
      setError("Âm thanh Soundboard không được vượt quá 1MB.");
      return;
    }
    const lower = file.name.toLowerCase();
    if (
      !lower.endsWith(".mp3") &&
      !lower.endsWith(".ogg") &&
      !lower.endsWith(".wav")
    ) {
      setError("Chỉ hỗ trợ định dạng .mp3, .ogg hoặc .wav.");
      return;
    }

    setSelectedFile(file);
    if (!name.trim()) {
      const stem = file.name.replace(/\.[^.]+$/, "").slice(0, 40);
      setName(stem);
    }
  };

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || uploading) return;
    if (!selectedFile) {
      setError("Vui lòng chọn tệp âm thanh (.mp3, .ogg hoặc .wav).");
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Vui lòng nhập tên âm thanh.");
      return;
    }

    setUploading(true);
    setError(null);
    try {
      await api.uploadSound(token, serverId, {
        name: trimmedName,
        emoji: emoji.trim() || "🔊",
        file: selectedFile,
      });
      await loadServerSounds(token, serverId);
      setName("");
      setEmoji("🔊");
      setSelectedFile(null);
      setShowAddForm(false);
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể tải âm thanh lên."));
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (soundId: string) => {
    if (!token || deletingId) return;
    setDeletingId(soundId);
    setError(null);
    try {
      await api.deleteSound(token, serverId, soundId);
      removeSoundboardBuffer(soundId);
      await loadServerSounds(token, serverId);
      setConfirmDeleteSound(null);
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể xóa âm thanh."));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      className="fixed bottom-24 left-16 z-50 flex max-h-[70vh] w-80 flex-col overflow-hidden rounded-xl border border-purple-500/25 bg-[#161122] shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-purple-500/15 bg-[#1c152b] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Music className="h-4 w-4 shrink-0 text-[#e879f9]" />
          <span className="text-xs font-bold text-white">Soundboard</span>
          <span className="text-[11px] text-[#9a8ec2]">
            ({sounds.length}/24)
          </span>
        </div>
        <div className="flex items-center gap-1">
          {canManageAll && !onPlaySoundOverride && (
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              disabled={sounds.length >= 24 && !showAddForm}
              className="btn-accent-gradient inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              Thêm
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#2b2d31] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {allowServerSwitch && servers.length > 1 && onChangeServerId && (
        <div className="flex gap-1 overflow-x-auto border-b border-[#2b2d31] bg-[#161122] px-2.5 py-1.5">
          {servers.map((srv) => (
            <button
              key={srv.id}
              type="button"
              onClick={() => onChangeServerId(srv.id)}
              className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                srv.id === serverId
                  ? "bg-[#b545f0] text-white"
                  : "bg-[#251c38] text-[#b4a7d6] hover:text-white"
              }`}
            >
              {srv.name}
            </button>
          ))}
        </div>
      )}

      {/* Personal Soundboard Volume */}
      <div className="flex items-center gap-2 border-b border-[#2b2d31] bg-[#232428] px-3.5 py-2">
        <button
          type="button"
          onClick={toggleSoundboardMuted}
          title={
            soundboardMuted
              ? "Bật lại tiếng Soundboard"
              : "Tắt tiếng Soundboard cho riêng bạn"
          }
          className={`rounded p-1 transition hover:bg-[#35373c] ${
            soundboardMuted ? "text-rose-400" : "text-[#b5bac1] hover:text-white"
          }`}
        >
          {soundboardMuted || soundboardVolume === 0 ? (
            <VolumeX className="h-4 w-4" />
          ) : (
            <Volume2 className="h-4 w-4" />
          )}
        </button>
        <ZephordSlider
          min={0}
          max={100}
          value={soundboardMuted ? 0 : soundboardVolume}
          onChange={setSoundboardVolume}
          ariaLabel="Âm lượng Soundboard"
          className="min-w-0 flex-1"
        />
        <span className="w-8 text-right font-mono text-[10px] text-[#b5bac1]">
          {soundboardMuted ? 0 : soundboardVolume}%
        </span>
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      {/* Upload Form */}
      {showAddForm && (
        <form
          noValidate
          onSubmit={handleUpload}
          className="space-y-2.5 border-b border-[#2b2d31] bg-[#2b2d31] p-3"
        >
          <div className="flex gap-2">
            <input
              type="text"
              value={emoji}
              onChange={(e) => setEmoji(e.target.value)}
              maxLength={16}
              className="w-12 rounded border border-purple-500/20 bg-[#120d1d] px-2 py-1.5 text-center text-sm text-white outline-none focus:border-[#d946ef]"
              title="Emoji"
            />
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder="Tên âm thanh (tối đa 40 ký tự)"
              className="min-w-0 flex-1 rounded border border-purple-500/20 bg-[#120d1d] px-2.5 py-1.5 text-xs text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef]"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {QUICK_SOUND_EMOJIS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setEmoji(item)}
                className={`rounded px-1.5 py-0.5 text-xs ${
                  emoji === item
                    ? "btn-accent-gradient text-white"
                    : "bg-[#1c152b] hover:bg-[#251c38]"
                }`}
              >
                {item}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.ogg,.wav,audio/mpeg,audio/ogg,audio/wav"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-w-0 flex-1 truncate rounded border border-dashed border-purple-500/35 bg-[#120d1d] px-2.5 py-1.5 text-left text-[11px] text-[#c4b5fd] hover:border-[#d946ef] hover:text-white"
            >
              {selectedFile
                ? selectedFile.name
                : "Chọn file .mp3 / .ogg / .wav (<= 1MB)"}
            </button>

            <button
              type="submit"
              disabled={!selectedFile || !name.trim() || uploading}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-[#23a55a] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
            >
              {uploading && <Loader2 className="h-3 w-3 animate-spin" />}
              Tải lên
            </button>
          </div>
        </form>
      )}

      {/* Sound Grid */}
      <div className="flex-1 overflow-y-auto p-3">
        {sounds.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#949ba4]">
            {canManageAll && !onPlaySoundOverride ? (
              <>
                Chưa có âm thanh nào. Bấm <strong>Thêm</strong> để tải lên
                file MP3/OGG/WAV (tối đa 1MB).
              </>
            ) : (
              "Chưa có âm thanh nào trong Soundboard."
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {sounds.map((sound) => {
              const canDelete =
                sound.uploaded_by === currentUserId || canManageAll;
              return (
                <div key={sound.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      if (onPlaySoundOverride) {
                        onPlaySoundOverride(sound);
                      } else {
                        playSound(serverId, channelId, sound.id);
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-lg border border-purple-500/15 bg-[#1c152b] px-2.5 py-2 text-left text-xs font-medium text-[#ede9fe] transition hover:border-[#d946ef] hover:bg-[#251c38] hover:text-white active:scale-95"
                    title={`Phát ${sound.name}`}
                  >
                    <span className="shrink-0 text-base leading-none">
                      {sound.emoji || "🔊"}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {sound.name}
                    </span>
                  </button>

                  {canDelete && (
                    <button
                      type="button"
                      disabled={deletingId === sound.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteSound({
                          id: sound.id,
                          name: sound.name,
                        });
                      }}
                      title="Xóa âm thanh"
                      className={`absolute -top-1.5 -right-1.5 rounded-full border border-[#1e1f22] bg-[#232428] p-1 text-[#949ba4] shadow hover:text-rose-400 ${
                        deletingId === sound.id
                          ? "block"
                          : "hidden group-hover:block group-focus-within:block"
                      }`}
                    >
                      {deletingId === sound.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ZephordConfirmModal
        open={confirmDeleteSound !== null}
        variant="danger"
        loading={Boolean(
          confirmDeleteSound && deletingId === confirmDeleteSound.id,
        )}
        title="Xóa âm thanh?"
        description={`Bạn có chắc chắn muốn xóa âm thanh "${confirmDeleteSound?.name ?? ""}" khỏi Soundboard không?`}
        confirmLabel="Xóa âm thanh"
        onCancel={() => {
          if (!deletingId) setConfirmDeleteSound(null);
        }}
        onConfirm={() => {
          if (confirmDeleteSound) {
            void handleDelete(confirmDeleteSound.id);
          }
        }}
      />
    </div>
  );
}
