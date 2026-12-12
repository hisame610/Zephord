import { useEffect, useRef, useState } from "react";
import { CheckSquare, ClipboardPaste, Copy, Scissors } from "lucide-react";

interface ContextMenuState {
  x: number;
  y: number;
  isEditable: boolean;
  isReadOnly: boolean;
  hasSelection: boolean;
  selectedText: string;
  targetEl: HTMLElement;
}

const EDITABLE_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "email",
  "password",
  "url",
  "tel",
  "number",
]);

function setNativeControlValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    try {
      document.execCommand("copy");
    } catch {
      // Ignore clipboard restriction
    }
  }
}

export function DesktopContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();

      const rawTarget = e.target;
      const targetEl =
        rawTarget instanceof HTMLElement
          ? rawTarget
          : rawTarget instanceof Node
            ? rawTarget.parentElement
            : null;

      if (!targetEl) {
        setMenu(null);
        return;
      }

      if (
        targetEl.closest("[data-zephord-contextmenu], [data-zephord-context]")
      ) {
        setMenu(null);
        return;
      }

      let isEditable = false;
      let isReadOnly = false;
      let hasSelection = false;
      let selectedText = "";

      if (targetEl instanceof HTMLTextAreaElement) {
        if (!targetEl.disabled) {
          isEditable = true;
          isReadOnly = targetEl.readOnly;
        }
        const start = targetEl.selectionStart;
        const end = targetEl.selectionEnd;
        if (start !== null && end !== null && end > start) {
          selectedText = targetEl.value.slice(start, end);
          hasSelection = selectedText.length > 0;
        }
      } else if (targetEl instanceof HTMLInputElement) {
        const inputType = (targetEl.type || "text").toLowerCase();
        if (EDITABLE_INPUT_TYPES.has(inputType)) {
          if (!targetEl.disabled) {
            isEditable = true;
            isReadOnly = targetEl.readOnly;
          }
          const isPassword = inputType === "password";
          const start = targetEl.selectionStart;
          const end = targetEl.selectionEnd;
          if (!isPassword && start !== null && end !== null && end > start) {
            selectedText = targetEl.value.slice(start, end);
            hasSelection = selectedText.length > 0;
          }
        }
      } else {
        const editableHost = targetEl.closest(
          '[contenteditable="true"], [contenteditable=""]',
        );
        if (editableHost instanceof HTMLElement && editableHost.isContentEditable) {
          isEditable = true;
          isReadOnly = false;
        }
        selectedText = window.getSelection()?.toString() ?? "";
        hasSelection = selectedText.length > 0;
      }

      if (!isEditable && !hasSelection) {
        setMenu(null);
        return;
      }

      const menuWidth = 196;
      const menuHeight = isEditable && !isReadOnly ? 168 : 96;
      const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth));
      const y = Math.max(
        8,
        Math.min(e.clientY, window.innerHeight - menuHeight),
      );

      setMenu({
        x,
        y,
        isEditable,
        isReadOnly,
        hasSelection,
        selectedText,
        targetEl,
      });
    };

    window.addEventListener("contextmenu", handleContextMenu, true);
    return () => {
      window.removeEventListener("contextmenu", handleContextMenu, true);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (
        menuRef.current &&
        e.target instanceof Node &&
        menuRef.current.contains(e.target)
      ) {
        return;
      }
      setMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
      }
    };

    const close = () => setMenu(null);

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  useEffect(() => {
    if (import.meta.env.DEV) return;

    const handleDesktopKeyGuard = (e: KeyboardEvent) => {
      const keyLower = e.key.toLowerCase();
      const isMod = e.ctrlKey || e.metaKey;
      const isBlockedRefresh = e.key === "F5" || (isMod && keyLower === "r");
      const isBlockedPrint = isMod && keyLower === "p";
      const isBlockedNav =
        e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight");

      if (isBlockedRefresh || isBlockedPrint || isBlockedNav) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener("keydown", handleDesktopKeyGuard, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleDesktopKeyGuard, {
        capture: true,
      });
    };
  }, []);

  if (!menu) return null;

  const canModify = menu.isEditable && !menu.isReadOnly;

  const handleCopy = async () => {
    if (!menu.hasSelection) return;
    await copyTextToClipboard(menu.selectedText);
    setMenu(null);
  };

  const handleCut = async () => {
    if (!canModify || !menu.hasSelection) return;
    const { targetEl, selectedText } = menu;
    await copyTextToClipboard(selectedText);

    if (
      targetEl instanceof HTMLInputElement ||
      targetEl instanceof HTMLTextAreaElement
    ) {
      const start = targetEl.selectionStart ?? 0;
      const end = targetEl.selectionEnd ?? start;
      const nextValue =
        targetEl.value.slice(0, start) + targetEl.value.slice(end);
      targetEl.focus();
      setNativeControlValue(targetEl, nextValue);
      try {
        targetEl.setSelectionRange(start, start);
      } catch {
        // Some input types (e.g., number) do not support setSelectionRange
      }
    } else {
      targetEl.focus();
      try {
        document.execCommand("cut");
      } catch {
        // Ignore execCommand failure
      }
    }

    setMenu(null);
  };

  const handlePaste = async () => {
    if (!canModify) return;
    const { targetEl } = menu;
    targetEl.focus();

    let clipText: string | null = null;
    try {
      clipText = await navigator.clipboard.readText();
    } catch {
      clipText = null;
    }

    if (
      targetEl instanceof HTMLInputElement ||
      targetEl instanceof HTMLTextAreaElement
    ) {
      if (clipText !== null) {
        const start = targetEl.selectionStart ?? targetEl.value.length;
        const end = targetEl.selectionEnd ?? start;
        const nextValue =
          targetEl.value.slice(0, start) +
          clipText +
          targetEl.value.slice(end);
        setNativeControlValue(targetEl, nextValue);
        const caret = start + clipText.length;
        try {
          targetEl.setSelectionRange(caret, caret);
        } catch {
          // Ignore for unsupported input types
        }
      } else {
        try {
          document.execCommand("paste");
        } catch {
          // Ignore clipboard fallback failure
        }
      }
    } else if (clipText !== null) {
      try {
        if (!document.execCommand("insertText", false, clipText)) {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const textNode = document.createTextNode(clipText);
            range.insertNode(textNode);
            range.setStartAfter(textNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
      } catch {
        // Ignore paste failure
      }
    } else {
      try {
        document.execCommand("paste");
      } catch {
        // Ignore
      }
    }

    setMenu(null);
  };

  const handleSelectAll = () => {
    const { targetEl } = menu;
    if (
      targetEl instanceof HTMLInputElement ||
      targetEl instanceof HTMLTextAreaElement
    ) {
      targetEl.focus();
      targetEl.select();
    } else {
      const container =
        targetEl.closest(
          '[contenteditable="true"], [contenteditable=""], [data-selectable-root], p, pre, code',
        ) ??
        targetEl.parentElement ??
        targetEl;
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(container);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    setMenu(null);
  };

  return (
    <div
      ref={menuRef}
      style={{ left: menu.x, top: menu.y }}
      className="fixed z-[9999] min-w-[184px] rounded-xl border border-purple-500/30 bg-[#161122] p-1.5 text-xs text-[#E9E3F5] shadow-2xl"
    >
      <button
        type="button"
        disabled={!menu.hasSelection}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void handleCopy()}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[#B545F0]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <Copy className="h-3.5 w-3.5 text-[#C4B5FD]" />
        <span>Sao chép</span>
      </button>

      {canModify && (
        <>
          <button
            type="button"
            disabled={!menu.hasSelection}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCut()}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[#B545F0]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Scissors className="h-3.5 w-3.5 text-[#C4B5FD]" />
            <span>Cắt</span>
          </button>

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handlePaste()}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[#B545F0]/25 hover:text-white"
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-[#C4B5FD]" />
            <span>Dán</span>
          </button>
        </>
      )}

      <div className="my-1 h-px bg-purple-500/15" />

      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={handleSelectAll}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[#B545F0]/25 hover:text-white"
      >
        <CheckSquare className="h-3.5 w-3.5 text-[#C4B5FD]" />
        <span>Chọn tất cả</span>
      </button>
    </div>
  );
}
