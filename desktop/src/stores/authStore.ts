import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import type {
  AuthResponse,
  OtpActionResponse,
  UpdateProfilePayload,
  User,
} from "../types/api";
import { useChatStore } from "./chatStore";
import { useVoiceStore } from "./voiceStore";

const TOKEN_STORAGE_KEY = "discord_rust_jwt";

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
  logout: () => Promise<void>;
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
    const savedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!savedToken) {
      set({ token: null, user: null, isInitializing: false });
      return;
    }

    set({ isInitializing: true, error: null });
    try {
      const user = await api.me(savedToken);
      set({ token: savedToken, user, isInitializing: false });
      useVoiceStore.getState().prewarmLiveKit(user.livekit_url);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        set({ token: null, user: null, isInitializing: false });
      } else {
        set({
          token: null,
          user: null,
          isInitializing: false,
          error: formatVietnameseError(
            err,
            "Không thể kết nối tới máy chủ xác thực.",
          ),
        });
      }
    }
  },

  login: async (identifier, password) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await api.login({ identifier, password });
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      set({ token: res.token, user: res.user, isSubmitting: false, error: null });
      useVoiceStore.getState().prewarmLiveKit(res.livekit_url);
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
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      set({ token: res.token, user: res.user, isSubmitting: false, error: null });
      useVoiceStore.getState().prewarmLiveKit(res.livekit_url);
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
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      set({ token: res.token, user: res.user, isSubmitting: false, error: null });
      useVoiceStore.getState().prewarmLiveKit(res.livekit_url);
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
    localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
    set({
      token: res.token,
      user: res.user,
      isSubmitting: false,
      error: null,
    });
    useVoiceStore.getState().prewarmLiveKit(res.livekit_url);
  },

  logout: async () => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    await useVoiceStore.getState().disconnect();
    useChatStore.getState().reset();
    set({ token: null, user: null, isSubmitting: false, error: null });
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
    return res.message;
  },

  changeUsername: async (payload) => {
    const token = get().token;
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    const res = await api.changeUsername(token, payload);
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
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    await api.deleteAccount(token, payload);
    await get().logout();
  },

  clearError: () => set({ error: null }),
}));
