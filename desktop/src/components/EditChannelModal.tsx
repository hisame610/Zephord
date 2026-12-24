import { FormEvent, useEffect, useState } from "react";
import { Hash, Loader2, Shield, Trash2, Volume2, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Channel } from "../types/api";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

interface EditChannelModalProps {
  channel: Channel | null;
  onClose: () => void;
  onOpenPermissions: (channel: Channel) => void;
}

export function EditChannelModal({
  channel,
  onClose,
  onOpenPermissions,
}: EditChannelModalProps) {
  const token = useAuthStore((s) => s.token);
  const updateChannel = useChatStore((s) => s.updateChannel);
  const deleteChannel = useChatStore((s) => s.deleteChannel);

  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!channel) return;
    setName(channel.name);
    setTopic(channel.topic ?? "");
    setError(null);
    setSaving(false);
    setDeleting(false);
    setConfirmDeleteOpen(false);
  }, [channel]);

  useEffect(() => {
    if (!channel || confirmDeleteOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [channel, confirmDeleteOpen, onClose]);

  if (!channel) return null;

  const isTextChannel = channel.kind === "text";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Vui lòng nhập tên kênh.");
      return;
    }
    if (trimmedName.length > 100) {
      setError("Tên kênh không được vượt quá 100 ký tự.");
      return;
    }

    const trimmedTopic = topic.trim();
    if (isTextChannel && trimmedTopic.length > 500) {
      setError("Chủ đề kênh không được vượt quá 500 ký tự.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await updateChannel(token, channel.id, {
        name: trimmedName,
        ...(isTextChannel ? { topic: trimmedTopic || null } : {}),
      });
      onClose();
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể cập nhật kênh."));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!token) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteChannel(token, channel.id);
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err) {
      setConfirmDeleteOpen(false);
      setError(formatVietnameseError(err, "Không thể xóa kênh."));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        onClick={() => {
          if (!saving && !deleting) onClose();
        }}
      >
        <div
          className="w-full max-w-lg rounded-2xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              {isTextChannel ? (
                <Hash className="h-5 w-5 shrink-0 text-[#e879f9]" />
              ) : (
                <Volume2 className="h-5 w-5 shrink-0 text-[#23a55a]" />
              )}
              <h2 className="truncate text-lg font-bold text-white">
                Chỉnh sửa kênh
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={saving || deleting}
              className="rounded-lg p-1 text-[#949ba4] transition hover:bg-[#404249] hover:text-white disabled:opacity-50"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-[#b5bac1]">
                Tên kênh
              </label>
              <input
                type="text"
                maxLength={100}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={isTextChannel ? "tên-kênh" : "Tên phòng thoại"}
                className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none focus:border-[#5865f2]"
              />
            </div>

            {isTextChannel && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wide text-[#b5bac1]">
                    Chủ đề kênh
                  </label>
                  <span
                    className={`font-mono text-[11px] ${
                      topic.length > 480 ? "text-amber-300" : "text-[#949ba4]"
                    }`}
                  >
                    {topic.length}/500
                  </span>
                </div>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={topic}
                  onChange={(e) => {
                    setTopic(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Hướng dẫn hoặc mô tả ngắn gọn mục đích của kênh..."
                  className="w-full resize-none rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none focus:border-[#5865f2]"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#3f4147]/80 bg-[#2b2d31] px-3.5 py-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  Phân quyền truy cập kênh
                </div>
                <div className="text-[11px] text-[#949ba4]">
                  Tùy chỉnh vai trò nào được xem, nhắn tin hoặc kết nối vào kênh này.
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = channel;
                  onClose();
                  onOpenPermissions(target);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#b545f0]/45 bg-[#b545f0]/15 px-3 py-1.5 text-xs font-semibold text-[#f0abfc] transition hover:bg-[#b545f0]/25"
              >
                <Shield className="h-3.5 w-3.5" />
                Phân quyền kênh
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1e1f22] pt-4">
              <button
                type="button"
                disabled={saving || deleting}
                onClick={() => setConfirmDeleteOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 hover:text-rose-200 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Xóa kênh
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || deleting}
                  onClick={onClose}
                  className="rounded-lg px-4 py-2 text-xs font-semibold text-[#dbdee1] hover:underline disabled:opacity-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving || deleting}
                  className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Lưu thay đổi
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      <ZephordConfirmModal
        open={confirmDeleteOpen}
        title="Xóa kênh"
        description={`Bạn có chắc chắn muốn xóa ${
          isTextChannel ? `kênh #${channel.name}` : `phòng thoại "${channel.name}"`
        } không? Toàn bộ tin nhắn và dữ liệu trong kênh này sẽ bị xóa vĩnh viễn và không thể khôi phục.`}
        confirmLabel="Xóa kênh"
        cancelLabel="Hủy"
        variant="danger"
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deleting) setConfirmDeleteOpen(false);
        }}
      />
    </>
  );
}
