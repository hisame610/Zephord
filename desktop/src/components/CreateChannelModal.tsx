import { FormEvent, useState } from "react";
import { Hash, Loader2, Volume2, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { ChannelKind } from "../types/api";

interface CreateChannelModalProps {
  serverId: string | null;
  defaultKind?: ChannelKind;
  onClose: () => void;
}

export function CreateChannelModal({
  serverId,
  defaultKind = "text",
  onClose,
}: CreateChannelModalProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ChannelKind>(defaultKind);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const token = useAuthStore((s) => s.token);
  const createChannel = useChatStore((s) => s.createChannel);

  if (!serverId) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !serverId) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Vui lòng nhập tên kênh.");
      return;
    }
    if (trimmed.length > 100) {
      setError("Tên kênh không được vượt quá 100 ký tự.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await createChannel(token, serverId, {
        name: trimmed,
        kind,
      });
      setName("");
      onClose();
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể tạo kênh."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">Tạo Kênh mới</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Loại kênh
            </label>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setKind("text")}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                  kind === "text"
                    ? "border-[#5865f2] bg-[#404249] text-white"
                    : "border-[#2b2d31] bg-[#2b2d31] text-[#b5bac1] hover:bg-[#383a40]"
                }`}
              >
                <Hash className="h-5 w-5 text-[#949ba4]" />
                <div>
                  <div className="text-sm font-medium">Kênh văn bản</div>
                  <div className="text-xs text-[#949ba4]">
                    Gửi tin nhắn, hình ảnh và trò chuyện trực tiếp
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setKind("voice")}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                  kind === "voice"
                    ? "border-[#5865f2] bg-[#404249] text-white"
                    : "border-[#2b2d31] bg-[#2b2d31] text-[#b5bac1] hover:bg-[#383a40]"
                }`}
              >
                <Volume2 className="h-5 w-5 text-[#949ba4]" />
                <div>
                  <div className="text-sm font-medium">Kênh thoại</div>
                  <div className="text-xs text-[#949ba4]">
                    Trò chuyện bằng giọng nói, camera và chia sẻ màn hình
                  </div>
                </div>
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Tên kênh
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder={kind === "text" ? "kênh-mới" : "Phòng họp"}
              className={`w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ${
                error
                  ? "ring-rose-500/80 focus:ring-rose-500"
                  : "ring-transparent focus:ring-[#5865f2]"
              }`}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-4 py-2 text-sm font-medium text-[#dbdee1] hover:underline"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 rounded-md bg-[#5865f2] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#4752c4] disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              Tạo Kênh
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
