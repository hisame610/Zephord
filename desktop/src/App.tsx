import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  LogOut,
  MonitorOff,
  RefreshCw,
  X,
} from "lucide-react";
import { ChannelSidebar } from "./components/ChannelSidebar";
import { ChatArea } from "./components/ChatArea";
import { HomeSidebar } from "./components/HomeSidebar";
import { IncomingCallModal } from "./components/IncomingCallModal";
import { MemberActionMenu } from "./components/MemberActionMenu";
import { PersistentStreamVideo } from "./components/PersistentStreamVideo";
import { RolePreviewBanner } from "./components/RolePreviewBanner";
import type { SettingsTab as ServerSettingsTab } from "./components/ServerSettingsModal";
import { ServerSidebar } from "./components/ServerSidebar";
import type { UserSettingsTab } from "./components/SettingsModal";
import { UpdateBanner } from "./components/UpdateBanner";
import { VoiceUserContextMenu } from "./components/VoiceUserContextMenu";
import { ZephordTooltipHost } from "./components/ui/ZephordTooltipHost";
import { usePushToTalk } from "./hooks/usePushToTalk";
import { useTraySync } from "./hooks/useTraySync";
import { useVoiceOverlaySync } from "./hooks/useVoiceOverlaySync";
import {
  initAppPowerMonitor,
  isAppBackgroundPaused,
  subscribeAppPower,
} from "./lib/appPower";
import {
  isTauriRuntime,
  listenTauri,
  TAURI_EVENTS,
} from "./lib/tauriBridge";
import { applyThemeToDocument } from "./lib/theme";
import { loadWallpaperRecord, type WallpaperKind } from "./lib/wallpaperDb";
import { useAuthStore } from "./stores/authStore";
import { useChatStore } from "./stores/chatStore";
import { useEmojiStore } from "./stores/emojiStore";
import { useGamingModeStore } from "./stores/gamingModeStore";
import { useSettingsStore } from "./stores/settingsStore";
import { useDmCallStore } from "./stores/useDmCallStore";
import { useSocialStore } from "./stores/useSocialStore";
import { useUpdaterStore } from "./stores/updaterStore";
import { useVoiceStore } from "./stores/voiceStore";
import type { Channel, ChannelKind, NativeScreenStats } from "./types/api";

const PENDING_QR_STORAGE_KEY = "zephord_pending_qr";

const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  })),
);
const ServerSettingsModal = lazy(() =>
  import("./components/ServerSettingsModal").then((m) => ({
    default: m.ServerSettingsModal,
  })),
);
const InviteModal = lazy(() =>
  import("./components/InviteModal").then((m) => ({
    default: m.InviteModal,
  })),
);
const ChannelPermissionsModal = lazy(() =>
  import("./components/ChannelPermissionsModal").then((m) => ({
    default: m.ChannelPermissionsModal,
  })),
);
const CreateChannelModal = lazy(() =>
  import("./components/CreateChannelModal").then((m) => ({
    default: m.CreateChannelModal,
  })),
);
const ServerActionModal = lazy(() =>
  import("./components/ServerActionModal").then((m) => ({
    default: m.ServerActionModal,
  })),
);
const QrConfirmScreen = lazy(() =>
  import("./components/QrConfirmScreen").then((m) => ({
    default: m.QrConfirmScreen,
  })),
);
const AuthScreen = lazy(() =>
  import("./components/AuthScreen").then((m) => ({
    default: m.AuthScreen,
  })),
);
const DmChatView = lazy(() =>
  import("./components/DmChatView").then((m) => ({
    default: m.DmChatView,
  })),
);
const FriendsView = lazy(() =>
  import("./components/FriendsView").then((m) => ({
    default: m.FriendsView,
  })),
);
const UserProfilePopout = lazy(() =>
  import("./components/UserProfilePopout").then((m) => ({
    default: m.UserProfilePopout,
  })),
);

function readInitialQrTicket(): string | null {
  if (typeof window === "undefined") return null;
  const fromQuery = new URLSearchParams(window.location.search)
    .get("qr")
    ?.trim();
  if (fromQuery) {
    try {
      sessionStorage.setItem(PENDING_QR_STORAGE_KEY, fromQuery);
    } catch {
      // Ignore sessionStorage restrictions
    }
    return fromQuery;
  }
  try {
    return sessionStorage.getItem(PENDING_QR_STORAGE_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function App() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isInitializing = useAuthStore((s) => s.isInitializing);
  const authError = useAuthStore((s) => s.error);
  const initAuth = useAuthStore((s) => s.initAuth);
  const logout = useAuthStore((s) => s.logout);

  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const rolesByServer = useChatStore((s) => s.rolesByServer);
  const wsStatus = useChatStore((s) => s.wsStatus);
  const moderationNotice = useChatStore((s) => s.moderationNotice);
  const actionNotice = useChatStore((s) => s.actionNotice);
  const pendingVoiceModeration = useChatStore((s) => s.pendingVoiceModeration);
  const inspectedMemberUserId = useChatStore((s) => s.inspectedMemberUserId);
  const profilePopout = useChatStore((s) => s.profilePopout);
  const voiceContextMenu = useChatStore((s) => s.voiceContextMenu);
  const setCurrentSession = useChatStore((s) => s.setCurrentSession);
  const connectWs = useChatStore((s) => s.connectWs);
  const disconnectWs = useChatStore((s) => s.disconnectWs);
  const loadServers = useChatStore((s) => s.loadServers);
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServerSounds = useChatStore((s) => s.loadServerSounds);
  const markActiveChannelRead = useChatStore((s) => s.markActiveChannelRead);
  const clearModerationNotice = useChatStore((s) => s.clearModerationNotice);
  const clearActionNotice = useChatStore((s) => s.clearActionNotice);
  const consumePendingVoiceModeration = useChatStore(
    (s) => s.consumePendingVoiceModeration,
  );
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const customAccentHex = useSettingsStore((s) => s.customAccentHex);
  const customBackgroundUrl = useSettingsStore((s) => s.customBackgroundUrl);
  const hasLocalWallpaper = useSettingsStore((s) => s.hasLocalWallpaper);
  const localWallpaperKind = useSettingsStore((s) => s.localWallpaperKind);
  const wallpaperVersion = useSettingsStore((s) => s.wallpaperVersion);
  const backgroundDimming = useSettingsStore((s) => s.backgroundDimming);
  const backgroundBlur = useSettingsStore((s) => s.backgroundBlur);

  const voiceActiveServerId = useVoiceStore((s) => s.activeServerId);
  const voiceActiveChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceActiveCallMode = useVoiceStore((s) => s.activeCallMode);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceVideoTracks = useVoiceStore((s) => s.videoTracks);
  const voiceWatchedStreamKeys = useVoiceStore((s) => s.watchedStreamKeys);
  const stopWatchingStream = useVoiceStore((s) => s.stopWatchingStream);
  const syncVoicePresenceToWs = useVoiceStore((s) => s.syncVoicePresenceToWs);
  const applyServerVoiceModeration = useVoiceStore(
    (s) => s.applyServerVoiceModeration,
  );
  const syncVoiceChannelPermissions = useVoiceStore(
    (s) => s.syncVoiceChannelPermissions,
  );
  const voiceDisconnect = useVoiceStore((s) => s.disconnect);
  const streamNotice = useVoiceStore((s) => s.streamNotice);
  const clearStreamNotice = useVoiceStore((s) => s.clearStreamNotice);

  const isHomeActive = useSocialStore((s) => s.isHomeActive);
  const activeHomeMode = useSocialStore((s) => s.activeHomeMode);
  const activeDmChannelId = useSocialStore((s) => s.activeDmChannelId);
  const selectDmChannel = useSocialStore((s) => s.selectDmChannel);

  const dmCallStatus = useDmCallStore((s) => s.status);
  const dmCallChannelId = useDmCallStore((s) => s.dmChannelId);
  const dmCallPeerUser = useDmCallStore((s) => s.peerUser);
  const dmCallToast = useDmCallStore((s) => s.callToast);
  const clearDmCallToast = useDmCallStore((s) => s.clearCallToast);

  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const [serverSettingsInitialTab, setServerSettingsInitialTab] = useState<
    ServerSettingsTab | undefined
  >(undefined);

  useEffect(() => {
    const handleOpenEmojiSettings = () => {
      setServerSettingsInitialTab("emojis");
      setServerSettingsOpen(true);
    };
    window.addEventListener(
      "zephord:open-server-emoji-settings",
      handleOpenEmojiSettings,
    );
    return () => {
      window.removeEventListener(
        "zephord:open-server-emoji-settings",
        handleOpenEmojiSettings,
      );
    };
  }, []);
  const [userSettingsTab, setUserSettingsTab] =
    useState<UserSettingsTab | null>(null);
  const openUserSettings = useCallback(
    (initialTab: UserSettingsTab = "account") => {
      setUserSettingsTab(initialTab);
    },
    [],
  );

  useEffect(() => {
    const handleOpenUserSettings = (e: Event) => {
      const tab = (e as CustomEvent<UserSettingsTab | undefined>).detail;
      openUserSettings(tab ?? "account");
    };
    window.addEventListener(
      "zephord:open-user-settings",
      handleOpenUserSettings,
    );
    return () => {
      window.removeEventListener(
        "zephord:open-user-settings",
        handleOpenUserSettings,
      );
    };
  }, [openUserSettings]);
  const [permChannel, setPermChannel] = useState<Channel | null>(null);
  const [channelModalState, setChannelModalState] = useState<{
    kind: ChannelKind;
    categoryId?: string | null;
  } | null>(null);
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [localWallpaperUrl, setLocalWallpaperUrl] = useState<string | null>(
    null,
  );
  const [localWallpaperPosterUrl, setLocalWallpaperPosterUrl] = useState<
    string | null
  >(null);
  const [loadedWallpaperKind, setLoadedWallpaperKind] =
    useState<WallpaperKind>("image");
  const [localWallpaperTrimEndSec, setLocalWallpaperTrimEndSec] = useState<
    number | null
  >(null);
  const wallpaperVideoRef = useRef<HTMLVideoElement | null>(null);
  const [pendingQrTicket, setPendingQrTicket] = useState<string | null>(
    readInitialQrTicket,
  );

  const clearPendingQr = useCallback(() => {
    setPendingQrTicket(null);
    if (typeof window !== "undefined") {
      try {
        sessionStorage.removeItem(PENDING_QR_STORAGE_KEY);
      } catch {
        // Ignore
      }
      const url = new URL(window.location.href);
      if (url.searchParams.has("qr")) {
        url.searchParams.delete("qr");
        window.history.replaceState({}, "", url.toString());
      }
    }
  }, []);

  usePushToTalk();
  useTraySync(Boolean(token && user));
  useVoiceOverlaySync(Boolean(token && user));

  useEffect(() => {
    void initAuth();
  }, [initAuth]);

  useEffect(() => {
    void useUpdaterStore.getState().initVersion();
    if (!isTauriRuntime()) return;
    const timer = window.setTimeout(() => {
      void useUpdaterStore.getState().checkForUpdates({ silent: true });
    }, 3000);

    let disposed = false;
    let unlistenStopped: (() => void) | null = null;
    let unlistenStats: (() => void) | null = null;
    void listenTauri<string | undefined>(
      TAURI_EVENTS.NATIVE_SCREEN_STOPPED,
      (reason) => {
        useVoiceStore.getState().handleNativeScreenStopped(reason);
      },
    ).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenStopped = fn;
      }
    });
    void listenTauri<NativeScreenStats>(
      TAURI_EVENTS.NATIVE_SCREEN_STATS,
      (payload) => {
        useVoiceStore.getState().setNativeScreenStats(payload);
      },
    ).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenStats = fn;
      }
    });

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlistenStopped?.();
      unlistenStats?.();
    };
  }, []);

  const currentUserId = user?.id ?? null;
  const hasToken = Boolean(token);

  useEffect(() => {
    setServerModalOpen(false);
    setServerSettingsOpen(false);
    setServerSettingsInitialTab(undefined);
    setUserSettingsTab(null);
    setPermChannel(null);
    setChannelModalState(null);
    setInviteModalOpen(false);
  }, [hasToken, currentUserId]);

  useEffect(() => {
    const { token: latestToken, user: latestUser } = useAuthStore.getState();
    if (!hasToken || !currentUserId || !latestToken || !latestUser) {
      setCurrentSession(null, null);
      useSocialStore.getState().reset();
      useDmCallStore.getState().reset();
      useEmojiStore.getState().clear();
      return;
    }
    setCurrentSession(latestToken, {
      id: latestUser.id,
      username: latestUser.username,
      display_name: latestUser.display_name,
      avatar_url: latestUser.avatar_url,
    });
    void loadServers(latestToken);
    void useEmojiStore.getState().fetchMyEmojis(latestToken);
    void useSocialStore.getState().loadSocialData(latestToken);
  }, [hasToken, currentUserId]);

  useEffect(() => {
    if (!token || !currentUserId) {
      disconnectWs();
      return;
    }
    connectWs(token);
    return () => {
      disconnectWs();
    };
  }, [token, currentUserId]);

  useEffect(() => {
    return initAppPowerMonitor();
  }, []);

  useEffect(() => {
    return useGamingModeStore.getState().initGamingModeRuntime();
  }, []);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        markActiveChannelRead();
      }
    };
    const handleFocus = () => {
      markActiveChannelRead();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [markActiveChannelRead]);

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;
    let createdPosterUrl: string | null = null;

    if (!hasLocalWallpaper || gamingMode) {
      setLocalWallpaperUrl(null);
      setLocalWallpaperPosterUrl(null);
      setLocalWallpaperTrimEndSec(null);
      return;
    }

    void loadWallpaperRecord()
      .then((record) => {
        if (!active) return;
        if (record) {
          createdObjectUrl = URL.createObjectURL(record.blob);
          createdPosterUrl = record.posterBlob
            ? URL.createObjectURL(record.posterBlob)
            : null;
          setLocalWallpaperUrl(createdObjectUrl);
          setLocalWallpaperPosterUrl(createdPosterUrl);
          setLoadedWallpaperKind(record.kind);
          const nextTrimEnd = record.trimEndSec ?? null;
          setLocalWallpaperTrimEndSec(nextTrimEnd);
          const storeState = useSettingsStore.getState();
          if (
            storeState.localWallpaperKind !== record.kind ||
            storeState.localWallpaperTrimEndSec !== nextTrimEnd
          ) {
            storeState.updateSettings({
              localWallpaperKind: record.kind,
              localWallpaperTrimEndSec: nextTrimEnd,
            });
          }
        } else {
          setLocalWallpaperUrl(null);
          setLocalWallpaperPosterUrl(null);
          setLocalWallpaperTrimEndSec(null);
          useSettingsStore.getState().updateSettings({
            hasLocalWallpaper: false,
            localWallpaperKind: "image",
            localWallpaperTrimEndSec: null,
          });
        }
      })
      .catch((err) => {
        console.warn("Failed to load wallpaper from IndexedDB:", err);
        if (active) {
          setLocalWallpaperUrl(null);
          setLocalWallpaperPosterUrl(null);
          setLocalWallpaperTrimEndSec(null);
        }
      });

    return () => {
      active = false;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
      if (createdPosterUrl) {
        URL.revokeObjectURL(createdPosterUrl);
      }
    };
  }, [hasLocalWallpaper, wallpaperVersion, gamingMode]);

  const isVideoWallpaper =
    hasLocalWallpaper &&
    (loadedWallpaperKind === "video" || localWallpaperKind === "video");

  useEffect(() => {
    if (gamingMode || !isVideoWallpaper || !localWallpaperUrl) return;
    const syncVideoPlayback = () => {
      const video = wallpaperVideoRef.current;
      if (!video) return;
      const shouldPause = document.hidden || isAppBackgroundPaused();
      if (shouldPause) {
        video.pause();
      } else {
        void video.play().catch(() => {});
      }
    };
    syncVideoPlayback();
    document.addEventListener("visibilitychange", syncVideoPlayback);
    const unsubscribePower = subscribeAppPower(syncVideoPlayback);
    return () => {
      document.removeEventListener("visibilitychange", syncVideoPlayback);
      unsubscribePower();
    };
  }, [gamingMode, isVideoWallpaper, localWallpaperUrl]);

  const effectiveBackgroundUrl = gamingMode
    ? ""
    : hasLocalWallpaper
      ? (localWallpaperUrl ?? "")
      : customBackgroundUrl.trim();

  useEffect(() => {
    applyThemeToDocument({
      accentColor,
      customAccentHex,
      customBackgroundUrl: effectiveBackgroundUrl,
      backgroundDimming,
      backgroundBlur,
      gamingMode,
    });
  }, [
    accentColor,
    customAccentHex,
    effectiveBackgroundUrl,
    backgroundDimming,
    backgroundBlur,
    gamingMode,
  ]);

  useEffect(() => {
    if (
      voiceConnectionState === "connected" &&
      voiceActiveServerId &&
      token
    ) {
      void loadServerSounds(token, voiceActiveServerId);
    }
  }, [voiceConnectionState, voiceActiveServerId, token, loadServerSounds]);

  useEffect(() => {
    if (wsStatus === "connected") {
      syncVoicePresenceToWs();
    }
  }, [wsStatus, syncVoicePresenceToWs]);

  useEffect(() => {
    if (!pendingVoiceModeration || !token) return;
    const payload = pendingVoiceModeration;
    consumePendingVoiceModeration();
    const targetServer = servers.find((s) => s.id === payload.server_id);
    void applyServerVoiceModeration(token, targetServer, payload);
  }, [
    pendingVoiceModeration,
    token,
    servers,
    consumePendingVoiceModeration,
    applyServerVoiceModeration,
  ]);

  useEffect(() => {
    if (
      voiceActiveServerId &&
      !servers.some((s) => s.id === voiceActiveServerId)
    ) {
      void voiceDisconnect();
    }
  }, [servers, voiceActiveServerId, voiceDisconnect]);

  useEffect(() => {
    if (
      voiceConnectionState !== "connected" ||
      !voiceActiveServerId ||
      !voiceActiveChannelId
    ) {
      return;
    }
    const voiceServer = servers.find((s) => s.id === voiceActiveServerId);
    if (!voiceServer) return;
    const voiceChannel = voiceServer.channels.find(
      (c) => c.id === voiceActiveChannelId && c.kind === "voice",
    );
    void syncVoiceChannelPermissions(
      voiceChannel,
      user?.id === voiceServer.owner_id,
    );
  }, [
    servers,
    voiceActiveServerId,
    voiceActiveChannelId,
    voiceConnectionState,
    user?.id,
    syncVoiceChannelPermissions,
  ]);

  useEffect(() => {
    setServerSettingsOpen(false);
    setPermChannel(null);
  }, [activeServerId]);

  useEffect(() => {
    if (!token || !activeServerId) return;
    if (!rolesByServer[activeServerId]) {
      void loadServerRoles(token, activeServerId);
    }
  }, [token, activeServerId, rolesByServer, loadServerRoles]);

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      if (target instanceof Element) {
        if (
          target.closest(
            'input, textarea, [contenteditable="true"], [contenteditable=""], [data-zephord-contextmenu], [data-zephord-context]',
          )
        ) {
          return;
        }
      }
      if ((window.getSelection()?.toString().trim().length ?? 0) > 0) {
        return;
      }
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handleContextMenu);
    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
    };
  }, []);

  const renderScreen = () => {
    if (isInitializing) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#1e1f22] text-[#b5bac1]">
        <Loader2 className="h-8 w-8 animate-spin text-[var(--zp-accent)]" />
        <span className="text-sm">Đang khôi phục phiên đăng nhập...</span>
      </div>
    );
  }

  if (token && !user) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#1e1f22] px-4 text-[#dbdee1]">
        <UpdateBanner />
        <div className="w-full max-w-md rounded-2xl border border-purple-500/30 bg-[#161122] p-6 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-amber-400/35 bg-amber-500/15 text-amber-300">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="text-base font-bold text-white">
            Máy chủ đang khởi động lại
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-[#c4b5fd]">
            {authError ||
              "Máy chủ đang khởi động lại hoặc kết nối mạng gián đoạn. Phiên đăng nhập của bạn vẫn được giữ an toàn."}
          </p>
          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void initAuth()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#8b3dff] to-[#d946ef] px-4 py-2.5 text-xs font-semibold text-white transition hover:brightness-110"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Thử kết nối lại</span>
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#3f4147] bg-[#2b2d31] px-4 py-2.5 text-xs font-medium text-[#dbdee1] transition hover:bg-[#35373c] hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Đăng nhập lại</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user || !token) {
    return (
      <>
        <UpdateBanner />
        <Suspense fallback={<div className="min-h-screen flex-1 bg-[#0f0a1a]" />}>
          <AuthScreen pendingQrNotice={Boolean(pendingQrTicket)} />
        </Suspense>
      </>
    );
  }

  if (pendingQrTicket) {
    return (
      <>
        <UpdateBanner />
        <Suspense fallback={null}>
          <QrConfirmScreen
            ticket={pendingQrTicket}
            token={token}
            user={user}
            onDone={clearPendingQr}
          />
        </Suspense>
      </>
    );
  }

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;
  const showCustomWallpaper =
    Boolean(effectiveBackgroundUrl) && !gamingMode;

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[#1e1f22] text-[#dbdee1]">
      <div className="pointer-events-none fixed top-3 left-1/2 z-[9996] flex w-[min(92vw,540px)] -translate-x-1/2 flex-col items-center gap-2">
        <UpdateBanner />
        {moderationNotice && (
          <div className="pointer-events-auto flex w-full max-w-lg items-center gap-3 rounded-lg border border-rose-500/40 bg-[#161122] px-4 py-2.5 text-xs font-medium text-rose-200 shadow-2xl">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span className="flex-1">{moderationNotice}</span>
            <button
              type="button"
              onClick={clearModerationNotice}
              title="Đóng thông báo"
              aria-label="Đóng thông báo"
              className="rounded p-0.5 text-[#9a8ec2] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      {showCustomWallpaper && isVideoWallpaper && (
        <>
          <video
            ref={wallpaperVideoRef}
            autoPlay
            loop
            muted
            playsInline
            disablePictureInPicture
            preload="auto"
            src={effectiveBackgroundUrl}
            poster={localWallpaperPosterUrl ?? undefined}
            onTimeUpdate={
              localWallpaperTrimEndSec
                ? (e) => {
                    const el = e.currentTarget;
                    if (el.currentTime >= localWallpaperTrimEndSec) {
                      el.currentTime = 0;
                      if (!el.paused && !document.hidden && !isAppBackgroundPaused()) {
                        void el.play().catch(() => {});
                      }
                    }
                  }
                : undefined
            }
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-0 h-full w-full object-cover"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-0"
            style={{
              backgroundColor: `rgba(0, 0, 0, ${(backgroundDimming / 100).toFixed(2)})`,
            }}
          />
        </>
      )}
      {showCustomWallpaper && !isVideoWallpaper && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center"
          style={{
            backgroundImage: `url("${effectiveBackgroundUrl}")`,
            filter: backgroundBlur > 0 ? `blur(${backgroundBlur}px)` : undefined,
            transform: backgroundBlur > 0 ? "scale(1.04)" : undefined,
          }}
        />
      )}

      <div className="relative z-10 flex h-full w-full flex-col overflow-hidden">
        <RolePreviewBanner />
        <div className="relative flex min-h-0 flex-1 overflow-hidden">

      {actionNotice && (
        <div className="fixed bottom-5 left-1/2 z-50 flex max-w-md -translate-x-1/2 items-center gap-2.5 rounded-xl border border-emerald-500/35 bg-[#161122] px-4 py-2.5 text-xs font-medium text-[#E9E3F5] shadow-lg">
          <Check className="h-4 w-4 shrink-0 text-emerald-400" />
          <span className="flex-1">{actionNotice}</span>
          <button
            type="button"
            onClick={clearActionNotice}
            title="Đóng thông báo"
            className="rounded p-0.5 text-[#9A8EC2] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {streamNotice && (
        <div className="fixed bottom-5 left-1/2 z-50 flex max-w-md -translate-x-1/2 items-center gap-2.5 rounded-xl border border-purple-500/35 bg-[#161122] px-4 py-2.5 text-xs font-medium text-[#E9E3F5] shadow-lg">
          <MonitorOff className="h-4 w-4 shrink-0 text-[#D946EF]" />
          <span className="flex-1">{streamNotice}</span>
          <button
            type="button"
            onClick={clearStreamNotice}
            title="Đóng thông báo"
            className="rounded p-0.5 text-[#9A8EC2] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {dmCallToast && (
        <div className="pointer-events-none fixed top-4 right-4 z-[9995] flex max-w-sm flex-col items-end gap-2">
          <div className="pointer-events-auto flex w-full items-center gap-2.5 rounded-2xl border border-[#d946ef]/40 bg-[#160f26] px-4 py-3 text-xs font-medium text-[#ede9fe] shadow-2xl">
            <button
              type="button"
              onClick={() => {
                if (token && dmCallToast.dmChannelId) {
                  void selectDmChannel(token, dmCallToast.dmChannelId);
                }
                clearDmCallToast();
              }}
              className="flex-1 text-left hover:text-white"
            >
              {dmCallToast.message}
            </button>
            <button
              type="button"
              onClick={clearDmCallToast}
              title="Đóng"
              aria-label="Đóng"
              className="rounded p-0.5 text-[#9a8ec2] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <IncomingCallModal />

      <ServerSidebar
        onOpenServerModal={() => setServerModalOpen(true)}
        onOpenUserSettings={openUserSettings}
      />

      {isHomeActive ? (
        <>
          <HomeSidebar
            onOpenGamingSettings={() => openUserSettings("gaming")}
          />
          <Suspense fallback={<div className="flex-1 bg-[#0f0a1a]" />}>
            {activeHomeMode === "dm" ? <DmChatView /> : <FriendsView />}
          </Suspense>
        </>
      ) : (
        <>
          <ChannelSidebar
            onOpenCreateChannel={(kind, categoryId) =>
              setChannelModalState({ kind, categoryId: categoryId ?? null })
            }
            onOpenInvite={() => setInviteModalOpen(true)}
            onOpenServerSettings={() => {
              setServerSettingsInitialTab(undefined);
              setServerSettingsOpen(true);
            }}
            onOpenChannelPermissions={(channel) => setPermChannel(channel)}
            onOpenGamingSettings={() => openUserSettings("gaming")}
          />

          <ChatArea />
        </>
      )}

      {serverModalOpen && (
        <Suspense fallback={null}>
          <ServerActionModal
            isOpen
            onClose={() => setServerModalOpen(false)}
          />
        </Suspense>
      )}

      {serverSettingsOpen && activeServer && (
        <Suspense fallback={null}>
          <ServerSettingsModal
            isOpen
            onClose={() => {
              setServerSettingsOpen(false);
              setServerSettingsInitialTab(undefined);
            }}
            server={activeServer}
            initialTab={serverSettingsInitialTab}
          />
        </Suspense>
      )}

      {permChannel && activeServer && (
        <Suspense fallback={null}>
          <ChannelPermissionsModal
            isOpen
            onClose={() => setPermChannel(null)}
            server={activeServer}
            channel={permChannel}
          />
        </Suspense>
      )}

      {inspectedMemberUserId && activeServer && (
        <MemberActionMenu server={activeServer} />
      )}

      {profilePopout && (
        <Suspense fallback={null}>
          <UserProfilePopout
            server={activeServer}
            onOpenProfileSettings={() => openUserSettings("profile")}
          />
        </Suspense>
      )}

      {voiceContextMenu && (
        <VoiceUserContextMenu
          server={activeServer}
          onOpenVoiceSettings={() => openUserSettings("voice")}
        />
      )}

      {channelModalState && activeServer && (
        <Suspense fallback={null}>
          <CreateChannelModal
            serverId={activeServer.id}
            defaultKind={channelModalState.kind}
            initialCategoryId={channelModalState.categoryId}
            onClose={() => setChannelModalState(null)}
          />
        </Suspense>
      )}

      {userSettingsTab !== null && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen
            initialTab={userSettingsTab}
            onClose={() => setUserSettingsTab(null)}
          />
        </Suspense>
      )}

      {inviteModalOpen && activeServer && (
        <Suspense fallback={null}>
          <InviteModal
            serverId={activeServer.id}
            serverName={activeServer.name}
            onClose={() => setInviteModalOpen(false)}
          />
        </Suspense>
      )}

      {(() => {
        const isViewingActiveDmCall =
          isHomeActive &&
          activeHomeMode === "dm" &&
          activeDmChannelId === dmCallChannelId;
        if (
          voiceActiveCallMode !== "dm" ||
          dmCallStatus !== "active" ||
          isViewingActiveDmCall ||
          !dmCallChannelId
        ) {
          return null;
        }
        const miniTrack =
          voiceVideoTracks.find(
            (t) =>
              !t.isLocal &&
              t.source === "screen_share" &&
              Boolean(voiceWatchedStreamKeys[t.key]) &&
              t.track !== null,
          ) ??
          voiceVideoTracks.find(
            (t) =>
              !t.isLocal &&
              Boolean(voiceWatchedStreamKeys[t.key]) &&
              t.track !== null,
          ) ??
          voiceVideoTracks.find(
            (t) =>
              t.source === "screen_share" &&
              Boolean(voiceWatchedStreamKeys[t.key]) &&
              t.track !== null,
          ) ??
          null;
        if (!miniTrack || !miniTrack.track) return null;

        return (
          <div className="group fixed right-4 bottom-4 z-40 aspect-video w-[300px] overflow-hidden rounded-xl border border-purple-500/40 bg-black shadow-2xl">
            <PersistentStreamVideo
              track={miniTrack.track}
              streamKey={miniTrack.key}
              className="h-full w-full object-contain"
            />
            <div
              style={{
                background:
                  "linear-gradient(0deg, rgba(13, 9, 24, 0.92) 0%, rgba(13, 9, 24, 0.55) 65%, rgba(13, 9, 24, 0) 100%)",
              }}
              className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-3 pt-7 pb-2 text-xs opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100"
            >
              <span className="min-w-0 flex-1 truncate font-semibold text-white">
                {miniTrack.participantName}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (token && dmCallChannelId) {
                      useChatStore.setState({ activeServerId: null });
                      useSocialStore
                        .getState()
                        .ensureDmChannel(dmCallChannelId, dmCallPeerUser, {
                          token,
                        });
                      void selectDmChannel(
                        token,
                        dmCallChannelId,
                        dmCallPeerUser,
                      );
                    }
                  }}
                  className="rounded-md bg-[#b545f0] px-2 py-1 text-[11px] font-semibold text-white hover:brightness-110"
                >
                  Quay lại cuộc gọi
                </button>
                <button
                  type="button"
                  onClick={() => stopWatchingStream(miniTrack.key)}
                  className="rounded-md bg-[#251c38] px-2 py-1 text-[11px] font-medium text-[#e9e3f5] hover:bg-rose-600 hover:text-white"
                >
                  Ngừng xem
                </button>
              </div>
            </div>
          </div>
        );
      })()}
        </div>
      </div>
    </div>
    );
  };

  return (
    <>
      <ZephordTooltipHost />
      {renderScreen()}
    </>
  );
}

export default App;
