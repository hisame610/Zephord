import { useEffect, useState } from "react";
import {
  Gamepad2,
  Monitor,
  Presentation,
  Radio,
  Volume2,
  X,
} from "lucide-react";
import { useVoiceStore } from "../stores/voiceStore";
import type { ScreenShareQuality } from "../types/api";

interface GoLiveModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const QUALITY_PILLS: {
  value: ScreenShareQuality;
  title: string;
  bitrate: string;
  note?: string;
  badge?: string;
}[] = [
  {
    value: "720p60",
    title: "720p · 60fps",
    bitrate: "4.5 Mbps",
    note: "Mượt tối đa cho máy tầm trung",
  },
  {
    value: "1080p30",
    title: "1080p · 30fps",
    bitrate: "4.5 Mbps",
    note: "Sắc nét cho làm việc / đọc chữ",
  },
  {
    value: "1080p60",
    title: "1080p · 60fps",
    bitrate: "8.5 Mbps",
    note: "Chuẩn mượt cho Game FPS",
    badge: "Khuyên dùng",
  },
  {
    value: "1080p120",
    title: "1080p · 120fps",
    bitrate: "15 Mbps",
    note: "Cần GPU dư tải & mạng khỏe",
    badge: "Máy mạnh",
  },
  {
    value: "1440p60",
    title: "1440p · 60fps",
    bitrate: "12 Mbps",
    note: "Siêu nét 2K",
  },
];

export function GoLiveModal({ isOpen, onClose }: GoLiveModalProps) {
  const storedQuality = useVoiceStore((s) => s.screenShareQuality);
  const storedAudio = useVoiceStore((s) => s.screenShareAudio);
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const setScreenShareQuality = useVoiceStore((s) => s.setScreenShareQuality);
  const setScreenShareAudio = useVoiceStore((s) => s.setScreenShareAudio);
  const startScreenShare = useVoiceStore((s) => s.startScreenShare);

  const [mode, setMode] = useState<"fps" | "detail">(() =>
    storedQuality === "1080p30" ? "detail" : "fps",
  );
  const [quality, setQuality] = useState<ScreenShareQuality>(storedQuality);
  const [shareAudio, setShareAudio] = useState(storedAudio);

  useEffect(() => {
    if (!isOpen) return;
    setQuality(storedQuality);
    setShareAudio(storedAudio);
    setMode(storedQuality === "1080p30" ? "detail" : "fps");

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, storedQuality, storedAudio, onClose]);

  if (!isOpen) return null;

  const handleSelectMode = (nextMode: "fps" | "detail") => {
    setMode(nextMode);
    if (nextMode === "detail") {
      setQuality("1080p30");
    } else if (quality === "1080p30") {
      setQuality("1080p60");
    }
  };

  const handleStart = () => {
    setScreenShareQuality(quality);
    setScreenShareAudio(shareAudio);
    onClose();
    void startScreenShare({
      quality,
      audio: shareAudio,
      mode,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-purple-500/30 bg-[#161122] text-[#E9E3F5] shadow-[0_0_40px_rgba(181,69,240,0.22)]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 bg-gradient-to-r from-[#231538] via-[#1B122B] to-[#161122] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B3DFF] to-[#D946EF] text-white shadow-lg shadow-fuchsia-500/25">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                Phát trực tiếp Zephord
              </h2>
              <p className="text-xs text-[#B4A7D6]">
                Phòng thoại:{" "}
                <strong className="text-white">
                  {activeChannelName ?? "Kênh thoại"}
                </strong>{" "}
                · Mã hóa phần cứng H.264
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#9A8EC2] transition hover:bg-[#251C38] hover:text-white"
            title="Đóng (ESC)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-5 p-6">
          {/* Purpose Cards */}
          <div>
            <div className="mb-2 text-xs font-bold tracking-wider text-[#C4B5FD] uppercase">
              Mục đích phát
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectMode("fps")}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  mode === "fps"
                    ? "border-[#D946EF] bg-[#B545F0]/15 shadow-[0_0_20px_rgba(217,70,239,0.18)]"
                    : "border-purple-500/20 bg-[#1C152B] hover:border-purple-400/40"
                }`}
              >
                <div
                  className={`mt-0.5 rounded-lg p-2 ${
                    mode === "fps"
                      ? "bg-[#B545F0] text-white"
                      : "bg-[#251C38] text-[#B4A7D6]"
                  }`}
                >
                  <Gamepad2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white">
                    Chơi game mượt FPS
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#B4A7D6]">
                    Ưu tiên tốc độ khung hình 60/120 FPS, H.264 GPU, mượt chuyển động nhanh.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectMode("detail")}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  mode === "detail"
                    ? "border-[#D946EF] bg-[#B545F0]/15 shadow-[0_0_20px_rgba(217,70,239,0.18)]"
                    : "border-purple-500/20 bg-[#1C152B] hover:border-purple-400/40"
                }`}
              >
                <div
                  className={`mt-0.5 rounded-lg p-2 ${
                    mode === "detail"
                      ? "bg-[#B545F0] text-white"
                      : "bg-[#251C38] text-[#B4A7D6]"
                  }`}
                >
                  <Presentation className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white">
                    Trình chiếu sắc nét
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#B4A7D6]">
                    Ưu tiên độ rõ chữ, mã nguồn, thiết kế và tài liệu đọc chi tiết.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Resolution & FPS Pills */}
          <div>
            <div className="mb-2 text-xs font-bold tracking-wider text-[#C4B5FD] uppercase">
              Độ phân giải &amp; Tốc độ khung hình
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {QUALITY_PILLS.map((pill) => {
                const active = quality === pill.value;
                return (
                  <button
                    key={pill.value}
                    type="button"
                    onClick={() => setQuality(pill.value)}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition ${
                      active
                        ? "border-[#D946EF] bg-gradient-to-r from-[#8B3DFF]/25 to-[#D946EF]/20 text-white"
                        : "border-purple-500/15 bg-[#1C152B] text-[#D8CEF0] hover:border-purple-400/35 hover:bg-[#251C38]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">
                          {pill.title}
                        </span>
                        <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-[#E9E3F5]">
                          {pill.bitrate}
                        </span>
                      </div>
                      {pill.note && (
                        <div className="mt-0.5 truncate text-[10px] text-[#9A8EC2]">
                          {pill.note}
                        </div>
                      )}
                    </div>

                    {pill.badge && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          pill.badge === "Khuyên dùng"
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30"
                            : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30"
                        }`}
                      >
                        {pill.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* System Audio Toggle */}
          <div className="rounded-xl border border-purple-500/20 bg-[#1C152B] p-3.5">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="rounded-lg bg-[#251C38] p-2 text-[#D946EF]">
                  <Volume2 className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">
                    Chia sẻ âm thanh hệ thống
                  </div>
                  <div className="text-[11px] text-[#9A8EC2]">
                    Phát kèm tiếng game, nhạc hoặc video cho mọi người cùng nghe.
                  </div>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={shareAudio}
                onClick={() => setShareAudio((prev) => !prev)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                  shareAudio ? "bg-[#B545F0]" : "bg-[#34294A]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                    shareAudio ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </label>

            <p className="mt-2.5 border-t border-purple-500/10 pt-2 text-[11px] leading-relaxed text-[#9A8EC2]">
              Gợi ý: Ở hộp thoại chọn màn hình/cửa sổ Windows kế tiếp, hãy kiểm tra tùy chọn{" "}
              <span className="font-medium text-[#E9E3F5]">
                &ldquo;Chia sẻ âm thanh&rdquo;
              </span>{" "}
              nếu bạn muốn phát kèm tiếng.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-purple-500/15 bg-[#120D1B] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-purple-500/20 bg-[#251C38] px-4 py-2 text-xs font-semibold text-[#D8CEF0] transition hover:text-white"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={handleStart}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-5 py-2 text-xs font-bold text-white shadow-lg shadow-fuchsia-500/25 transition hover:brightness-110"
          >
            <Monitor className="h-4 w-4" />
            Chọn màn hình &amp; Bắt đầu phát
          </button>
        </div>
      </div>
    </div>
  );
}
