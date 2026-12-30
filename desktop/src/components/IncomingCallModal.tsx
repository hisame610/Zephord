import { Phone, PhoneOff } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "../stores/authStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useSettingsStore } from "../stores/settingsStore";
import { Avatar } from "./Avatar";

export function IncomingCallModal() {
  const token = useAuthStore((s) => s.token);
  const status = useDmCallStore((s) => s.status);
  const peerUser = useDmCallStore((s) => s.peerUser);
  const incomingCall = useDmCallStore((s) => s.incomingCall);
  const acceptIncomingCall = useDmCallStore((s) => s.acceptIncomingCall);
  const declineIncomingCall = useDmCallStore((s) => s.declineIncomingCall);
  const gamingMode = useSettingsStore((s) => s.gamingMode);

  const [busyAction, setBusyAction] = useState<"accept" | "decline" | null>(
    null,
  );

  const activeIncomingPeer =
    incomingCall?.peerUser ??
    (status === "incoming_ringing" ? peerUser : null);

  if (!activeIncomingPeer) {
    return null;
  }

  const peerName =
    (activeIncomingPeer.display_name || "").trim() ||
    activeIncomingPeer.username;

  const handleAccept = () => {
    if (!token || busyAction) return;
    setBusyAction("accept");
    void acceptIncomingCall(token).finally(() => setBusyAction(null));
  };

  const handleDecline = () => {
    if (!token || busyAction) return;
    setBusyAction("decline");
    void declineIncomingCall(token).finally(() => setBusyAction(null));
  };

  const modalContent = (
    <div
      role="dialog"
      aria-label="Cuộc gọi đến"
      className="fixed top-4 right-4 z-[9998] w-[320px] rounded-2xl border border-[#d946ef]/40 bg-[#160f26] p-4 text-[#f5f3ff] shadow-[0_18px_48px_rgba(0,0,0,0.72)]"
    >
      <div className="flex items-center gap-3.5">
        <div className="relative shrink-0">
          {!gamingMode && (
            <span className="pointer-events-none absolute -inset-1 rounded-full border-2 border-[#d946ef]/65 animate-ping" />
          )}
          <div className="relative rounded-full ring-2 ring-[#b545f0] ring-offset-2 ring-offset-[#160f26]">
            <Avatar
              name={peerName}
              avatarUrl={activeIncomingPeer.avatar_url}
              size="lg"
            />
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-white">
            {peerName}
          </div>
          <div className="truncate text-xs text-[#c4b5fd]">
            @{activeIncomingPeer.username}
          </div>
          <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#e879f9]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#e879f9]" />
            <span>Đang gọi thoại Zephord...</span>
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={!token || busyAction !== null}
          onClick={handleAccept}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
        >
          <Phone className="h-3.5 w-3.5" />
          <span>Nghe máy</span>
        </button>

        <button
          type="button"
          disabled={!token || busyAction !== null}
          onClick={handleDecline}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-rose-500 disabled:opacity-50"
        >
          <PhoneOff className="h-3.5 w-3.5" />
          <span>Từ chối</span>
        </button>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
