import { create } from "zustand";
import { clearLinkPreviewCache } from "../components/LinkPreviewList";
import {
  api,
  ApiError,
  registerUnauthorizedHandler,
  resetUnauthorizedGuard,
  SESSION_EXPIRED_MESSAGE,
} from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useGifFavoritesStore } from "../lib/gifFavorites";
import type {
  AuthResponse,
  OtpActionResponse,
  UpdateProfilePayload,
  User,
} from "../types/api";
import { useChatStore } from "./chatStore";
import { useEmojiStore } from "./emojiStore";
import { clearSavedPreGamingStatusForUser } from "./gamingModeStore";
import { useNotificationStore } from "./notificationStore";
import { useSettingsStore } from "./settingsStore";
import { useDmCallStore } from "./useDmCallStore";
import { useSocialStore } from "./useSocialStore";
import { useVoiceStore } from "./voiceStore";

const TOKEN_STORAGE_KEY = "zephord_jwt";
let initAuthSeq = 0;

function syncUserScopedStores(userId: string | null): void {
  useSettingsStore.getState().setActiveUser(userId);
  useVoiceStore.setState({
    streamVolumes: useSettingsStore.getState().streamVolumes,
  });
  useNotificationStore.getState().setActiveUser(userId);
  useGifFavoritesStore.getState().setActiveUser(userId);
}

function purgeDeletedUserStorage(userId: string | null): void {
  if (!userId) return;
  useSettingsStore.getState().clearUserStorage(userId);
  useNotificationStore.getState().clearUserStorage(userId);
  useGifFavoritesStore.getState().clearUserStorage(userId);
  clearSavedPreGamingStatusForUser(userId);
}

function resetAllSessionStores(): void {
  useChatStore.getState().reset();
  useNotificationStore.getState().reset();
  useSocialStore.getState().reset();
  useDmCallStore.getState().reset();
  useEmojiStore.getState().clear();
  clearLinkPreviewCache();
}

const COLD_START_RETRY_DELAYS_MS = [2000, 4000] as const;

function isRetryableAuthInitError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 401) return false;
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  return true;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

interface AuthState {
  token: string | null;
  user: User | null;
  isInitializing: boolean;
  isSubmitting: boolean;
  error: string | null;
  initAuth: () => Promise<void>;
  login: (identifier: string, password: string) => Promise<boolean>;
  register: (payload: {
    username: string;
    email: string;
    password: string;
    display_name?: string;
  }) => Promise<boolean>;
  requestRegisterOtp: (payload: {
    username: string;
    email: string;
    password: string;
    display_name?: string;
  }) => Promise<OtpActionResponse | null>;
  verifyRegisterOtp: (payload: {
    email: string;
    code: string;
  }) => Promise<boolean>;
  resendRegisterOtp: (email: string) => Promise<OtpActionResponse | null>;
  completeAuth: (res: AuthResponse) => void;
  logout: (noticeMessage?: string) => Promise<void>;
  updateProfile: (payload: UpdateProfilePayload) => Promise<User>;
  uploadBanner: (file: File) => Promise<User>;
  changePassword: (payload: {
    current_password: string;
    new_password: string;
  }) => Promise<string>;
  changeUsername: (payload: {
    new_username: string;
    current_password: string;
  }) => Promise<User>;
  deleteAccount: (payload: {
    current_password: string;
    confirm_username: string;
  }) => Promise<void>;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem(TOKEN_STORAGE_KEY),
  user: null,
  isInitializing: true,
  isSubmitting: false,
  error: null,

  initAuth: async () => {
    const seq = ++initAuthSeq;
    const savedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!savedToken) {
      syncUserScopedStores(null);
      set({ token: null, user: null, isInitializing: false });
      return;
    }

    const isStale = () =>
      seq !== initAuthSeq ||
      localStorage.getItem(TOKEN_STORAGE_KEY) !== savedToken;

    set({ isInitializing: true, error: null });
    let lastError: unknown = null;

    for (
      let attempt = 0;
      attempt <= COLD_START_RETRY_DELAYS_MS.length;
      attempt += 1
    ) {
      if (attempt > 0) {
        await sleepMs(COLD_START_RETRY_DELAYS_MS[attempt - 1]);
        if (isStale()) {
          return;
        }
      }

      try {
        const user = await api.me(savedToken);
        if (isStale()) {
          return;
        }
        resetUnauthorizedGuard();
        syncUserScopedStores(user.id);
        set({ token: savedToken, user, isInitializing: false, error: null });
        useVoiceStore.getState().prewarmLiveKit(user.livekit_url);
        return;
      } catch (err) {
        if (isStale()) {
          return;
        }
        lastError = err;
        if (err instanceof ApiError && err.status === 401) {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          resetAllSessionStores();
          syncUserScopedStores(null);
          set({
            token: null,
            user: null,
            isInitializing: false,
            error: SESSION_EXPIRED_MESSAGE,
          });
          return;
        }

        if (
          !isRetryableAuthInitError(err) ||
          attempt === COLD_START_RETRY_DELAYS_MS.length
        ) {
          break;
        }
      }
    }

    if (isStale()) {
      return;
    }
    syncUserScopedStores(null);
    const coldStartMessage = isRetryableAuthInitError(lastError)
      ? "Máy chủ đang khởi động lại hoặc kết nối mạng tạm thời gián đoạn. Phiên đăng nhập của bạn vẫn được giữ — vui lòng đợi ít giây rồi thử kết nối lại."
      : formatVietnameseError(
          lastError,
          "Không thể kết nối tới máy chủ xác thực.",
        );
    set({
      token: savedToken,
      user: null,
      isInitializing: false,
      error: coldStartMessage,
    });
  },

  login: async (identifier, password) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.login({ identifier, password });
      get().completeAuth(res);
      return true;
    } catch (err) {
      set({
        isSubmitting: false,
        error: formatVietnameseError(
          err,
          "Email/tên đăng nhập hoặc mật khẩu không chính xác.",
        ),
      });
      return false;
    }
  },

  register: async (payload) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.register(payload);
      get().completeAuth(res);
      return true;
    } catch (err) {
      set({
        isSubmitting: false,
        error: formatVietnameseError(err, "Đăng ký thất bại."),
      });
      return false;
    }
  },

  requestRegisterOtp: async (payload) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.requestRegisterOtp(payload);
      set({ isSubmitting: false, error: null });
      return res;
    } catch (err) {
      set({
        isSubmitting: false,
        error: formatVietnameseError(
          err,
          "Không thể gửi mã xác thực tới email.",
        ),
      });
      return null;
    }
  },

  verifyRegisterOtp: async (payload) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.verifyRegisterOtp(payload);
      get().completeAuth(res);
      return true;
    } catch (err) {
      set({
        isSubmitting: false,
        error: formatVietnameseError(
          err,
          "Xác thực mã OTP thất bại. Vui lòng thử lại.",
        ),
      });
      return false;
    }
  },

  resendRegisterOtp: async (email) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.resendRegisterOtp({ email });
      set({ isSubmitting: false, error: null });
      return res;
    } catch (err) {
      set({
        isSubmitting: false,
        error: formatVietnameseError(
          err,
          "Không thể gửi lại mã xác thực.",
        ),
      });
      return null;
    }
  },

  completeAuth: (res) => {
    initAuthSeq += 1;
    const prevToken = get().token;
    const prevUser = get().user;
    if (
      prevToken ||
      prevUser ||
      useChatStore.getState().servers.length > 0 ||
      useChatStore.getState().currentToken !== null
    ) {
      void useVoiceStore.getState().disconnect();
    }
    resetAllSessionStores();
    resetUnauthorizedGuard();
    localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
    syncUserScopedStores(res.user.id);
    set({
      token: res.token,
      user: res.user,
      isInitializing: false,
      isSubmitting: false,
      error: null,
    });
    useVoiceStore.getState().prewarmLiveKit(res.livekit_url);
  },

  logout: async (noticeMessage) => {
    initAuthSeq += 1;
    const prevToken = get().token;
    const dmCall = useDmCallStore.getState();
    const activeDmChannelId = dmCall.dmChannelId;
    const dmCallStatus = dmCall.status;

    if (prevToken && dmCallStatus !== "idle" && activeDmChannelId) {
      dmCall.reset();
      try {
        await Promise.race([
          dmCallStatus === "incoming_ringing"
            ? api.declineDmCall(prevToken, activeDmChannelId)
            : api.endDmCall(prevToken, activeDmChannelId),
          new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
        ]);
      } catch {
        // Ignore network/expired token errors during logout
      }
    } else {
      dmCall.reset();
    }

    localStorage.removeItem(TOKEN_STORAGE_KEY);
    await useVoiceStore.getState().disconnect();
    resetAllSessionStores();
    syncUserScopedStores(null);
    set({
      token: null,
      user: null,
      isInitializing: false,
      isSubmitting: false,
      error: typeof noticeMessage === "string" ? noticeMessage : null,
    });
  },

  updateProfile: async (payload) => {
    const token = get().token;
    const prevUser = get().user;
    if (!token || !prevUser) {
      throw new Error("Chưa đăng nhập");
    }

    const nextDisplayName =
      payload.display_name !== undefined
        ? payload.display_name
        : prevUser.display_name;
    const nextAvatarUrl =
      payload.avatar_url !== undefined ? payload.avatar_url : prevUser.avatar_url;
    const nextBannerUrl =
      payload.banner_url !== undefined ? payload.banner_url : prevUser.banner_url;
    const nextBannerColor =
      payload.banner_color !== undefined
        ? payload.banner_color
        : prevUser.banner_color;
    const nextBio = payload.bio !== undefined ? payload.bio : prevUser.bio;
    const nextPronouns =
      payload.pronouns !== undefined ? payload.pronouns : prevUser.pronouns;
    const nextStatus =
      payload.status !== undefined ? payload.status : prevUser.status;
    const nextCustomStatusText =
      payload.custom_status_text !== undefined
        ? payload.custom_status_text
        : prevUser.custom_status_text;
    const nextCustomStatusEmoji =
      payload.custom_status_emoji !== undefined
        ? payload.custom_status_emoji
        : prevUser.custom_status_emoji;
    const nextCustomStatusExpiresAt =
      payload.custom_status_expires_at !== undefined
        ? payload.custom_status_expires_at
        : prevUser.custom_status_expires_at;
    const nextProfileAccentColor =
      payload.profile_accent_color !== undefined
        ? payload.profile_accent_color
        : prevUser.profile_accent_color;

    const optimisticUser: User = {
      ...prevUser,
      display_name: nextDisplayName,
      avatar_url: nextAvatarUrl,
      banner_url: nextBannerUrl,
      banner_color: nextBannerColor,
      bio: nextBio,
      pronouns: nextPronouns,
      status: nextStatus,
      custom_status_text: nextCustomStatusText,
      custom_status_emoji: nextCustomStatusEmoji,
      custom_status_expires_at: nextCustomStatusExpiresAt,
      profile_accent_color: nextProfileAccentColor,
    };

    const prevChatState = useChatStore.getState();
    const prevChatUser = prevChatState.currentUser;
    const prevMembersByServer = prevChatState.membersByServer;
    const prevVoicePresence = prevChatState.voicePresenceByChannel;

    // 0ms Optimistic propagation across Auth + Chat + Members + Voice Presence
    set({ user: optimisticUser });

    const nextMembersByServer: typeof prevMembersByServer = {};
    for (const [sid, list] of Object.entries(prevMembersByServer)) {
      nextMembersByServer[sid] = list.map((m) =>
        m.user_id === prevUser.id
          ? {
              ...m,
              display_name: nextDisplayName,
              avatar_url: nextAvatarUrl,
              banner_url: nextBannerUrl,
              banner_color: nextBannerColor,
              bio: nextBio,
              pronouns: nextPronouns,
              status: nextStatus,
              custom_status_text: nextCustomStatusText,
              custom_status_emoji: nextCustomStatusEmoji,
              custom_status_expires_at: nextCustomStatusExpiresAt,
              profile_accent_color: nextProfileAccentColor,
            }
          : m,
      );
    }

    const nextVoicePresence: typeof prevVoicePresence = {};
    for (const [cid, list] of Object.entries(prevVoicePresence)) {
      nextVoicePresence[cid] = list.map((v) =>
        v.user_id === prevUser.id
          ? {
              ...v,
              display_name: nextDisplayName,
              avatar_url: nextAvatarUrl,
            }
          : v,
      );
    }

    useChatStore.setState({
      currentUser: {
        id: prevUser.id,
        username: prevUser.username,
        display_name: nextDisplayName,
        avatar_url: nextAvatarUrl,
      },
      membersByServer: nextMembersByServer,
      voicePresenceByChannel: nextVoicePresence,
    });

    try {
      const updatedUser = await api.updateProfile(token, payload);
      set({ user: updatedUser });
      useChatStore.getState().setCurrentSession(token, {
        id: updatedUser.id,
        username: updatedUser.username,
        display_name: updatedUser.display_name,
        avatar_url: updatedUser.avatar_url,
      });
      return updatedUser;
    } catch (err) {
      set({ user: prevUser });
      useChatStore.setState({
        currentUser: prevChatUser,
        membersByServer: prevMembersByServer,
        voicePresenceByChannel: prevVoicePresence,
      });
      throw err;
    }
  },

  uploadBanner: async (file) => {
    const token = get().token;
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    const updatedUser = await api.uploadBanner(token, file);
    set({ user: updatedUser });
    useChatStore.setState((state) => {
      const nextMembersByServer: typeof state.membersByServer = {};
      for (const [sid, list] of Object.entries(state.membersByServer)) {
        nextMembersByServer[sid] = list.map((m) =>
          m.user_id === updatedUser.id
            ? { ...m, banner_url: updatedUser.banner_url }
            : m,
        );
      }
      return { membersByServer: nextMembersByServer };
    });
    return updatedUser;
  },

  changePassword: async (payload) => {
    const token = get().token;
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    const res = await api.changePassword(token, payload);
    if (res.token) {
      const currentUser = get().user;
      resetUnauthorizedGuard();
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      set({ token: res.token });
      useChatStore.getState().setCurrentSession(
        res.token,
        currentUser
          ? {
              id: currentUser.id,
              username: currentUser.username,
              display_name: currentUser.display_name,
              avatar_url: currentUser.avatar_url,
            }
          : useChatStore.getState().currentUser,
      );
    }
    return res.message;
  },

  changeUsername: async (payload) => {
    const token = get().token;
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    const res = await api.changeUsername(token, payload);
    resetUnauthorizedGuard();
    localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
    set({ token: res.token, user: res.user });
    useChatStore.getState().setCurrentSession(res.token, {
      id: res.user.id,
      username: res.user.username,
      display_name: res.user.display_name,
      avatar_url: res.user.avatar_url,
    });
    return res.user;
  },

  deleteAccount: async (payload) => {
    const token = get().token;
    const deletedUserId = get().user?.id ?? null;
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    await api.deleteAccount(token, payload);
    purgeDeletedUserStorage(deletedUserId);
    await get().logout();
  },

  clearError: () => set({ error: null }),
}));

registerUnauthorizedHandler(async (expiredMessage) => {
  const state = useAuthStore.getState();
  if (state.isInitializing) {
    return;
  }
  if (!state.token && !localStorage.getItem(TOKEN_STORAGE_KEY)) {
    return;
  }
  await state.logout(expiredMessage);
});
