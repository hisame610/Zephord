import "./overlay.css";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

type OverlayCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

interface VoiceOverlayConfig {
  enabled: boolean;
  only_when_gaming: boolean;
  only_speaking: boolean;
  corner: OverlayCorner;
  compact: boolean;
  max_visible: number;
}

interface OverlayParticipant {
  id: string;
  display_name: string;
  avatar_url: string | null;
  is_speaking: boolean;
  is_muted: boolean;
  is_deafened: boolean;
  is_self: boolean;
}

interface VoiceOverlayPayload {
  config: VoiceOverlayConfig;
  channel_name: string | null;
  participants: OverlayParticipant[];
  overflow_count: number;
  is_preview: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const root = document.getElementById("overlay-root");

function isSafeAvatarUrl(url: string | null): url is string {
  return Boolean(
    url &&
      (url.startsWith("https://") ||
        url.startsWith("http://") ||
        url.startsWith("/")),
  );
}

function createStatusIcon(kind: "muted" | "deafened"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", "hud-icon");

  const paths =
    kind === "muted"
      ? [
          "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 5.4 1.8",
          "M19 10v2a7 7 0 0 1-11.9 5",
          "M12 19v3",
          "M2 2l20 20",
        ]
      : [
          "M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3",
          "M2 2l20 20",
        ];

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function createAvatar(p: OverlayParticipant): HTMLDivElement {
  const avatar = document.createElement("div");
  avatar.className = p.is_speaking ? "hud-avatar is-speaking" : "hud-avatar";
  const initial = Array.from(p.display_name.trim())[0]?.toUpperCase() || "?";

  if (isSafeAvatarUrl(p.avatar_url)) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.src = p.avatar_url;
    img.onerror = () => {
      img.remove();
      avatar.textContent = initial;
    };
    avatar.appendChild(img);
  } else {
    avatar.textContent = initial;
  }
  return avatar;
}

function createParticipantRow(p: OverlayParticipant): HTMLDivElement {
  const row = document.createElement("div");
  row.className = p.is_speaking ? "hud-row is-speaking" : "hud-row";

  const pill = document.createElement("div");
  pill.className = "hud-pill";

  const name = document.createElement("span");
  name.className = "hud-name";
  name.textContent = p.display_name || "Người dùng";
  pill.appendChild(name);

  if (p.is_muted) pill.appendChild(createStatusIcon("muted"));
  if (p.is_deafened) pill.appendChild(createStatusIcon("deafened"));

  row.append(createAvatar(p), pill);
  return row;
}

function render(payload: VoiceOverlayPayload): void {
  if (!root) return;

  if (payload.participants.length === 0) {
    root.replaceChildren();
    return;
  }

  root.classList.toggle("is-compact", payload.config.compact);
  root.classList.toggle("is-right", payload.config.corner.endsWith("right"));

  const frag = document.createDocumentFragment();
  if (payload.is_preview) {
    const badge = document.createElement("span");
    badge.className = "hud-preview";
    badge.textContent = "Xem thử";
    frag.appendChild(badge);
  }

  for (const p of payload.participants) {
    frag.appendChild(createParticipantRow(p));
  }

  if (payload.overflow_count > 0) {
    const overflow = document.createElement("span");
    overflow.className = "hud-overflow";
    overflow.textContent = `+${payload.overflow_count}`;
    frag.appendChild(overflow);
  }

  root.replaceChildren(frag);
}

async function bootstrap(): Promise<void> {
  let received = false;
  let unlisten: UnlistenFn | null = null;

  window.addEventListener("beforeunload", () => {
    unlisten?.();
    unlisten = null;
  });

  try {
    unlisten = await listen<VoiceOverlayPayload>(
      "voice-overlay-state",
      (event) => {
        received = true;
        render(event.payload);
      },
    );
  } catch (err) {
    if ("__TAURI_INTERNALS__" in window) {
      console.warn("[voice_overlay] listen failed", err);
    }
  }

  try {
    const initial = await invoke<VoiceOverlayPayload | null>(
      "get_voice_overlay_payload",
    );
    if (initial && !received) {
      render(initial);
    }
  } catch (err) {
    if ("__TAURI_INTERNALS__" in window) {
      console.warn("[voice_overlay] get_voice_overlay_payload failed", err);
    }
  }
}

void bootstrap();
