import { useMemo } from "react";
import { useChatStore } from "../stores/chatStore";
import {
  formatCustomEmojiToken,
  isEmojiAnimated,
  useEmojiStore,
} from "../stores/emojiStore";

export interface EmojiColonMatch {
  colonIndex: number;
  query: string;
}

export interface EmojiAutocompleteOption {
  id: string;
  name: string;
  imageUrl: string;
  isAnimated: boolean;
  token: string;
  serverName: string;
}

export function findActiveEmojiColonMatch(
  text: string,
  cursorPos: number,
): EmojiColonMatch | null {
  const before = text.slice(0, cursorPos);
  const match = /(?:^|\s):([a-zA-Z0-9_]{2,32})$/.exec(before);
  if (!match) return null;
  const query = match[1];
  const colonIndex = before.length - query.length - 1;
  return { colonIndex, query };
}

export function useEmojiAutocompleteOptions(
  query: string | null,
  preferredServerId?: string | null,
): EmojiAutocompleteOption[] {
  const emojisById = useEmojiStore((s) => s.emojisById);
  const emojiIdsByServer = useEmojiStore((s) => s.emojiIdsByServer);
  const serverMetaById = useEmojiStore((s) => s.serverMetaById);
  const servers = useChatStore((s) => s.servers);

  return useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    const serverNameById = new Map(servers.map((s) => [s.id, s.name]));
    const matches: Array<{
      option: EmojiAutocompleteOption;
      score: number;
    }> = [];

    for (const [serverId, ids] of Object.entries(emojiIdsByServer)) {
      const serverName =
        serverNameById.get(serverId) ?? serverMetaById[serverId]?.name ?? "Máy chủ";
      const isPreferred = Boolean(preferredServerId && serverId === preferredServerId);

      for (const id of ids) {
        const emoji = emojisById[id];
        if (!emoji) continue;
        const lowerName = emoji.name.toLowerCase();
        const idx = lowerName.indexOf(q);
        if (idx === -1) continue;

        let score = 0;
        if (lowerName === q) score += 100;
        else if (idx === 0) score += 50;
        if (isPreferred) score += 25;

        matches.push({
          score,
          option: {
            id: emoji.id,
            name: emoji.name,
            imageUrl: emoji.image_url,
            isAnimated: isEmojiAnimated(emoji),
            token: formatCustomEmojiToken(emoji),
            serverName,
          },
        });
      }
    }

    matches.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.option.name.localeCompare(b.option.name);
    });

    return matches.slice(0, 8).map((m) => m.option);
  }, [query, preferredServerId, emojisById, emojiIdsByServer, serverMetaById, servers]);
}

interface EmojiAutocompletePopupProps {
  options: EmojiAutocompleteOption[];
  activeIndex: number;
  onSelect: (option: EmojiAutocompleteOption) => void;
  onHoverIndex?: (index: number) => void;
}

export function EmojiAutocompletePopup({
  options,
  activeIndex,
  onSelect,
  onHoverIndex,
}: EmojiAutocompletePopupProps) {
  if (options.length === 0) return null;

  return (
    <div className="mb-2 max-h-60 overflow-y-auto rounded-xl border border-purple-500/35 bg-[#161122] p-1.5 shadow-[0_14px_34px_rgba(0,0,0,0.72)]">
      <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#e879f9]">
        Gợi ý Emoji tùy chỉnh
      </div>
      <div className="space-y-0.5">
        {options.map((opt, idx) => {
          const isActive = idx === activeIndex;
          return (
            <button
              key={opt.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(opt);
              }}
              onMouseEnter={() => onHoverIndex?.(idx)}
              className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition ${
                isActive
                  ? "bg-[#d946ef]/25 text-white"
                  : "text-[#ede9fe] hover:bg-[#251c38]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src={opt.imageUrl}
                  alt={`:${opt.name}:`}
                  loading="lazy"
                  decoding="async"
                  className="h-6 w-6 shrink-0 object-contain"
                  draggable={false}
                />
                <span className="truncate font-mono text-xs font-semibold text-white">
                  :{opt.name}:
                </span>
                {opt.isAnimated && (
                  <span className="rounded bg-[#d946ef]/25 px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#f0abfc]">
                    GIF
                  </span>
                )}
              </div>
              <span className="max-w-[140px] truncate text-[11px] text-[#949ba4]">
                {opt.serverName}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
