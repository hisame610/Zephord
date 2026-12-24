import { useState } from "react";
import { Bell, Check, Send, Volume2 } from "lucide-react";
import { sendTestNativeNotification } from "../../lib/nativeNotify";
import {
  playDeafenToggle,
  playMuteToggle,
  playNotificationPing,
  playVoiceJoin,
} from "../../lib/uiSounds";
import { useSettingsStore } from "../../stores/settingsStore";
import { ZephordSlider } from "../ui/ZephordSlider";

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}

function ZephordToggle({ checked, onChange, ariaLabel }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
        checked
          ? "bg-gradient-to-r from-[#a855f7] to-[#ec4899]"
          : "bg-[#4e5058]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export function NotificationsTab() {
  const desktopNotificationsEnabled = useSettingsStore(
    (s) => s.desktopNotificationsEnabled,
  );
  const soundEnabled = useSettingsStore((s) => s.soundEnabled);
  const soundVolume = useSettingsStore((s) => s.soundVolume);
  const soundMessagesEnabled = useSettingsStore((s) => s.soundMessagesEnabled);
  const soundVoiceEnabled = useSettingsStore((s) => s.soundVoiceEnabled);
  const soundMuteEnabled = useSettingsStore((s) => s.soundMuteEnabled);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const [testState, setTestState] = useState<
    "idle" | "sending" | "sent" | "denied"
  >("idle");
  const [mutePreviewToggle, setMutePreviewToggle] = useState(false);

  const handleTestNotification = async () => {
    if (testState === "sending") return;
    setTestState("sending");
    const ok = await sendTestNativeNotification();
    setTestState(ok ? "sent" : "denied");
    window.setTimeout(() => {
      setTestState((cur) => (cur === "sending" ? cur : "idle"));
    }, 2500);
  };

  return (
    <div className="space-y-6">
      {/* Thông báo đẩy hệ thống */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-[#e879f9]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
            Thông báo đẩy hệ thống
          </h3>
        </div>

        <div className="rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Thông báo đẩy trên máy tính
              </div>
              <div className="mt-0.5 text-[11px] text-[#949ba4]">
                Hiển thị thông báo góc màn hình Windows khi có tin nhắn riêng, lượt
                nhắc tên, lời mời kết bạn hoặc cuộc gọi đến lúc cửa sổ đang ẩn.
              </div>
            </div>
            <ZephordToggle
              checked={desktopNotificationsEnabled}
              onChange={(val) =>
                updateSettings({ desktopNotificationsEnabled: val })
              }
              ariaLabel="Thông báo đẩy trên máy tính"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1e1f22] pt-3">
            <span className="text-[11px] text-[#949ba4]">
              Tự động tắt khi bạn bật trạng thái{" "}
              <span className="font-semibold text-rose-400">
                Không làm phiền
              </span>
              .
            </span>

            <button
              type="button"
              onClick={() => void handleTestNotification()}
              disabled={testState === "sending"}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e879f9]/40 bg-[#e879f9]/10 px-3 py-1.5 text-[11px] font-semibold text-[#f5d0fe] transition hover:bg-[#e879f9]/20 disabled:opacity-60"
            >
              {testState === "sent" ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Đã gửi thông báo thử!</span>
                </>
              ) : testState === "denied" ? (
                <span>Chưa được cấp quyền thông báo</span>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  <span>Gửi thử thông báo</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* Âm thanh phản hồi ứng dụng */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Volume2 className="h-4 w-4 text-[#e879f9]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
            Âm thanh phản hồi ứng dụng
          </h3>
        </div>

        <div className="rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Âm thanh phản hồi ứng dụng
              </div>
              <div className="mt-0.5 text-[11px] text-[#949ba4]">
                Bật hoặc tắt toàn bộ hiệu ứng âm thanh tổng hợp Web Audio nhẹ
                nhàng trong Zephord.
              </div>
            </div>
            <ZephordToggle
              checked={soundEnabled}
              onChange={(val) => updateSettings({ soundEnabled: val })}
              ariaLabel="Âm thanh phản hồi ứng dụng"
            />
          </div>

          <div className="space-y-2 border-t border-[#1e1f22] pt-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">Âm lượng âm báo</span>
              <span className="font-mono text-[11px] font-semibold text-[#e879f9]">
                {soundVolume}%
              </span>
            </div>
            <ZephordSlider
              min={0}
              max={100}
              value={soundVolume}
              disabled={!soundEnabled}
              ariaLabel="Âm lượng âm báo"
              onChange={(val) => updateSettings({ soundVolume: val })}
            />
          </div>
        </div>

        {/* 3 công tắc chi tiết kèm nút nghe thử */}
        <div className="space-y-2">
          {/* 1. Tin nhắn riêng & Lượt nhắc tên (@) */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                Tin nhắn riêng & Lượt nhắc tên (@)
              </div>
              <div className="text-[11px] text-[#949ba4]">
                Tiếng chuông bong bóng mềm khi nhận tin DM hoặc được nhắc tên.
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                title="Nghe thử âm báo tin nhắn"
                onClick={() => playNotificationPing(true)}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#3f4147] bg-[#1e1f22] text-[#c4b5fd] transition hover:border-[#e879f9]/60 hover:text-white"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <ZephordToggle
                checked={soundMessagesEnabled}
                onChange={(val) =>
                  updateSettings({ soundMessagesEnabled: val })
                }
                ariaLabel="Tin nhắn riêng và Lượt nhắc tên"
              />
            </div>
          </div>

          {/* 2. Vào / Rời phòng thoại */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                Vào / Rời phòng thoại
              </div>
              <div className="text-[11px] text-[#949ba4]">
                Âm thanh khi bạn hoặc thành viên khác tham gia / rời phòng thoại.
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                title="Nghe thử âm vào phòng thoại"
                onClick={() => playVoiceJoin(true)}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#3f4147] bg-[#1e1f22] text-[#c4b5fd] transition hover:border-[#e879f9]/60 hover:text-white"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <ZephordToggle
                checked={soundVoiceEnabled}
                onChange={(val) => updateSettings({ soundVoiceEnabled: val })}
                ariaLabel="Vào hoặc rời phòng thoại"
              />
            </div>
          </div>

          {/* 3. Bật / Tắt Micro & Tai nghe */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                Bật / Tắt Micro & Tai nghe
              </div>
              <div className="text-[11px] text-[#949ba4]">
                Âm phản hồi nhanh phân biệt rõ trạng thái bật và tắt Mic / Loa.
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                title="Nghe thử âm bật/tắt Micro & Tai nghe"
                onClick={() => {
                  const next = !mutePreviewToggle;
                  setMutePreviewToggle(next);
                  if (next) {
                    playMuteToggle(false, true);
                  } else {
                    playDeafenToggle(true, true);
                  }
                }}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#3f4147] bg-[#1e1f22] text-[#c4b5fd] transition hover:border-[#e879f9]/60 hover:text-white"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <ZephordToggle
                checked={soundMuteEnabled}
                onChange={(val) => updateSettings({ soundMuteEnabled: val })}
                ariaLabel="Bật hoặc tắt Micro và Tai nghe"
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
