import {
  Children,
  cloneElement,
  ComponentPropsWithoutRef,
  isValidElement,
  memo,
  ReactNode,
  useMemo,
  useState,
} from "react";
import { Check, Copy } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  EMPTY_SERVER_EMOJIS,
  isEmojiAnimated,
  useEmojiStore,
} from "../stores/emojiStore";
import type { ServerEmoji } from "../types/api";
import { CustomEmoji } from "./CustomEmoji";

interface MessageContentProps {
  content: string;
  currentUsername?: string | null;
  isSelf?: boolean;
  serverId?: string | null;
}

const UNDERLINE_START = "\uE000";
const UNDERLINE_END = "\uE001";
const EMOJI_START = "\uE002";
const EMOJI_END = "\uE003";

const COMBINED_CUSTOM_OR_SHORTCODE_REGEX =
  /<(a?):([a-zA-Z0-9_]{2,32}):([0-9a-fA-F-]{36})>|:([a-zA-Z0-9_]{2,32}):/g;

function isEmojiOnlyJumbo(
  raw: string,
  emojiByLowerName: Map<string, ServerEmoji>,
): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;

  let customCount = 0;
  const withoutCustom = trimmed.replace(
    COMBINED_CUSTOM_OR_SHORTCODE_REGEX,
    (full, _anim: string, _name: string, id: string, shortName: string) => {
      if (id) {
        customCount += 1;
        return "";
      }
      if (shortName && emojiByLowerName.has(shortName.toLowerCase())) {
        customCount += 1;
        return "";
      }
      return full;
    },
  );

  const remaining = withoutCustom.replace(/\s+/g, "");
  if (!remaining) {
    return customCount >= 1 && customCount <= 3;
  }

  try {
    const unicodeEmojiMatches = remaining.match(
      /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu,
    );
    const strippedUnicode = remaining.replace(
      /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu,
      "",
    );
    const unicodeCount = unicodeEmojiMatches?.length ?? 0;
    const totalCount = customCount + unicodeCount;
    return strippedUnicode.length === 0 && totalCount >= 1 && totalCount <= 3;
  } catch {
    return false;
  }
}

function preprocessRichTokensOutsideCode(
  raw: string,
  emojiByLowerName: Map<string, ServerEmoji>,
): string {
  // Split out fenced code blocks, inline code spans, and URLs so __, <:name:id>, and :name: inside them stay literal
  const protectedSegments = raw.split(
    /(```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s<>`]+)/g,
  );
  return protectedSegments
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;
      return segment
        .replace(
          COMBINED_CUSTOM_OR_SHORTCODE_REGEX,
          (
            full,
            animated: string,
            name: string,
            id: string,
            shortName: string,
          ) => {
            if (id) {
              return `${EMOJI_START}${animated}:${name}:${id}${EMOJI_END}`;
            }
            if (shortName) {
              const matched = emojiByLowerName.get(shortName.toLowerCase());
              if (matched) {
                return `${EMOJI_START}${isEmojiAnimated(matched) ? "a" : ""}:${matched.name}:${matched.id}${EMOJI_END}`;
              }
            }
            return full;
          },
        )
        .replace(
          /__([^_\n](?:.*?[^_\n])?)__/g,
          `${UNDERLINE_START}$1${UNDERLINE_END}`,
        );
    })
    .join("");
}

function SpoilerSpan({
  children,
  isSelf,
}: {
  children: ReactNode;
  isSelf?: boolean;
}) {
  const [revealed, setRevealed] = useState(false);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((prev) => !prev);
      }}
      title={revealed ? "Bấm để ẩn nội dung" : "Nội dung bị che — bấm để xem"}
      className={`inline rounded px-1 py-0.5 text-left transition ${
        revealed
          ? isSelf
            ? "bg-black/30 text-white"
            : "bg-[#3b2d59] text-white"
          : "cursor-pointer select-none bg-[#0f0b16] text-transparent hover:bg-[#161122]"
      }`}
    >
      <span className={revealed ? "" : "blur-[3px]"}>{children}</span>
    </button>
  );
}

function CodeBlock({
  language,
  code,
}: {
  language?: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="my-1.5 max-w-full overflow-hidden rounded-lg border border-[#1e1f22] bg-[#0f0b16]">
      <div className="flex items-center justify-between border-b border-[#2b2d31] bg-[#161122] px-3 py-1 text-[11px] text-[#c4b5fd]">
        <span className="font-mono uppercase">{language || "mã"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#23a55a]" />
              <span>Đã chép</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Sao chép</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-[#ede9fe]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownCode({
  className,
  children,
}: ComponentPropsWithoutRef<"code">) {
  const isBlock = Boolean(className?.startsWith("language-"));
  if (isBlock) {
    return <code className={className}>{children}</code>;
  }
  return (
    <code className="rounded bg-[#0f0b16]/65 px-1.5 py-0.5 font-mono text-[12px] text-[#f3e8ff]">
      {children}
    </code>
  );
}

function MarkdownPre({ children }: ComponentPropsWithoutRef<"pre">) {
  const firstChild = Children.toArray(children)[0];
  if (
    isValidElement<{
      className?: string;
      children?: ReactNode;
    }>(firstChild)
  ) {
    const className = firstChild.props.className ?? "";
    const langMatch = /language-([^\s]+)/.exec(className);
    const rawCode = String(firstChild.props.children ?? "").replace(/\n$/, "");
    return <CodeBlock language={langMatch?.[1]} code={rawCode} />;
  }
  return (
    <pre className="my-1.5 overflow-x-auto rounded-lg bg-[#0f0b16] p-3 font-mono text-xs">
      {children}
    </pre>
  );
}

function formatTextWithRichTokens(
  text: string,
  currentUsername?: string | null,
  isSelf?: boolean,
  isJumbo?: boolean,
): ReactNode[] {
  const tokenRegex = new RegExp(
    `(${EMOJI_START}a?:[a-zA-Z0-9_]{2,32}:[0-9a-fA-F-]{36}${EMOJI_END}|${UNDERLINE_START}.+?${UNDERLINE_END}|\\|\\|.+?\\|\\||(?<![a-zA-Z0-9_.])@[a-zA-Z0-9_.]*[a-zA-Z0-9_])`,
    "g",
  );
  const parts: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      parts.push(text.slice(lastIndex, matchIndex));
    }

    const token = match[0];
    if (token.startsWith(EMOJI_START) && token.endsWith(EMOJI_END)) {
      const inner = token.slice(1, -1);
      const firstColon = inner.indexOf(":");
      const secondColon = inner.indexOf(":", firstColon + 1);
      const name = inner.slice(firstColon + 1, secondColon);
      const id = inner.slice(secondColon + 1);
      parts.push(
        <CustomEmoji
          key={`${matchIndex}-ce`}
          id={id}
          name={name}
          size={isJumbo ? "jumbo" : "inline"}
        />,
      );
    } else if (token.startsWith(UNDERLINE_START) && token.endsWith(UNDERLINE_END)) {
      const inner = token.slice(1, -1);
      parts.push(
        <u
          key={`${matchIndex}-u`}
          className="underline decoration-current underline-offset-2"
        >
          {formatTextWithRichTokens(inner, currentUsername, isSelf, isJumbo)}
        </u>,
      );
    } else if (
      token.startsWith("||") &&
      token.endsWith("||") &&
      token.length > 4
    ) {
      const inner = token.slice(2, -2);
      parts.push(
        <SpoilerSpan key={`${matchIndex}-sp`} isSelf={isSelf}>
          {formatTextWithRichTokens(inner, currentUsername, isSelf, isJumbo)}
        </SpoilerSpan>,
      );
    } else if (token.startsWith("@")) {
      const target = token.slice(1).toLowerCase();
      const isMeOrEveryone =
        target === "everyone" ||
        target === "here" ||
        (Boolean(currentUsername) &&
          target === currentUsername?.toLowerCase());
      parts.push(
        <span
          key={`${matchIndex}-mn`}
          className={`rounded px-1 py-0.5 font-medium ${
            isMeOrEveryone
              ? "bg-amber-400/25 text-amber-200"
              : isSelf
                ? "bg-white/20 text-white"
                : "bg-[#b545f0]/25 text-[#e9d5ff]"
          }`}
        >
          {token}
        </span>,
      );
    } else {
      parts.push(token);
    }

    lastIndex = matchIndex + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

function decorateChildren(
  children: ReactNode,
  currentUsername?: string | null,
  isSelf?: boolean,
  isJumbo?: boolean,
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return formatTextWithRichTokens(child, currentUsername, isSelf, isJumbo);
    }
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.type !== "code" &&
      child.type !== "pre" &&
      child.type !== MarkdownCode &&
      child.type !== MarkdownPre &&
      child.type !== CodeBlock &&
      child.props.children !== undefined
    ) {
      return cloneElement(child, {
        ...child.props,
        children: decorateChildren(
          child.props.children,
          currentUsername,
          isSelf,
          isJumbo,
        ),
      });
    }
    return child;
  });
}

export const MessageContent = memo(function MessageContent({
  content,
  currentUsername,
  isSelf = false,
  serverId = null,
}: MessageContentProps) {
  const emojisById = useEmojiStore((s) => s.emojisById);
  const serverEmojis = useEmojiStore(
    (s) =>
      (serverId ? s.emojisByServer[serverId] : undefined) ??
      EMPTY_SERVER_EMOJIS,
  );

  const emojiByLowerName = useMemo(() => {
    const map = new Map<string, ServerEmoji>();
    const source = serverId ? serverEmojis : Object.values(emojisById);
    for (const emoji of source) {
      const key = emoji.name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, emoji);
      }
    }
    return map;
  }, [serverId, serverEmojis, emojisById]);

  const isJumbo = useMemo(
    () => isEmojiOnlyJumbo(content, emojiByLowerName),
    [content, emojiByLowerName],
  );

  const preparedContent = useMemo(
    () => preprocessRichTokensOutsideCode(content, emojiByLowerName),
    [content, emojiByLowerName],
  );

  const components = useMemo(
    () => ({
      p: ({ children }: ComponentPropsWithoutRef<"p">) => (
        <p
          className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] [&:not(:last-child)]:mb-1.5 ${
            isJumbo ? "text-[38px] leading-[48px]" : ""
          }`}
        >
          {decorateChildren(children, currentUsername, isSelf, isJumbo)}
        </p>
      ),
      strong: ({ children }: ComponentPropsWithoutRef<"strong">) => (
        <strong className="font-bold text-white">
          {decorateChildren(children, currentUsername, isSelf)}
        </strong>
      ),
      em: ({ children }: ComponentPropsWithoutRef<"em">) => (
        <em className="italic">
          {decorateChildren(children, currentUsername, isSelf)}
        </em>
      ),
      del: ({ children }: ComponentPropsWithoutRef<"del">) => (
        <del className="line-through opacity-75">
          {decorateChildren(children, currentUsername, isSelf)}
        </del>
      ),
      blockquote: ({ children }: ComponentPropsWithoutRef<"blockquote">) => (
        <blockquote className="my-1 border-l-4 border-white/30 pl-3 opacity-90">
          {decorateChildren(children, currentUsername, isSelf)}
        </blockquote>
      ),
      ul: ({ children }: ComponentPropsWithoutRef<"ul">) => (
        <ul className="my-1 list-disc space-y-0.5 pl-5">{children}</ul>
      ),
      ol: ({ children }: ComponentPropsWithoutRef<"ol">) => (
        <ol className="my-1 list-decimal space-y-0.5 pl-5">{children}</ol>
      ),
      li: ({ children }: ComponentPropsWithoutRef<"li">) => (
        <li>{decorateChildren(children, currentUsername, isSelf)}</li>
      ),
      h1: ({ children }: ComponentPropsWithoutRef<"h1">) => (
        <h1>{decorateChildren(children, currentUsername, isSelf)}</h1>
      ),
      h2: ({ children }: ComponentPropsWithoutRef<"h2">) => (
        <h2>{decorateChildren(children, currentUsername, isSelf)}</h2>
      ),
      h3: ({ children }: ComponentPropsWithoutRef<"h3">) => (
        <h3>{decorateChildren(children, currentUsername, isSelf)}</h3>
      ),
      h4: ({ children }: ComponentPropsWithoutRef<"h4">) => (
        <h4>{decorateChildren(children, currentUsername, isSelf)}</h4>
      ),
      h5: ({ children }: ComponentPropsWithoutRef<"h5">) => (
        <h5>{decorateChildren(children, currentUsername, isSelf)}</h5>
      ),
      h6: ({ children }: ComponentPropsWithoutRef<"h6">) => (
        <h6>{decorateChildren(children, currentUsername, isSelf)}</h6>
      ),
      td: ({ children }: ComponentPropsWithoutRef<"td">) => (
        <td>{decorateChildren(children, currentUsername, isSelf)}</td>
      ),
      th: ({ children }: ComponentPropsWithoutRef<"th">) => (
        <th>{decorateChildren(children, currentUsername, isSelf)}</th>
      ),
      a: ({ href, children }: ComponentPropsWithoutRef<"a">) => (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className={`underline underline-offset-2 ${
            isSelf ? "text-white hover:text-white/85" : "text-[#e879f9] hover:text-[#f0abfc]"
          }`}
        >
          {decorateChildren(children, currentUsername, isSelf)}
        </a>
      ),
      pre: MarkdownPre,
      code: MarkdownCode,
    }),
    [currentUsername, isSelf, isJumbo],
  );

  return (
    <div
      className={`markdown-body min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-relaxed ${
        isSelf ? "text-white" : "text-[#ede9fe]"
      }`}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {preparedContent}
      </ReactMarkdown>
    </div>
  );
});
