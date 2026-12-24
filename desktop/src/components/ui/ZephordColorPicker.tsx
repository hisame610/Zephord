import { Pipette } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

interface EyeDropperResult {
  sRGBHex: string;
}

interface EyeDropperInstance {
  open: () => Promise<EyeDropperResult>;
}

interface EyeDropperConstructor {
  new (): EyeDropperInstance;
}

interface HsvColor {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

const DEFAULT_PRESETS = [
  "#C026D3",
  "#8B3DFF",
  "#EC4899",
  "#3B82F6",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#99AAB5",
];

function normalizeHex(raw: string, fallback = "#C026D3"): string {
  const cleaned = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split("")
      .map((c) => c + c)
      .join("");
    return `#${expanded.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  return fallback;
}

function hexToHsv(hex: string): HsvColor {
  const norm = normalizeHex(hex);
  const r = parseInt(norm.slice(1, 3), 16) / 255;
  const g = parseInt(norm.slice(3, 5), 16) / 255;
  const b = parseInt(norm.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === r) {
      h = ((g - b) / d) % 6;
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

function hsvToHex({ h, s, v }: HsvColor): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();

  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`;
}

interface ZephordColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
  label?: string;
  showHex?: boolean;
  roundedFull?: boolean;
  presets?: string[];
  ariaLabel?: string;
  className?: string;
}

interface PopoverCoords {
  top: number;
  left: number;
}

export function ZephordColorPicker({
  value,
  onChange,
  disabled = false,
  label = "Tự chọn",
  showHex = false,
  roundedFull = false,
  presets = DEFAULT_PRESETS,
  ariaLabel = "Chọn màu",
  className = "",
}: ZephordColorPickerProps) {
  const normalizedValue = normalizeHex(value);
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(normalizedValue));
  const [hexInput, setHexInput] = useState(normalizedValue);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const svBoardRef = useRef<HTMLDivElement | null>(null);
  const hueBarRef = useRef<HTMLDivElement | null>(null);

  const supportsEyeDropper =
    typeof window !== "undefined" && "EyeDropper" in window;

  useEffect(() => {
    const currentFromHsv = hsvToHex(hsv);
    if (currentFromHsv.toLowerCase() !== normalizedValue.toLowerCase()) {
      setHsv(hexToHsv(normalizedValue));
    }
    setHexInput(normalizedValue);
  }, [normalizedValue]); // eslint-disable-line react-hooks/exhaustive-deps

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const popWidth = 264;
    const popHeight = 336;
    const margin = 8;
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;

    const openAbove = spaceBelow < popHeight && spaceAbove > spaceBelow;
    const top = openAbove
      ? Math.max(margin, rect.top - gap - popHeight)
      : Math.min(vh - margin - popHeight, rect.bottom + gap);

    const left = Math.max(
      margin,
      Math.min(rect.left, vw - popWidth - margin),
    );

    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleResize = () => setOpen(false);
    const handleScroll = () => setOpen(false);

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
  }, [open]);

  const applyHsv = useCallback(
    (next: HsvColor) => {
      setHsv(next);
      const nextHex = hsvToHex(next);
      setHexInput(nextHex);
      onChange(nextHex);
    },
    [onChange],
  );

  const updateSvFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const board = svBoardRef.current;
      if (!board) return;
      const rect = board.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
      applyHsv({ h: hsv.h, s, v });
    },
    [applyHsv, hsv.h],
  );

  const updateHueFromPointer = useCallback(
    (clientX: number) => {
      const bar = hueBarRef.current;
      if (!bar) return;
      const rect = bar.getBoundingClientRect();
      if (rect.width <= 0) return;

      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const h = Math.round(ratio * 359);
      applyHsv({ h, s: hsv.s, v: hsv.v });
    },
    [applyHsv, hsv.s, hsv.v],
  );

  const handleSvPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    updateSvFromPointer(e.clientX, e.clientY);
  };

  const handleSvPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.buttons & 1) === 0 && !e.currentTarget.hasPointerCapture(e.pointerId)) {
      return;
    }
    updateSvFromPointer(e.clientX, e.clientY);
  };

  const handleHuePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    updateHueFromPointer(e.clientX);
  };

  const handleHuePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.buttons & 1) === 0 && !e.currentTarget.hasPointerCapture(e.pointerId)) {
      return;
    }
    updateHueFromPointer(e.clientX);
  };

  const handleHexChange = (raw: string) => {
    const formatted = raw.toUpperCase().replace(/[^#0-9A-F]/g, "");
    setHexInput(formatted);
    const cleaned = formatted.replace(/^#/, "");
    if (/^[0-9A-F]{6}$/.test(cleaned)) {
      const nextHex = `#${cleaned}`;
      setHsv(hexToHsv(nextHex));
      onChange(nextHex);
    }
  };

  const handleEyeDropper = async () => {
    if (!supportsEyeDropper) return;
    try {
      const EyeDropperCtor = (
        window as unknown as { EyeDropper: EyeDropperConstructor }
      ).EyeDropper;
      const dropper = new EyeDropperCtor();
      const result = await dropper.open();
      if (result?.sRGBHex) {
        const picked = normalizeHex(result.sRGBHex, normalizedValue);
        setHsv(hexToHsv(picked));
        setHexInput(picked);
        onChange(picked);
      }
    } catch {
      // Người dùng hủy hút màu
    }
  };

  const pureHueColor = `hsl(${hsv.h}, 100%, 50%)`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`inline-flex items-center gap-2 border bg-[#130d21] px-2.5 py-1.5 text-xs font-medium text-[#ede9fe] outline-none transition ${
          roundedFull ? "rounded-full" : "rounded-lg"
        } ${
          open
            ? "border-[#d946ef] ring-1 ring-[#d946ef]/40"
            : "border-purple-500/30 hover:border-[#d946ef]"
        } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${className}`}
      >
        <span
          className={`h-4 w-4 shrink-0 border border-white/25 ${
            roundedFull ? "rounded-full" : "rounded"
          }`}
          style={{ backgroundColor: normalizedValue }}
        />
        <span className={showHex ? "font-mono uppercase" : ""}>
          {showHex ? normalizedValue : label}
        </span>
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: 264,
            }}
            className="z-[9999] space-y-3 rounded-2xl border border-purple-500/30 bg-[#160f26] p-3.5 shadow-[0_18px_48px_rgba(0,0,0,0.75)] select-none"
          >
            {/* 2D Saturation / Value Board */}
            <div
              ref={svBoardRef}
              onPointerDown={handleSvPointerDown}
              onPointerMove={handleSvPointerMove}
              style={{ backgroundColor: pureHueColor }}
              className="relative h-36 w-full cursor-crosshair touch-none overflow-hidden rounded-xl border border-white/10"
            >
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: "linear-gradient(to right, #ffffff, transparent)",
                }}
              />
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: "linear-gradient(to top, #000000, transparent)",
                }}
              />
              <div
                style={{
                  left: `${hsv.s * 100}%`,
                  top: `${(1 - hsv.v) * 100}%`,
                  backgroundColor: normalizedValue,
                }}
                className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.85)]"
              />
            </div>

            {/* Hue Rainbow Slider */}
            <div
              ref={hueBarRef}
              onPointerDown={handleHuePointerDown}
              onPointerMove={handleHuePointerMove}
              style={{
                background:
                  "linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
              }}
              className="relative h-3.5 w-full cursor-pointer touch-none rounded-full border border-white/10"
            >
              <div
                style={{
                  left: `${(hsv.h / 360) * 100}%`,
                  backgroundColor: pureHueColor,
                }}
                className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.85)]"
              />
            </div>

            {/* Preview Swatch + HEX Input + Eyedropper */}
            <div className="flex items-center gap-2">
              <div
                className="h-8 w-8 shrink-0 rounded-full border-2 border-white/25"
                style={{ backgroundColor: normalizedValue }}
              />
              <div className="flex min-w-0 flex-1 items-center rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 focus-within:border-[#d946ef]">
                <input
                  type="text"
                  maxLength={7}
                  value={hexInput}
                  onChange={(e) => handleHexChange(e.target.value)}
                  onBlur={() => setHexInput(normalizedValue)}
                  aria-label="Mã màu HEX"
                  className="w-full bg-transparent font-mono text-xs uppercase text-white outline-none"
                />
              </div>
              {supportsEyeDropper && (
                <button
                  type="button"
                  title="Hút màu trên màn hình"
                  onClick={() => void handleEyeDropper()}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-purple-500/25 bg-[#120d1d] text-[#c4b5fd] transition hover:border-[#d946ef] hover:text-white"
                >
                  <Pipette className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* 8 Quick Preset Swatches */}
            <div className="grid grid-cols-8 gap-1.5">
              {presets.slice(0, 8).map((hex) => {
                const normPreset = normalizeHex(hex);
                const isSelected =
                  normPreset.toLowerCase() === normalizedValue.toLowerCase();
                return (
                  <button
                    key={normPreset}
                    type="button"
                    title={normPreset}
                    onClick={() => {
                      setHsv(hexToHsv(normPreset));
                      setHexInput(normPreset);
                      onChange(normPreset);
                    }}
                    style={{ backgroundColor: normPreset }}
                    className={`h-6 w-6 rounded-full border transition ${
                      isSelected
                        ? "scale-110 border-white ring-2 ring-[#e879f9]/70"
                        : "border-white/20 hover:scale-105"
                    }`}
                  />
                );
              })}
            </div>

            {/* Done Button */}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="btn-accent-gradient w-full rounded-xl py-1.5 text-xs font-semibold text-white transition"
            >
              Xong
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
