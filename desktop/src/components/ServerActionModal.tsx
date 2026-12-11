import { FormEvent, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";

interface ServerActionModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ServerActionModal({ isOpen, onClose }: ServerActionModalProps) {
  const [tab, setTab] = useState<"create" | "join">("create");
  const [serverName, setServerName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const token = useAuthStore((s) => s.token);
  const createServer = useChatStore((s) => s.createServer);
  const joinServerByInvite = useChatStore((s) => s.joinServerByInvite);

  if (!isOpen) return null;

  const handleClose = () => {
    setError(null);
    setServerName("");
    setInviteCode("");
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSubmitting(true);
    setError(null);

    try {
      if (tab === "create") {
        await createServer(token, serverName.trim());
      } else {
        const cleanCode = inviteCode.trim().split("/").pop() ?? "";
        await joinServerByInvite(token, cleanCode);
      }
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Thao tác thất bại");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">
            {tab === "create" ? "Tạo Server mới" : "Tham gia Server"}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-lg bg-[#1e1f22] p-1">
          <button
            type="button"
            onClick={() => {
              setTab("create");
              setError(null);
            }}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              tab === "create"
                ? "bg-[#404249] text-white"
                : "text-[#949ba4] hover:text-[#dbdee1]"
            }`}
          >
            Tạo mới
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("join");
              setError(null);
            }}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              tab === "join"
                ? "bg-[#404249] text-white"
                : "text-[#949ba4] hover:text-[#dbdee1]"
            }`}
          >
            Nhập mã mời
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {tab === "create" ? (
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                Tên Server
              </label>
              <input
                type="text"
                required
                maxLength={100}
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
                placeholder="Ví dụ: Phòng Gaming"
                className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
              />
              <p className="mt-1.5 text-xs text-[#949ba4]">
                Sẽ tự động tạo sẵn kênh chat #general và kênh thoại Lounge.
              </p>
            </div>
          ) : (
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                Mã mời (Invite Code)
              </label>
              <input
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Ví dụ: aB3kP9xQ"
                className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleClose}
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
              {tab === "create" ? "Tạo Server" : "Tham gia"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
