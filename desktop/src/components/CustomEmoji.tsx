import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CUSTOM_EMOJI_GLOBAL_REGEX,
  isEmojiAnimated,
  parseCustomEmojiReactionToken,
  parseCustomEmojiToken,
  useEmojiStore,
} from "../stores/emojiStore";
import { useGamingModeStore } from "../stores/gamingModeStore";

export type CustomEmojiSize = "inline" | "jumbo" | "reaction";

const SIZE_CLASSES: Record<CustomEmojiSize, string> = {
  inline: "inline-block w-[22px] h-[22px] align-middle mx-0.5 object-contain shrink-0",
  jumbo: "inline-block w-11 h-11 align-middle mx-0.5 object-contain shrink-0",
  reaction: "inline-block w-[18px] h-[18px] align-middle object-contain shrink-0",
};

const CANVAS_PX: Record<CustomEmojiSize, number> = {
  inline: 22,
  jumbo: 44,
  reaction: 18,
};

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function FrozenAnimatedEmoji({
  src,
  alt,
  title,
  size,
}: {
  src: string;
  alt: string;
  title: string;
  size: CustomEmojiSize;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallbackToImg, setFallbackToImg] = useState(false);
  const px = CANVAS_PX[size];

  useEffect(() => {
    setFallbackToImg(false);
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setFallbackToImg(true);
        return;
      }
      try {
        ctx.clearRect(0, 0, px, px);
        const scale = Math.min(px / img.naturalWidth, px / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        ctx.drawImage(img, (px - w) / 2, (px - h) / 2, w, h);
      } catch {
        setFallbackToImg(true);
      }
    };
    img.onerror = () => {
      if (!cancelled) setFallbackToImg(true);
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src, px]);

  if (fallbackToImg) {
    return (
      <img
        src={src}
        alt={alt}
        title={title}
        loading="lazy"
        decoding="async"
        draggable={false}
        className={SIZE_CLASSES[size]}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={px}
      height={px}
      aria-label={alt}
      title={title}
      className={SIZE_CLASSES[size]}
    />
  );
}

export function CustomEmoji({
  id,
  name,
  size = "inline",
}: {
  id: string;
  name: string;
  size?: CustomEmojiSize;
}) {
  const emoji = useEmojiStore((s) => s.emojisById[id]);
  const gamingFreeze = useGamingModeStore(
    (s) => s.isActive && s.freezeAnimations,
  );

  if (!emoji) {
    if (size === "reaction") {
      return (
        <span
          title="Emoji tùy chỉnh không khả dụng"
          className="inline-flex h-[18px] w-[18px] items-center justify-center rounded bg-[#2e2246] text-[11px] leading-none text-[#c4b5fd]"
        >
          ✨
        </span>
      );
    }
    return (
      <span
        title="Emoji tùy chỉnh không khả dụng"
        className={`inline-block rounded bg-[#251c38] px-1 font-mono text-[#c4b5fd] ${
          size === "jumbo" ? "text-sm" : "text-xs"
        }`}
      >
        :{name}:
      </span>
    );
  }

  const label = `:${emoji.name}:`;
  if (isEmojiAnimated(emoji) && (gamingFreeze || prefersReducedMotion())) {
    return (
      <FrozenAnimatedEmoji
        src={emoji.image_url}
        alt={label}
        title={label}
        size={size}
      />
    );
  }

  return (
    <img
      src={emoji.image_url}
      alt={label}
      title={label}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={SIZE_CLASSES[size]}
    />
  );
}

export function ReactionEmoji({ emoji }: { emoji: string }) {
  const ceId = parseCustomEmojiReactionToken(emoji);
  if (ceId) {
    return <CustomEmoji id={ceId} name="emoji" size="reaction" />;
  }
  if (emoji.startsWith("custom:")) {
    const id = emoji.slice("custom:".length).trim();
    if (id) {
      return <CustomEmoji id={id} name="emoji" size="reaction" />;
    }
  }
  const parsed = parseCustomEmojiToken(emoji);
  if (parsed) {
    return <CustomEmoji id={parsed.id} name={parsed.name} size="reaction" />;
  }
  return <span>{emoji}</span>;
}

export function InlineEmojiText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  const regex = new RegExp(CUSTOM_EMOJI_GLOBAL_REGEX.source, "g");

  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      parts.push(text.slice(lastIndex, idx));
    }
    const name = match[2];
    const id = match[3];
    parts.push(<CustomEmoji key={`${idx}-${id}`} id={id} name={name} size="reaction" />);
    lastIndex = idx + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <>{parts}</>;
}
