export type ThemePreset = "zephord_purple";

export type AccentColorKey =
  | "zephord_magenta"
  | "neon_pink"
  | "violet"
  | "indigo"
  | "sky_blue"
  | "teal_cyan"
  | "emerald"
  | "sunset_orange"
  | "amber_gold"
  | "ruby_red"
  | "rose_crimson"
  | "platinum"
  | "custom";

export interface AccentPalette {
  id: Exclude<AccentColorKey, "custom">;
  name: string;
  accent: string;
  accentHover: string;
  gradient: string;
  glow: string;
}

export const ZEPHORD_PALETTE = {
  bgRail: "#0f0b16",
  bgSidebar: "#161122",
  bgPanel: "#120d1d",
  bgMain: "#1c152b",
  bgInput: "#251c38",
  bgHover: "#201832",
  bgActive: "#2e2246",
  border: "rgba(181, 69, 240, 0.14)",
} as const;

export const ACCENT_PRESETS: AccentPalette[] = [
  {
    id: "zephord_magenta",
    name: "Tím Hồng Zephord",
    accent: "#b545f0",
    accentHover: "#c95cf7",
    gradient: "linear-gradient(135deg, #8b3dff 0%, #d946ef 100%)",
    glow: "rgba(192, 68, 240, 0.35)",
  },
  {
    id: "neon_pink",
    name: "Hồng Neon",
    accent: "#ec4899",
    accentHover: "#f472b6",
    gradient: "linear-gradient(135deg, #db2777 0%, #f472b6 100%)",
    glow: "rgba(236, 72, 153, 0.35)",
  },
  {
    id: "violet",
    name: "Tím Thạch Anh",
    accent: "#8b5cf6",
    accentHover: "#a78bfa",
    gradient: "linear-gradient(135deg, #6d28d9 0%, #a78bfa 100%)",
    glow: "rgba(139, 92, 246, 0.35)",
  },
  {
    id: "indigo",
    name: "Xanh Tím",
    accent: "#6366f1",
    accentHover: "#818cf8",
    gradient: "linear-gradient(135deg, #4338ca 0%, #818cf8 100%)",
    glow: "rgba(99, 102, 241, 0.35)",
  },
  {
    id: "sky_blue",
    name: "Xanh Dương",
    accent: "#3b82f6",
    accentHover: "#60a5fa",
    gradient: "linear-gradient(135deg, #2563eb 0%, #60a5fa 100%)",
    glow: "rgba(59, 130, 246, 0.35)",
  },
  {
    id: "teal_cyan",
    name: "Xanh Ngọc",
    accent: "#06b6d4",
    accentHover: "#22d3ee",
    gradient: "linear-gradient(135deg, #0891b2 0%, #22d3ee 100%)",
    glow: "rgba(6, 182, 212, 0.35)",
  },
  {
    id: "emerald",
    name: "Xanh Lá",
    accent: "#22c55e",
    accentHover: "#4ade80",
    gradient: "linear-gradient(135deg, #16a34a 0%, #4ade80 100%)",
    glow: "rgba(34, 197, 94, 0.32)",
  },
  {
    id: "sunset_orange",
    name: "Cam Hoàng Hôn",
    accent: "#f97316",
    accentHover: "#fb923c",
    gradient: "linear-gradient(135deg, #ea580c 0%, #fb923c 100%)",
    glow: "rgba(249, 115, 22, 0.34)",
  },
  {
    id: "amber_gold",
    name: "Vàng Hổ Phách",
    accent: "#f59e0b",
    accentHover: "#fbbf24",
    gradient: "linear-gradient(135deg, #d97706 0%, #fbbf24 100%)",
    glow: "rgba(245, 158, 11, 0.32)",
  },
  {
    id: "ruby_red",
    name: "Đỏ Ruby",
    accent: "#ef4444",
    accentHover: "#f87171",
    gradient: "linear-gradient(135deg, #dc2626 0%, #f87171 100%)",
    glow: "rgba(239, 68, 68, 0.34)",
  },
  {
    id: "rose_crimson",
    name: "Đỏ Hoa Hồng",
    accent: "#f43f5e",
    accentHover: "#fb7185",
    gradient: "linear-gradient(135deg, #e11d48 0%, #fb7185 100%)",
    glow: "rgba(244, 63, 94, 0.34)",
  },
  {
    id: "platinum",
    name: "Bạch Kim",
    accent: "#94a3b8",
    accentHover: "#cbd5e1",
    gradient: "linear-gradient(135deg, #64748b 0%, #cbd5e1 100%)",
    glow: "rgba(148, 163, 184, 0.28)",
  },
];

export function normalizeHexColor(raw: unknown, fallback = "#b545f0"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return fallback;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHex(r: number, g: number, b: number): string {
  return `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g)
    .toString(16)
    .padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`;
}

export function buildCustomAccent(hex: string): {
  accent: string;
  accentHover: string;
  gradient: string;
  glow: string;
} {
  const safe = normalizeHexColor(hex);
  const r = Number.parseInt(safe.slice(1, 3), 16);
  const g = Number.parseInt(safe.slice(3, 5), 16);
  const b = Number.parseInt(safe.slice(5, 7), 16);

  const darker = toHex(r * 0.78, g * 0.78, b * 0.85);
  const lighter = toHex(
    r + (255 - r) * 0.2,
    g + (255 - g) * 0.2,
    b + (255 - b) * 0.2,
  );

  return {
    accent: safe,
    accentHover: lighter,
    gradient: `linear-gradient(135deg, ${darker} 0%, ${lighter} 100%)`,
    glow: `rgba(${r}, ${g}, ${b}, 0.35)`,
  };
}

export function applyThemeToDocument(params: {
  accentColor: AccentColorKey;
  customAccentHex: string;
  customBackgroundUrl: string;
  backgroundDimming: number;
  backgroundBlur: number;
  gamingMode: boolean;
}): void {
  if (typeof document === "undefined") return;

  const resolvedAccent =
    params.accentColor === "custom"
      ? buildCustomAccent(params.customAccentHex)
      : (ACCENT_PRESETS.find((a) => a.id === params.accentColor) ??
        ACCENT_PRESETS[0]);

  const root = document.documentElement;
  root.setAttribute("data-theme", "zephord_purple");
  root.setAttribute("data-accent", params.accentColor);

  root.style.setProperty("--zp-bg-rail", ZEPHORD_PALETTE.bgRail);
  root.style.setProperty("--zp-bg-sidebar", ZEPHORD_PALETTE.bgSidebar);
  root.style.setProperty("--zp-bg-panel", ZEPHORD_PALETTE.bgPanel);
  root.style.setProperty("--zp-bg-main", ZEPHORD_PALETTE.bgMain);
  root.style.setProperty("--zp-bg-input", ZEPHORD_PALETTE.bgInput);
  root.style.setProperty("--zp-bg-hover", ZEPHORD_PALETTE.bgHover);
  root.style.setProperty("--zp-bg-active", ZEPHORD_PALETTE.bgActive);
  root.style.setProperty("--zp-border", ZEPHORD_PALETTE.border);
  root.style.setProperty("--zp-accent", resolvedAccent.accent);
  root.style.setProperty("--zp-accent-hover", resolvedAccent.accentHover);
  root.style.setProperty("--zp-accent-gradient", resolvedAccent.gradient);
  root.style.setProperty("--zp-accent-glow", resolvedAccent.glow);
  root.style.setProperty("--accent", resolvedAccent.accent);
  root.style.setProperty("--accent-gradient", resolvedAccent.gradient);

  const clampedDim = Math.max(20, Math.min(95, params.backgroundDimming));
  const sidebarDim = Math.min(96, clampedDim + 8);
  const effectiveBlur = params.gamingMode
    ? 0
    : Math.max(0, Math.min(20, Math.round(params.backgroundBlur)));
  root.style.setProperty("--zp-bg-dim", `${clampedDim}%`);
  root.style.setProperty("--zp-sidebar-dim", `${sidebarDim}%`);
  root.style.setProperty("--zp-bg-blur", `${effectiveBlur}px`);

  const hasActiveBackground =
    Boolean(params.customBackgroundUrl.trim()) && !params.gamingMode;
  document.body.classList.toggle("has-custom-bg", hasActiveBackground);
}
