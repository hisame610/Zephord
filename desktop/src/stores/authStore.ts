import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import type {
  AuthResponse,
  OtpActionResponse,
  User,
  UserStatus,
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
  updateProfile: (payload: {
    display_name?: string | null;
    avatar_url?: string | null;
    status?: UserStatus;
  }) => Promise<User>;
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
    if (!token) {
      throw new Error("Chưa đăng nhập");
    }
    const updatedUser = await api.updateProfile(token, payload);
    set({ user: updatedUser });

    const { activeServerId, loadServerMembers, setCurrentSession } =
      useChatStore.getState();
    setCurrentSession(token, {
      id: updatedUser.id,
      username: updatedUser.username,
      display_name: updatedUser.display_name,
      avatar_url: updatedUser.avatar_url,
    });
    if (activeServerId) {
      void loadServerMembers(token, activeServerId);
    }
    return updatedUser;
  },

  clearError: () => set({ error: null }),
}));
