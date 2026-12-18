import { parseCustomEmojiToken, useEmojiStore } from "../stores/emojiStore";

export type CustomEmojiSize = "inline" | "jumbo" | "reaction";

const SIZE_CLASSES: Record<CustomEmojiSize, string> = {
  inline: "inline-block w-6 h-6 align-text-bottom mx-0.5 object-contain",
  jumbo: "inline-block w-11 h-11 align-middle mx-0.5 object-contain",
  reaction: "inline-block w-4 h-4 align-middle object-contain",
};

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

  if (!emoji) {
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

  return (
    <img
      src={emoji.image_url}
      alt={`:${emoji.name}:`}
      title={`:${emoji.name}:`}
      loading="lazy"
      draggable={false}
      className={SIZE_CLASSES[size]}
    />
  );
}

export function ReactionEmoji({ emoji }: { emoji: string }) {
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
