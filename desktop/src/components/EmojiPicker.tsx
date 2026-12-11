import { useEffect, useRef, useState } from "react";

const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
  {
    label: "Biểu cảm",
    emojis: [
      "😀",
      "😂",
      "🤣",
      "😊",
      "😍",
      "🥰",
      "😎",
      "🤔",
      "😮",
      "😢",
      "😭",
      "😡",
      "🤯",
      "🥳",
      "😴",
      "🫠",
    ],
  },
  {
    label: "Cử chỉ",
    emojis: [
      "👍",
      "👎",
      "👏",
      "🙌",
      "🤝",
      "🙏",
      "✌️",
      "🤞",
      "👌",
      "💪",
      "🫡",
      "🫶",
    ],
  },
  {
    label: "Trái tim & Biểu tượng",
    emojis: [
      "❤️",
      "🧡",
      "💛",
      "💚",
      "💙",
      "💜",
      "🔥",
      "✨",
      "🎉",
      "💯",
      "⚡",
      "🚀",
      "🎮",
      "🎧",
      "☕",
      "📌",
    ],
  },
];

export const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "🔥", "🎉"];

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  align?: "left" | "right";
  position?: "top" | "bottom";
}

export function EmojiPicker({
  onSelect,
  onClose,
  align = "right",
  position = "top",
}: EmojiPickerProps) {
  const [activeGroup, setActiveGroup] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const posClass = position === "top" ? "bottom-full mb-2" : "top-full mt-2";
  const alignClass = align === "right" ? "right-0" : "left-0";

  return (
    <div
      ref={containerRef}
      className={`absolute ${posClass} ${alignClass} z-40 w-64 rounded-lg border border-[#1e1f22] bg-[#111214] p-2.5 shadow-2xl`}
    >
      <div className="mb-2 flex gap-1 border-b border-[#2b2d31] pb-1.5">
        {EMOJI_GROUPS.map((group, idx) => (
          <button
            key={group.label}
            type="button"
            onClick={() => setActiveGroup(idx)}
            className={`flex-1 truncate rounded px-1.5 py-1 text-[11px] font-medium transition ${
              activeGroup === idx
                ? "bg-[#5865f2] text-white"
                : "text-[#949ba4] hover:bg-[#2b2d31] hover:text-[#dbdee1]"
            }`}
          >
            {group.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-6 gap-1">
        {EMOJI_GROUPS[activeGroup].emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => {
              onSelect(emoji);
              onClose();
            }}
            className="flex h-8 w-8 items-center justify-center rounded text-lg transition hover:bg-[#313338]"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
