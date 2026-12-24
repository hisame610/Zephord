import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { useAuthStore } from "../stores/authStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useSettingsStore } from "../stores/settingsStore";
import { isTauriRuntime } from "./tauriBridge";

export interface NativeNotifyOptions {
  title: string;
  body: string;
  channelId?: string | null;
  serverId?: string | null;
  /** Bỏ qua kiểm tra focus/DND khi người dùng bấm nút "Gửi thử thông báo". */
  force?: boolean;
}

async function isWindowInactive(): Promise<boolean> {
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  if (isTauriRuntime()) {
    try {
      const minimized = await getCurrentWindow().isMinimized();
      if (minimized) return true;
    } catch {
      // Fallback to document focus
    }
  }
  return !document.hasFocus();
}

function isChannelOrServerMuted(
  channelId?: string | null,
  serverId?: string | null,
): boolean {
  const { mutedChannelIds, mutedServerIds, channelToServer } =
    useNotificationStore.getState();

  if (channelId && mutedChannelIds.includes(channelId)) {
    return true;
  }
  const resolvedServerId =
    serverId ?? (channelId ? channelToServer[channelId] : undefined);
  if (resolvedServerId && mutedServerIds.includes(resolvedServerId)) {
    return true;
  }
  return false;
}

export function canDeliverNativeNotification(
  channelId?: string | null,
  serverId?: string | null,
): boolean {
  const settings = useSettingsStore.getState();
  if (!settings.desktopNotificationsEnabled) return false;

  const userStatus = useAuthStore.getState().user?.status;
  if (userStatus === "dnd") return false;

  if (!isWindowInactive()) return false;

  if (isChannelOrServerMuted(channelId, serverId)) return false;

  return true;
}

async function deliverTauriNotification(
  title: string,
  body: string,
): Promise<boolean> {
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const permission = await requestPermission();
      granted = permission === "granted";
    }
    if (!granted) return false;

    sendNotification({ title, body });
    return true;
  } catch {
    return false;
  }
}

async function deliverWebNotification(
  title: string,
  body: string,
): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return false;
  }
  try {
    let permission = Notification.permission;
    if (permission === "default") {
      permission = await Notification.requestPermission();
    }
    if (permission !== "granted") return false;

    new Notification(title, { body });
    return true;
  } catch {
    return false;
  }
}

/**
 * Gửi thông báo đẩy hệ thống Windows (qua Tauri Native Notification)
 * hoặc fallback sang Browser Notification API trên nền Web.
 */
export async function sendNativeNotification(
  options: NativeNotifyOptions,
): Promise<boolean> {
  if (!options.force) {
    if (!canDeliverNativeNotification(options.channelId, options.serverId)) {
      return false;
    }
    if (!(await isWindowInactive())) {
      return false;
    }
  }

  const title = options.title.trim() || "Zephord";
  const body = options.body.trim();

  if (isTauriRuntime()) {
    return deliverTauriNotification(title, body);
  }
  return deliverWebNotification(title, body);
}

export async function sendTestNativeNotification(): Promise<boolean> {
  return sendNativeNotification({
    title: "Zephord — Thông báo thử nghiệm",
    body: "Thông báo đẩy trên máy tính đang hoạt động mượt mà!",
    force: true,
  });
}
