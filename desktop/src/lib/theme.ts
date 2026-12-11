export type ThemePreset =
  | "zephord_dark"
  | "amoled"
  | "midnight_blue"
  | "carbon_slate";

export type AccentColorKey =
  | "zephord_purple"
  | "cyan"
  | "neon_green"
  | "rose"
  | "amber";

export interface ThemePalette {
  id: ThemePreset;
  name: string;
  description: string;
  bgRail: string;
  bgSidebar: string;
  bgPanel: string;
  bgMain: string;
  bgInput: string;
  bgHover: string;
  bgActive: string;
  border: string;
}

export interface AccentPalette {
  id: AccentColorKey;
  name: string;
  accent: string;
  accentHover: string;
}

export const THEME_PRESETS: ThemePalette[] = [
  {
    id: "zephord_dark",
    name: "Zephord Dark",
    description: "Giao diện tối cân bằng mặc định của Zephord.",
    bgRail: "#1e1f22",
    bgSidebar: "#2b2d31",
    bgPanel: "#232428",
    bgMain: "#313338",
    bgInput: "#383a40",
    bgHover: "#35373c",
    bgActive: "#404249",
    border: "#1e1f22",
  },
  {
    id: "amoled",
    name: "AMOLED Đen Tuyền",
    description: "Nền đen #000000 tiết kiệm mắt và pin OLED.",
    bgRail: "#000000",
    bgSidebar: "#070709",
    bgPanel: "#050507",
    bgMain: "#0b0b0e",
    bgInput: "#141419",
    bgHover: "#18181f",
    bgActive: "#22222c",
    border: "#18181f",
  },
  {
    id: "midnight_blue",
    name: "Midnight Blue",
    description: "Tông xanh đêm sâu dịu mắt khi chơi game khuya.",
    bgRail: "#0d1321",
    bgSidebar: "#141c2f",
    bgPanel: "#101727",
    bgMain: "#182238",
    bgInput: "#202d47",
    bgHover: "#22304d",
    bgActive: "#2c3d61",
    border: "#1c273d",
  },
  {
    id: "carbon_slate",
    name: "Carbon Slate",
    description: "Xám đá lạnh tối giản độ tương phản cao.",
    bgRail: "#141619",
    bgSidebar: "#1c2024",
    bgPanel: "#171a1e",
    bgMain: "#22272c",
    bgInput: "#2b3138",
    bgHover: "#2d333b",
    bgActive: "#373f49",
    border: "#282d33",
  },
];

export const ACCENT_PRESETS: AccentPalette[] = [
  {
    id: "zephord_purple",
    name: "Tím Zephord",
    accent: "#5865f2",
    accentHover: "#4752c4",
  },
  {
    id: "cyan",
    name: "Xanh Cyan",
    accent: "#06b6d4",
    accentHover: "#0891b2",
  },
  {
    id: "neon_green",
    name: "Xanh Lá Neon",
    accent: "#22c55e",
    accentHover: "#16a34a",
  },
  {
    id: "rose",
    name: "Hồng Rose",
    accent: "#f43f5e",
    accentHover: "#e11d48",
  },
  {
    id: "amber",
    name: "Cam Hổ Phách",
    accent: "#f59e0b",
    accentHover: "#d97706",
  },
];

export function applyThemeToDocument(params: {
  themePreset: ThemePreset;
  accentColor: AccentColorKey;
  customBackgroundUrl: string;
  backgroundDimming: number;
  gamingMode: boolean;
}): void {
  if (typeof document === "undefined") return;

  const theme =
    THEME_PRESETS.find((t) => t.id === params.themePreset) ?? THEME_PRESETS[0];
  const accent =
    ACCENT_PRESETS.find((a) => a.id === params.accentColor) ??
    ACCENT_PRESETS[0];

  const root = document.documentElement;
  root.setAttribute("data-theme", theme.id);
  root.setAttribute("data-accent", accent.id);

  root.style.setProperty("--zp-bg-rail", theme.bgRail);
  root.style.setProperty("--zp-bg-sidebar", theme.bgSidebar);
  root.style.setProperty("--zp-bg-panel", theme.bgPanel);
  root.style.setProperty("--zp-bg-main", theme.bgMain);
  root.style.setProperty("--zp-bg-input", theme.bgInput);
  root.style.setProperty("--zp-bg-hover", theme.bgHover);
  root.style.setProperty("--zp-bg-active", theme.bgActive);
  root.style.setProperty("--zp-border", theme.border);
  root.style.setProperty("--zp-accent", accent.accent);
  root.style.setProperty("--zp-accent-hover", accent.accentHover);

  const clampedDim = Math.max(20, Math.min(95, params.backgroundDimming));
  const sidebarDim = Math.min(96, clampedDim + 8);
  root.style.setProperty("--zp-bg-dim", `${clampedDim}%`);
  root.style.setProperty("--zp-sidebar-dim", `${sidebarDim}%`);

  const hasActiveBackground =
    Boolean(params.customBackgroundUrl.trim()) && !params.gamingMode;
  document.body.classList.toggle("has-custom-bg", hasActiveBackground);
}
