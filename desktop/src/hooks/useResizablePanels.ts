import { useCallback, useEffect, useSyncExternalStore } from "react";

export type ResizablePanelKey =
  | "leftSidebar"
  | "memberList"
  | "searchPanel"
  | "dmProfilePane"
  | "threadPanel";

export const PANEL_CONFIGS: Record<
  ResizablePanelKey,
  { defaultWidth: number; minWidth: number; maxWidth: number }
> = {
  leftSidebar: { defaultWidth: 240, minWidth: 200, maxWidth: 360 },
  memberList: { defaultWidth: 240, minWidth: 200, maxWidth: 340 },
  searchPanel: { defaultWidth: 360, minWidth: 300, maxWidth: 520 },
  dmProfilePane: { defaultWidth: 344, minWidth: 280, maxWidth: 480 },
  threadPanel: { defaultWidth: 380, minWidth: 320, maxWidth: 520 },
};

const STORAGE_KEY = "zephord_panel_widths_v1";
const FIXED_CHROME_WIDTH = 72 + 420; // ServerSidebar (72px) + min center chat (420px)

type PanelWidths = Record<ResizablePanelKey, number>;

const KEYS = Object.keys(PANEL_CONFIGS) as ResizablePanelKey[];

function defaultWidths(): PanelWidths {
  return {
    leftSidebar: 240,
    memberList: 240,
    searchPanel: 360,
    dmProfilePane: 344,
    threadPanel: 380,
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, n)));
}

function loadWidths(): PanelWidths {
  const out = defaultWidths();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
    for (const k of KEYS) {
      const v = parsed[k];
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = clamp(v, PANEL_CONFIGS[k].minWidth, PANEL_CONFIGS[k].maxWidth);
      }
    }
  } catch {
    // Ignore corrupted storage
  }
  return out;
}

let widths: PanelWidths =
  typeof window !== "undefined" ? loadWidths() : defaultWidths();
let vw = typeof window !== "undefined" ? window.innerWidth : 1280;
const mountedRight = new Map<ResizablePanelKey, number>();
const listeners = new Set<() => void>();
let resizeBound = false;

const emit = () => listeners.forEach((fn) => fn());

function subscribe(fn: () => void): () => void {
  if (!resizeBound && typeof window !== "undefined") {
    resizeBound = true;
    window.addEventListener("resize", () => {
      if (window.innerWidth !== vw) {
        vw = window.innerWidth;
        emit();
      }
    });
  }
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function effectiveRightWidth(): number {
  let max = 0;
  for (const k of mountedRight.keys()) {
    const kCfg = PANEL_CONFIGS[k];
    const kMax = Math.min(
      kCfg.maxWidth,
      Math.max(kCfg.minWidth, vw - FIXED_CHROME_WIDTH - widths.leftSidebar),
    );
    const eff = clamp(widths[k], kCfg.minWidth, kMax);
    if (eff > max) max = eff;
  }
  return max;
}

function effectiveLeftWidth(): number {
  const leftCfg = PANEL_CONFIGS.leftSidebar;
  const leftMax = Math.min(
    leftCfg.maxWidth,
    Math.max(leftCfg.minWidth, vw - FIXED_CHROME_WIDTH - effectiveRightWidth()),
  );
  return clamp(widths.leftSidebar, leftCfg.minWidth, leftMax);
}

function dynamicMax(key: ResizablePanelKey): number {
  const cfg = PANEL_CONFIGS[key];
  const other =
    key === "leftSidebar" ? effectiveRightWidth() : effectiveLeftWidth();
  return Math.min(cfg.maxWidth, Math.max(cfg.minWidth, vw - FIXED_CHROME_WIDTH - other));
}

/**
 * Provides clamped width, live drag setter, and reset-to-default for a resizable column panel.
 */
export function useResizablePanel(key: ResizablePanelKey, isActive = true) {
  const snap = useSyncExternalStore(subscribe, () => widths, () => widths);
  const cfg = PANEL_CONFIGS[key];

  useEffect(() => {
    if (key === "leftSidebar" || !isActive) return;
    mountedRight.set(key, (mountedRight.get(key) ?? 0) + 1);
    emit();
    return () => {
      const next = (mountedRight.get(key) ?? 1) - 1;
      if (next <= 0) mountedRight.delete(key);
      else mountedRight.set(key, next);
      emit();
    };
  }, [key, isActive]);

  const width = clamp(snap[key], cfg.minWidth, dynamicMax(key));

  const setWidth = useCallback(
    (next: number, persist = false) => {
      const budget = Math.max(0, vw - FIXED_CHROME_WIDTH);
      const nextWidths = { ...widths };
      let syncedOther = false;
      if (key === "leftSidebar") {
        for (const rk of mountedRight.keys()) {
          if (widths.leftSidebar + widths[rk] > budget) {
            const rkDisplayed = clamp(
              widths[rk],
              PANEL_CONFIGS[rk].minWidth,
              dynamicMax(rk),
            );
            if (nextWidths[rk] !== rkDisplayed) {
              nextWidths[rk] = rkDisplayed;
              syncedOther = true;
            }
          }
        }
      } else if (widths.leftSidebar + widths[key] > budget) {
        const leftDisplayed = effectiveLeftWidth();
        if (nextWidths.leftSidebar !== leftDisplayed) {
          nextWidths.leftSidebar = leftDisplayed;
          syncedOther = true;
        }
      }
      if (syncedOther) {
        widths = nextWidths;
      }

      const clamped = clamp(next, cfg.minWidth, dynamicMax(key));
      if (widths[key] !== clamped || syncedOther) {
        widths = { ...widths, [key]: clamped };
        emit();
      }
      if (persist) {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
        } catch {
          // Ignore storage write errors
        }
      }
    },
    [key, cfg.minWidth],
  );

  const resetWidth = useCallback(() => {
    if (widths[key] !== cfg.defaultWidth) {
      widths = { ...widths, [key]: cfg.defaultWidth };
      emit();
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
    } catch {
      // Ignore storage write errors
    }
  }, [key, cfg.defaultWidth]);

  return { width, setWidth, resetWidth };
}
