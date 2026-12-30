import { ChangeEvent, DragEvent, FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2, Pencil, Smile, Trash2, Upload, X } from "lucide-react";
import { ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { EMPTY_EMOJI_IDS, isEmojiAnimated, useEmojiStore } from "../stores/emojiStore";
import type { ServerEmoji, ServerMember } from "../types/api";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const MAX_EMOJI_BYTES = 512 * 1024;
const MAX_EMOJIS_PER_SERVER = 50;
const EMOJI_NAME_REGEX = /^[a-zA-Z0-9_]{2,32}$/;
const EMPTY_MEMBERS: ServerMember[] = [];

function suggestEmojiNameFromFile(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "");
  const sanitized = base
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return sanitized;
}

function isSupportedEmojiFile(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type === "image/png" || type === "image/webp" || type === "image/gif") {
    return true;
  }
  return /\.(png|webp|gif)$/i.test(file.name);
}

function formatEmojiError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 409) {
    return "Tên emoji này đã tồn tại trong máy chủ. Vui lòng chọn tên khác.";
  }
  return formatVietnameseError(err, fallback);
}

interface ServerEmojisPanelProps {
  serverId: string;
  canManage?: boolean;
}

export function ServerEmojisPanel({
  serverId,
  canManage = true,
}: ServerEmojisPanelProps) {
  const token = useAuthStore((s) => s.token);
  const emojiIds = useEmojiStore(
    (s) => s.emojiIdsByServer[serverId] ?? EMPTY_EMOJI_IDS,
  );
  const emojisById = useEmojiStore((s) => s.emojisById);
  const isServerEmojisLoaded = useEmojiStore((s) =>
    Boolean(s.loadedServerIds[serverId]),
  );
  const fetchServerEmojis = useEmojiStore((s) => s.fetchServerEmojis);
  const uploadServerEmoji = useEmojiStore((s) => s.uploadServerEmoji);
  const renameEmoji = useEmojiStore((s) => s.renameEmoji);
  const deleteServerEmoji = useEmojiStore((s) => s.deleteServerEmoji);
  const members = useChatStore(
    (s) => s.membersByServer[serverId] ?? EMPTY_MEMBERS,
  );

  const memberNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of members) {
      map[m.user_id] = m.display_name || m.username;
    }
    return map;
  }, [members]);

  const serverEmojis = useMemo(
    () =>
      emojiIds
        .map((id) => emojisById[id])
        .filter((e): e is ServerEmoji => Boolean(e)),
    [emojiIds, emojisById],
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadLockRef = useRef(false);
  const renameLockRef = useRef(false);
  const deleteLockRef = useRef(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [emojiName, setEmojiName] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteEmoji, setConfirmDeleteEmoji] =
    useState<ServerEmoji | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!token || !serverId || isServerEmojisLoaded) return;
    void fetchServerEmojis(serverId, token);
  }, [token, serverId, isServerEmojisLoaded, fetchServerEmojis]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [selectedFile]);

  const handlePickFile = (file: File | null) => {
    setError(null);
    setSuccessMsg(null);
    if (!file) return;
    if (serverEmojis.length >= MAX_EMOJIS_PER_SERVER) {
      setError(
        `Máy chủ đã đạt giới hạn tối đa ${MAX_EMOJIS_PER_SERVER} emoji tùy chỉnh.`,
      );
      return;
    }

    if (!isSupportedEmojiFile(file)) {
      setError("Chỉ hỗ trợ ảnh định dạng PNG, WebP hoặc GIF.");
      return;
    }
    if (file.size === 0) {
      setError("Tệp ảnh bị rỗng.");
      return;
    }
    if (file.size > MAX_EMOJI_BYTES) {
      setError("Tệp ảnh emoji vượt quá giới hạn tối đa 512 KB.");
      return;
    }

    setSelectedFile(file);
    if (!emojiName.trim()) {
      const suggested = suggestEmojiNameFromFile(file.name);
      if (suggested) {
        setEmojiName(suggested);
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    handlePickFile(file);
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    handlePickFile(file);
  };

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (uploadLockRef.current) return;
    setError(null);
    setSuccessMsg(null);

    if (serverEmojis.length >= MAX_EMOJIS_PER_SERVER) {
      setError(
        `Máy chủ đã đạt giới hạn tối đa ${MAX_EMOJIS_PER_SERVER} emoji tùy chỉnh.`,
      );
      return;
    }

    const cleanName = emojiName.trim();
    if (!EMOJI_NAME_REGEX.test(cleanName)) {
      setError(
        "Tên emoji phải dài từ 2 đến 32 ký tự và chỉ chứa chữ cái không dấu, số hoặc dấu gạch dưới (_).",
      );
      return;
    }

    if (!selectedFile) {
      setError("Vui lòng chọn tệp ảnh emoji để tải lên.");
      return;
    }

    uploadLockRef.current = true;
    setUploading(true);
    try {
      await uploadServerEmoji(serverId, cleanName, selectedFile);
      setSelectedFile(null);
      setEmojiName("");
      setSuccessMsg(`Đã tải lên emoji :${cleanName}: thành công.`);
    } catch (err) {
      setError(formatEmojiError(err, "Không thể tải lên emoji tùy chỉnh."));
    } finally {
      uploadLockRef.current = false;
      setUploading(false);
    }
  };

  const startRename = (emoji: ServerEmoji) => {
    setError(null);
    setSuccessMsg(null);
    setEditingId(emoji.id);
    setEditingName(emoji.name);
  };

  const cancelRename = () => {
    if (renameLockRef.current) return;
    setEditingId(null);
    setEditingName("");
  };

  const handleRenameSubmit = async (emoji: ServerEmoji) => {
    if (renameLockRef.current) return;
    setError(null);
    setSuccessMsg(null);

    const cleanName = editingName.trim();
    if (cleanName === emoji.name) {
      setEditingId(null);
      setEditingName("");
      return;
    }
    if (!EMOJI_NAME_REGEX.test(cleanName)) {
      setError(
        "Tên emoji phải dài từ 2 đến 32 ký tự và chỉ chứa chữ cái không dấu, số hoặc dấu gạch dưới (_).",
      );
      return;
    }

    renameLockRef.current = true;
    setRenamingId(emoji.id);
    try {
      await renameEmoji(token, serverId, emoji.id, cleanName);
      setEditingId(null);
      setEditingName("");
      setSuccessMsg(`Đã đổi tên emoji thành :${cleanName}:.`);
    } catch (err) {
      setError(formatEmojiError(err, "Không thể đổi tên emoji."));
    } finally {
      renameLockRef.current = false;
      setRenamingId(null);
    }
  };

  const handleRenameKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    emoji: ServerEmoji,
  ) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void handleRenameSubmit(emoji);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelRename();
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteEmoji || deleteLockRef.current) return;
    const target = confirmDeleteEmoji;
    setError(null);
    setSuccessMsg(null);
    deleteLockRef.current = true;
    setDeletingId(target.id);
    try {
      await deleteServerEmoji(serverId, target.id);
      setSuccessMsg(`Đã xóa emoji :${target.name}:.`);
      setConfirmDeleteEmoji(null);
    } catch (err) {
      setError(formatEmojiError(err, "Không thể xóa emoji."));
    } finally {
      deleteLockRef.current = false;
      setDeletingId(null);
    }
  };

  const atLimit = serverEmojis.length >= MAX_EMOJIS_PER_SERVER;

  return (
    <div className="flex-1 overflow-y-auto bg-[#130d1f] p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-500/30 bg-[#1e162e] px-4 py-3">
        <div>
          <p className="text-sm font-semibold text-white">
            Emoji tùy chỉnh của máy chủ
          </p>
          <p className="mt-0.5 text-xs text-[#c4b5fd]">
            Định dạng PNG, WebP, GIF • Tối đa 512 KB • Tên 2–32 ký tự (chữ không dấu, số, _)
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            atLimit
              ? "bg-rose-500/20 text-rose-200"
              : "bg-[#d946ef]/20 text-[#f0abfc]"
          }`}
        >
          Đã dùng {serverEmojis.length} / {MAX_EMOJIS_PER_SERVER} emoji
        </span>
      </div>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs text-emerald-200">
          <Check className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Upload Form (chỉ hiện với Chủ máy chủ / Quản trị) */}
      {canManage && (
      <form
        onSubmit={(e) => void handleUpload(e)}
        className={`mb-6 rounded-xl border border-purple-500/30 bg-[#1e162e] p-4 ${
          atLimit ? "opacity-75" : ""
        }`}
      >
        {atLimit && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              Máy chủ đã đạt giới hạn tối đa {MAX_EMOJIS_PER_SERVER} / {MAX_EMOJIS_PER_SERVER} emoji. Hãy xóa bớt emoji cũ trước khi tải lên emoji mới.
            </span>
          </div>
        )}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          {/* Dropzone / File Picker */}
          <div
            onDragOver={(e) => {
              if (atLimit || uploading) return;
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              if (atLimit || uploading) {
                e.preventDefault();
                return;
              }
              handleDrop(e);
            }}
            onClick={() => {
              if (!atLimit && !uploading) fileInputRef.current?.click();
            }}
            className={`relative flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-xl border-2 border-dashed transition ${
              atLimit || uploading
                ? "cursor-not-allowed border-purple-500/20 bg-[#130d1f] opacity-50"
                : isDragging
                  ? "cursor-pointer border-[#e879f9] bg-[#d946ef]/15"
                  : "cursor-pointer border-purple-500/35 bg-[#130d1f] hover:border-[#e879f9]"
            }`}
            title={atLimit ? "Đã đạt giới hạn emoji" : "Chọn hoặc kéo thả ảnh emoji"}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/webp,image/gif"
              disabled={atLimit || uploading}
              onChange={handleFileChange}
              className="hidden"
            />
            {previewUrl ? (
              <>
                <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-[#0f0b18] ring-1 ring-purple-500/25">
                  <img
                    src={previewUrl}
                    alt="Xem trước emoji"
                    className="h-8 w-8 object-contain"
                  />
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedFile(null);
                  }}
                  title="Bỏ chọn ảnh"
                  className="absolute -top-2 -right-2 rounded-full bg-[#161122] p-1 text-[#c4b5fd] ring-1 ring-purple-500/40 hover:bg-rose-500 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </>
            ) : (
              <>
                <Upload className="mb-1 h-5 w-5 text-[#e879f9]" />
                <span className="px-1 text-center text-[10px] font-medium text-[#c4b5fd]">
                  Chọn ảnh
                </span>
              </>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#c4b5fd]">
                Tên Emoji (gõ <span className="font-mono text-[#e879f9]">:ten:</span> trong chat)
              </label>
              <div className="flex items-center rounded-lg border border-purple-500/25 bg-[#161122] px-3 py-2 focus-within:border-[#e879f9]">
                <span className="mr-1 font-mono text-sm text-[#949ba4]">:</span>
                <input
                  type="text"
                  value={emojiName}
                  disabled={atLimit || uploading}
                  onChange={(e) => setEmojiName(e.target.value)}
                  maxLength={32}
                  placeholder="vd: pepe_vui"
                  className="min-w-0 flex-1 bg-transparent font-mono text-sm text-white placeholder-[#6d6f78] outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
                <span className="ml-1 font-mono text-sm text-[#949ba4]">:</span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="truncate text-xs text-[#949ba4]">
                {selectedFile
                  ? `${selectedFile.name} (${Math.max(1, Math.round(selectedFile.size / 1024))} KB)`
                  : "Chưa chọn tệp ảnh nào"}
              </span>

              <button
                type="submit"
                disabled={uploading || atLimit || !selectedFile}
                className="btn-accent-gradient flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Smile className="h-3.5 w-3.5" />
                )}
                <span>{uploading ? "Đang tải lên..." : "Tải lên Emoji"}</span>
              </button>
            </div>
          </div>
        </div>
      </form>
      )}

      {/* Emoji List */}
      {serverEmojis.length === 0 ? (
        <div className="rounded-xl border border-dashed border-purple-500/25 py-12 text-center text-sm text-[#949ba4]">
          Máy chủ chưa có emoji tùy chỉnh nào. Hãy tải lên emoji đầu tiên!
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {serverEmojis.map((emoji) => {
            const isDeleting = deletingId === emoji.id;
            const isEditing = editingId === emoji.id;
            const isRenaming = renamingId === emoji.id;
            const animated = isEmojiAnimated(emoji);

            return (
              <div
                key={emoji.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-purple-500/30 bg-[#1e162e] px-3.5 py-2.5 transition hover:border-purple-400/60"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#130d1f] p-1">
                    <img
                      src={emoji.image_url}
                      alt={`:${emoji.name}:`}
                      className="h-8 w-8 object-contain"
                      draggable={false}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center rounded-md border border-[#e879f9]/60 bg-[#130d1f] px-2 py-1">
                          <span className="font-mono text-xs text-[#949ba4]">:</span>
                          <input
                            type="text"
                            autoFocus
                            value={editingName}
                            disabled={isRenaming}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => handleRenameKeyDown(e, emoji)}
                            maxLength={32}
                            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-white outline-none"
                          />
                          <span className="font-mono text-xs text-[#949ba4]">:</span>
                        </div>
                        <button
                          type="button"
                          disabled={isRenaming}
                          onClick={() => void handleRenameSubmit(emoji)}
                          title="Lưu tên mới"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-emerald-500/20 text-emerald-300 transition hover:bg-emerald-500/35 disabled:opacity-50"
                        >
                          {isRenaming ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isRenaming}
                          onClick={cancelRename}
                          title="Hủy đổi tên"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-purple-500/15 text-[#c4b5fd] transition hover:bg-purple-500/30 disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-mono text-sm font-semibold text-white">
                            :{emoji.name}:
                          </span>
                          {animated && (
                            <span className="rounded bg-[#d946ef]/25 px-1.5 py-0.5 text-[10px] font-bold text-[#f0abfc]">
                              Động
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[11px] text-[#949ba4]">
                          {emoji.uploaded_by && memberNameById[emoji.uploaded_by]
                            ? `Tải lên bởi ${memberNameById[emoji.uploaded_by]}`
                            : `Tạo lúc ${new Date(emoji.created_at).toLocaleDateString("vi-VN")}`}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {canManage && !isEditing && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isDeleting || isRenaming}
                      onClick={() => startRename(emoji)}
                      title={`Đổi tên :${emoji.name}:`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-purple-500/20 hover:text-white disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting || isRenaming}
                      onClick={() => setConfirmDeleteEmoji(emoji)}
                      title={`Xóa :${emoji.name}:`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-50"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ZephordConfirmModal
        open={Boolean(confirmDeleteEmoji)}
        title="Xóa Emoji tùy chỉnh"
        description={`Bạn có chắc muốn xóa emoji :${confirmDeleteEmoji?.name ?? ""}: khỏi máy chủ không? Hành động này không thể hoàn tác.`}
        variant="danger"
        confirmLabel="Xóa Emoji"
        cancelLabel="Hủy"
        loading={Boolean(deletingId)}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deletingId) setConfirmDeleteEmoji(null);
        }}
      />
    </div>
  );
}
