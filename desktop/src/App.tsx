import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { AuthScreen } from "./components/AuthScreen";
import { ChannelPermissionsModal } from "./components/ChannelPermissionsModal";
import { ChannelSidebar } from "./components/ChannelSidebar";
import { ChatArea } from "./components/ChatArea";
import { CreateChannelModal } from "./components/CreateChannelModal";
import { InviteModal } from "./components/InviteModal";
import { MemberActionMenu } from "./components/MemberActionMenu";
import { ServerActionModal } from "./components/ServerActionModal";
import { ServerSettingsModal } from "./components/ServerSettingsModal";
import { ServerSidebar } from "./components/ServerSidebar";
import { usePushToTalk } from "./hooks/usePushToTalk";
import {
  emitTauri,
  isTauriRuntime,
  listenTauri,
  TAURI_EVENTS,
  toggleVoiceOverlay,
  type OverlayActionType,
  type OverlaySyncPayload,
} from "./lib/tauriBridge";
import { applyThemeToDocument } from "./lib/theme";
import { loadWallpaperBlob } from "./lib/wallpaperDb";
import { useAuthStore } from "./stores/authStore";
import { useChatStore } from "./stores/chatStore";
import { useSettingsStore } from "./stores/settingsStore";
import { useVoiceStore } from "./stores/voiceStore";
import type { Channel, ChannelKind } from "./types/api";

export function App() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isInitializing = useAuthStore((s) => s.isInitializing);
  const initAuth = useAuthStore((s) => s.initAuth);

  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const wsStatus = useChatStore((s) => s.wsStatus);
  const moderationNotice = useChatStore((s) => s.moderationNotice);
  const pendingVoiceModeration = useChatStore((s) => s.pendingVoiceModeration);
  const inspectedMemberUserId = useChatStore((s) => s.inspectedMemberUserId);
  const setCurrentSession = useChatStore((s) => s.setCurrentSession);
  const connectWs = useChatStore((s) => s.connectWs);
  const disconnectWs = useChatStore((s) => s.disconnectWs);
  const loadServers = useChatStore((s) => s.loadServers);
  const loadServerSounds = useChatStore((s) => s.loadServerSounds);
  const markActiveChannelRead = useChatStore((s) => s.markActiveChannelRead);
  const clearModerationNotice = useChatStore((s) => s.clearModerationNotice);
  const consumePendingVoiceModeration = useChatStore(
    (s) => s.consumePendingVoiceModeration,
  );
  const pruneInactiveChannelCaches = useChatStore(
    (s) => s.pruneInactiveChannelCaches,
  );
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const themePreset = useSettingsStore((s) => s.themePreset);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const customBackgroundUrl = useSettingsStore((s) => s.customBackgroundUrl);
  const hasLocalWallpaper = useSettingsStore((s) => s.hasLocalWallpaper);
  const wallpaperVersion = useSettingsStore((s) => s.wallpaperVersion);
  const backgroundDimming = useSettingsStore((s) => s.backgroundDimming);

  const voiceActiveServerId = useVoiceStore((s) => s.activeServerId);
  const voiceActiveChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceActiveChannelName = useVoiceStore((s) => s.activeChannelName);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceIsMuted = useVoiceStore((s) => s.isMuted);
  const voiceIsDeafened = useVoiceStore((s) => s.isDeafened);
  const voiceServerMuted = useVoiceStore((s) => s.serverMuted);
  const voiceServerDeafened = useVoiceStore((s) => s.serverDeafened);
  const voicePingMs = useVoiceStore((s) => s.voicePingMs);
  const voiceParticipants = useVoiceStore((s) => s.participants);
  const syncVoicePresenceToWs = useVoiceStore((s) => s.syncVoicePresenceToWs);
  const applyServerVoiceModeration = useVoiceStore(
    (s) => s.applyServerVoiceModeration,
  );
  const syncVoiceChannelPermissions = useVoiceStore(
    (s) => s.syncVoiceChannelPermissions,
  );
  const voiceDisconnect = useVoiceStore((s) => s.disconnect);

  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const [permChannel, setPermChannel] = useState<Channel | null>(null);
  const [channelModalKind, setChannelModalKind] = useState<ChannelKind | null>(
    null,
  );
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [localWallpaperUrl, setLocalWallpaperUrl] = useState<string | null>(
    null,
  );
  const prevVoiceStateRef = useRef(voiceConnectionState);

  usePushToTalk();

  useEffect(() => {
    void initAuth();
  }, [initAuth]);

  useEffect(() => {
    if (!token || !user) {
      setCurrentSession(null, null);
      disconnectWs();
      return;
    }
    setCurrentSession(token, {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      avatar_url: user.avatar_url,
    });
    connectWs(token);
    void loadServers(token);
    return () => {
      disconnectWs();
    };
  }, [token, user, setCurrentSession, connectWs, disconnectWs, loadServers]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        markActiveChannelRead();
        if (!useSettingsStore.getState().gamingMode) {
          document.body.classList.remove("gaming-mode");
        }
      }
    };
    const handleFocus = () => {
      markActiveChannelRead();
      if (!useSettingsStore.getState().gamingMode) {
        document.body.classList.remove("gaming-mode");
      }
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [markActiveChannelRead]);

  useEffect(() => {
    document.body.classList.toggle("gaming-mode", gamingMode);
    if (gamingMode) {
      pruneInactiveChannelCaches();
    }
  }, [gamingMode, pruneInactiveChannelCaches]);

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;

    if (!hasLocalWallpaper || gamingMode) {
      setLocalWallpaperUrl(null);
      return;
    }

    void loadWallpaperBlob()
      .then((blob) => {
        if (!active) return;
        if (blob) {
          createdObjectUrl = URL.createObjectURL(blob);
          setLocalWallpaperUrl(createdObjectUrl);
        } else {
          setLocalWallpaperUrl(null);
          useSettingsStore.getState().updateSettings({
            hasLocalWallpaper: false,
          });
        }
      })
      .catch((err) => {
        console.warn("Failed to load wallpaper from IndexedDB:", err);
        if (active) setLocalWallpaperUrl(null);
      });

    return () => {
      active = false;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [hasLocalWallpaper, wallpaperVersion, gamingMode]);

  const effectiveBackgroundUrl = gamingMode
    ? ""
    : hasLocalWallpaper
      ? (localWallpaperUrl ?? "")
      : customBackgroundUrl.trim();

  useEffect(() => {
    applyThemeToDocument({
      themePreset,
      accentColor,
      customBackgroundUrl: effectiveBackgroundUrl,
      backgroundDimming,
      gamingMode,
    });
  }, [
    themePreset,
    accentColor,
    effectiveBackgroundUrl,
    backgroundDimming,
    gamingMode,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const payload: OverlaySyncPayload = {
      connectionState: voiceConnectionState,
      channelName: voiceActiveChannelName,
      isMuted: voiceIsMuted,
      isDeafened: voiceIsDeafened,
      serverMuted: voiceServerMuted,
      serverDeafened: voiceServerDeafened,
      voicePingMs,
      participants: voiceParticipants,
    };
    void emitTauri(TAURI_EVENTS.OVERLAY_SYNC_STATE, payload);
  }, [
    voiceConnectionState,
    voiceActiveChannelName,
    voiceIsMuted,
    voiceIsDeafened,
    voiceServerMuted,
    voiceServerDeafened,
    voicePingMs,
    voiceParticipants,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const pushOverlayState = () => {
      const vs = useVoiceStore.getState();
      const payload: OverlaySyncPayload = {
        connectionState: vs.connectionState,
        channelName: vs.activeChannelName,
        isMuted: vs.isMuted,
        isDeafened: vs.isDeafened,
        serverMuted: vs.serverMuted,
        serverDeafened: vs.serverDeafened,
        voicePingMs: vs.voicePingMs,
        participants: vs.participants,
      };
      void emitTauri(TAURI_EVENTS.OVERLAY_SYNC_STATE, payload);
    };

    const setup = async () => {
      const fns = await Promise.all([
        listenTauri(TAURI_EVENTS.OVERLAY_READY, pushOverlayState),
        listenTauri(TAURI_EVENTS.OVERLAY_REQUEST_STATE, pushOverlayState),
        listenTauri<OverlayActionType>(
          TAURI_EVENTS.OVERLAY_ACTION,
          (action) => {
            const vs = useVoiceStore.getState();
            if (action === "toggle_mute") void vs.toggleMute();
            else if (action === "toggle_deafen") void vs.toggleDeafen();
            else if (action === "disconnect") void vs.disconnect();
          },
        ),
      ]);
      if (!active) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    };

    void setup();
    return () => {
      active = false;
      for (const fn of unlisteners) fn();
    };
  }, []);

  useEffect(() => {
    const prev = prevVoiceStateRef.current;
    prevVoiceStateRef.current = voiceConnectionState;
    if (
      isTauriRuntime() &&
      prev !== "disconnected" &&
      voiceConnectionState === "disconnected"
    ) {
      void toggleVoiceOverlay(false);
    }
  }, [voiceConnectionState]);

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

  if (isInitializing) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#1e1f22] text-[#b5bac1]">
        <Loader2 className="h-8 w-8 animate-spin text-[#5865f2]" />
        <span className="text-sm">Đang khôi phục phiên đăng nhập...</span>
      </div>
    );
  }

  if (!user || !token) {
    return <AuthScreen />;
  }

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;
  const showCustomWallpaper =
    Boolean(effectiveBackgroundUrl) && !gamingMode;

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[#1e1f22] text-[#dbdee1]">
      {showCustomWallpaper && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center"
          style={{ backgroundImage: `url("${effectiveBackgroundUrl}")` }}
        />
      )}

      <div className="relative z-10 flex h-full w-full overflow-hidden">
      {moderationNotice && (
        <div className="fixed top-3 left-1/2 z-50 flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-lg border border-rose-500/40 bg-[#232428] px-4 py-2.5 text-xs font-medium text-rose-200 shadow-2xl">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span className="flex-1">{moderationNotice}</span>
          <button
            type="button"
            onClick={clearModerationNotice}
            className="rounded p-0.5 text-[#949ba4] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <ServerSidebar onOpenServerModal={() => setServerModalOpen(true)} />

      <ChannelSidebar
        onOpenCreateChannel={(kind) => setChannelModalKind(kind)}
        onOpenInvite={() => setInviteModalOpen(true)}
        onOpenServerSettings={() => setServerSettingsOpen(true)}
        onOpenChannelPermissions={(channel) => setPermChannel(channel)}
      />

      <ChatArea />

      {serverModalOpen && (
        <ServerActionModal
          isOpen
          onClose={() => setServerModalOpen(false)}
        />
      )}

      {serverSettingsOpen && activeServer && (
        <ServerSettingsModal
          isOpen
          onClose={() => setServerSettingsOpen(false)}
          server={activeServer}
        />
      )}

      {permChannel && activeServer && (
        <ChannelPermissionsModal
          isOpen
          onClose={() => setPermChannel(null)}
          server={activeServer}
          channel={permChannel}
        />
      )}

      {inspectedMemberUserId && activeServer && (
        <MemberActionMenu server={activeServer} />
      )}

      {channelModalKind && activeServer && (
        <CreateChannelModal
          serverId={activeServer.id}
          defaultKind={channelModalKind}
          onClose={() => setChannelModalKind(null)}
        />
      )}

      {inviteModalOpen && activeServer && (
        <InviteModal
          serverId={activeServer.id}
          serverName={activeServer.name}
          onClose={() => setInviteModalOpen(false)}
        />
      )}
      </div>
    </div>
  );
}

export default App;
