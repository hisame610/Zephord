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

interface MessageContentProps {
  content: string;
  currentUsername?: string | null;
}

function SpoilerSpan({ text }: { text: string }) {
  const [revealed, setRevealed] = useState(false);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((prev) => !prev);
      }}
      title={revealed ? "Bấm để ẩn spoiler" : "Spoiler — bấm để xem"}
      className={`inline rounded px-1 py-0.5 text-left transition ${
        revealed
          ? "bg-[#3f4147] text-[#dbdee1]"
          : "cursor-pointer select-none bg-[#1a1b1e] text-transparent hover:bg-[#232428]"
      }`}
    >
      <span className={revealed ? "" : "blur-[3px]"}>{text}</span>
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
    <div className="my-1.5 overflow-hidden rounded-md border border-[#1e1f22] bg-[#1e1f22]">
      <div className="flex items-center justify-between border-b border-[#2b2d31] bg-[#18191c] px-3 py-1 text-[11px] text-[#949ba4]">
        <span className="font-mono uppercase">{language || "text"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[#b5bac1] transition hover:bg-[#2b2d31] hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#23a55a]" />
              <span>Đã chép</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-[#dbdee1]">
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
    <code className="rounded bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[12px] text-[#e3e5e8]">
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
    <pre className="my-1.5 overflow-x-auto rounded-md bg-[#1e1f22] p-3 font-mono text-xs">
      {children}
    </pre>
  );
}

function formatTextWithSpoilersAndMentions(
  text: string,
  currentUsername?: string | null,
): ReactNode[] {
  const tokenRegex = /(\|\|.+?\|\||(?<![a-zA-Z0-9_])@[a-zA-Z0-9_]+)/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      parts.push(text.slice(lastIndex, matchIndex));
    }

    const token = match[0];
    if (token.startsWith("||") && token.endsWith("||") && token.length > 4) {
      parts.push(
        <SpoilerSpan key={`${matchIndex}-sp`} text={token.slice(2, -2)} />,
      );
    } else if (token.startsWith("@")) {
      const target = token.slice(1).toLowerCase();
      const isMeOrEveryone =
        target === "everyone" ||
        (Boolean(currentUsername) &&
          target === currentUsername?.toLowerCase());
      parts.push(
        <span
          key={`${matchIndex}-mn`}
          className={`rounded px-1 py-0.5 font-medium ${
            isMeOrEveryone
              ? "bg-amber-500/25 text-amber-200"
              : "bg-[#5865f2]/25 text-[#c9cdfb]"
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
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return formatTextWithSpoilersAndMentions(child, currentUsername);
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
        children: decorateChildren(child.props.children, currentUsername),
      });
    }
    return child;
  });
}

export const MessageContent = memo(function MessageContent({
  content,
  currentUsername,
}: MessageContentProps) {
  const components = useMemo(
    () => ({
      p: ({ children }: ComponentPropsWithoutRef<"p">) => (
        <p className="whitespace-pre-wrap break-words [&:not(:last-child)]:mb-1.5">
          {decorateChildren(children, currentUsername)}
        </p>
      ),
      strong: ({ children }: ComponentPropsWithoutRef<"strong">) => (
        <strong className="font-semibold text-white">
          {decorateChildren(children, currentUsername)}
        </strong>
      ),
      em: ({ children }: ComponentPropsWithoutRef<"em">) => (
        <em className="italic">{decorateChildren(children, currentUsername)}</em>
      ),
      del: ({ children }: ComponentPropsWithoutRef<"del">) => (
        <del className="text-[#949ba4] line-through">
          {decorateChildren(children, currentUsername)}
        </del>
      ),
      blockquote: ({ children }: ComponentPropsWithoutRef<"blockquote">) => (
        <blockquote className="my-1 border-l-4 border-[#4e5058] pl-3 text-[#b5bac1]">
          {decorateChildren(children, currentUsername)}
        </blockquote>
      ),
      ul: ({ children }: ComponentPropsWithoutRef<"ul">) => (
        <ul className="my-1 list-disc space-y-0.5 pl-5">{children}</ul>
      ),
      ol: ({ children }: ComponentPropsWithoutRef<"ol">) => (
        <ol className="my-1 list-decimal space-y-0.5 pl-5">{children}</ol>
      ),
      li: ({ children }: ComponentPropsWithoutRef<"li">) => (
        <li>{decorateChildren(children, currentUsername)}</li>
      ),
      a: ({ href, children }: ComponentPropsWithoutRef<"a">) => (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[#00a8fc] hover:underline"
        >
          {children}
        </a>
      ),
      pre: MarkdownPre,
      code: MarkdownCode,
    }),
    [currentUsername],
  );

  return (
    <div className="markdown-body break-words text-sm leading-relaxed text-[#dbdee1]">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
