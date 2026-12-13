import { Check, ChevronDown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

export interface ZephordSelectOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

interface ZephordSelectProps {
  value: string;
  options: ZephordSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
  menuMinWidth?: number;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function ZephordSelect({
  value,
  options,
  onChange,
  placeholder = "Chọn một mục...",
  disabled = false,
  size = "md",
  ariaLabel,
  className = "",
  menuMinWidth,
}: ZephordSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const width = Math.min(
      Math.max(rect.width, menuMinWidth ?? 0),
      vw - margin * 2,
    );

    const estimatedHeight = Math.min(options.length * 40 + 16, 252);
    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;

    const openAbove = spaceBelow < Math.min(estimatedHeight, 160) && spaceAbove > spaceBelow;
    const availableHeight = Math.max(
      110,
      Math.min(248, openAbove ? spaceAbove : spaceBelow),
    );

    const top = openAbove
      ? Math.max(margin, rect.top - gap - Math.min(estimatedHeight, availableHeight))
      : Math.min(vh - margin - Math.min(estimatedHeight, availableHeight), rect.bottom + gap);

    const left = Math.max(
      margin,
      Math.min(rect.left, vw - width - margin),
    );

    setCoords({
      top,
      left,
      width,
      maxHeight: availableHeight,
    });
  }, [menuMinWidth, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const activeIdx = options.findIndex(
      (opt) => opt.value === value && !opt.disabled,
    );
    setHighlightedIndex(
      activeIdx >= 0
        ? activeIdx
        : options.findIndex((opt) => !opt.disabled),
    );

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) => {
          if (options.length === 0) return -1;
          for (let step = 1; step <= options.length; step++) {
            const next = (prev + step) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return prev;
        });
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) => {
          if (options.length === 0) return -1;
          for (let step = 1; step <= options.length; step++) {
            const base = prev < 0 ? 0 : prev;
            const next = (base - step + options.length) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return prev;
        });
        return;
      }

      if (e.key === "Enter") {
        if (highlightedIndex >= 0 && options[highlightedIndex] && !options[highlightedIndex].disabled) {
          e.preventDefault();
          e.stopPropagation();
          onChange(options[highlightedIndex].value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };

    const handleResize = () => {
      setOpen(false);
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [highlightedIndex, onChange, open, options, value]);

  const triggerSizeClasses =
    size === "sm"
      ? "rounded-lg px-2.5 py-1.5 text-xs gap-2"
      : "rounded-xl px-3 py-2 text-xs gap-2.5";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`flex items-center justify-between border bg-[#130d21] text-left font-medium text-[#ede9fe] outline-none transition ${triggerSizeClasses} ${
          open
            ? "border-[#d946ef] ring-1 ring-[#d946ef]/40"
            : "border-purple-500/25 hover:border-purple-400/50"
        } ${disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"} ${className}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {selectedOption?.icon && (
            <span className="shrink-0">{selectedOption.icon}</span>
          )}
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#b4a7d6] transition-transform duration-150 ${
            open ? "rotate-180 text-[#e879f9]" : ""
          }`}
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: coords.width,
              maxHeight: coords.maxHeight,
            }}
            className="z-[9999] overflow-y-auto rounded-xl border border-purple-500/30 bg-[#160f26] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.68)]"
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-center text-xs text-[#9a8ec2]">
                Không có lựa chọn nào
              </div>
            ) : (
              options.map((opt, index) => {
                const isSelected = opt.value === value;
                const isHighlighted = index === highlightedIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => {
                      if (!opt.disabled) setHighlightedIndex(index);
                    }}
                    onClick={() => {
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                      isSelected
                        ? "bg-[#2b1a44] text-white"
                        : isHighlighted
                          ? "bg-[#221638] text-white"
                          : "text-[#dcd3f8] hover:bg-[#221638]"
                    } ${opt.disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"}`}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {opt.label}
                        </span>
                        {opt.description && (
                          <span className="mt-0.5 block truncate text-[10px] text-[#9a8ec2]">
                            {opt.description}
                          </span>
                        )}
                      </span>
                    </span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
