import { create } from "zustand";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import type { ServerEmoji } from "../types/api";
import { useAuthStore } from "./authStore";

export const EMPTY_EMOJI_IDS: string[] = [];
export const EMPTY_SERVER_EMOJIS: ServerEmoji[] = [];

export const CUSTOM_EMOJI_TOKEN_REGEX =
  /^<(a?):([a-zA-Z0-9_]{2,32}):([0-9a-fA-F-]{36})>$/;

export const CUSTOM_EMOJI_GLOBAL_REGEX =
  /<(a?):([a-zA-Z0-9_]{2,32}):([0-9a-fA-F-]{36})>/g;

export function formatCustomEmojiToken(
  emoji: Pick<ServerEmoji, "id" | "name" | "is_animated">,
): string {
  return `<${emoji.is_animated ? "a" : ""}:${emoji.name}:${emoji.id}>`;
}

export function parseCustomEmojiToken(
  raw: string,
): { isAnimated: boolean; name: string; id: string } | null {
  const match = CUSTOM_EMOJI_TOKEN_REGEX.exec(raw.trim());
  if (!match) return null;
  return {
    isAnimated: match[1] === "a",
    name: match[2],
    id: match[3],
  };
}

export interface ServerEmojiMeta {
  name: string;
  icon_url?: string | null;
}

interface EmojiState {
  emojisById: Record<string, ServerEmoji>;
  emojiById: Record<string, ServerEmoji>;
  emojisByServer: Record<string, ServerEmoji[]>;
  emojiIdsByServer: Record<string, string[]>;
  loadedServerIds: Record<string, boolean>;
  serverMetaById: Record<string, ServerEmojiMeta>;
  isLoading: boolean;
  error: string | null;

  fetchMyEmojis: (tokenOverride?: string | null) => Promise<void>;
  fetchServerEmojis: (
    serverId: string,
    tokenOverride?: string | null,
  ) => Promise<void>;
  uploadServerEmoji: (
    serverId: string,
    name: string,
    file: File,
  ) => Promise<ServerEmoji>;
  deleteServerEmoji: (serverId: string, emojiId: string) => Promise<void>;
  clear: () => void;
}

export const useEmojiStore = create<EmojiState>((set) => ({
  emojisById: {},
  emojiById: {},
  emojisByServer: {},
  emojiIdsByServer: {},
  loadedServerIds: {},
  serverMetaById: {},
  isLoading: false,
  error: null,

  fetchMyEmojis: async (tokenOverride) => {
    const token = tokenOverride ?? useAuthStore.getState().token;
    if (!token) {
      set({
        emojisById: {},
        emojiById: {},
        emojisByServer: {},
        emojiIdsByServer: {},
        loadedServerIds: {},
        serverMetaById: {},
        isLoading: false,
        error: null,
      });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      const items = await api.listMyEmojis(token);
      const emojisById: Record<string, ServerEmoji> = {};
      const emojisByServer: Record<string, ServerEmoji[]> = {};
      const emojiIdsByServer: Record<string, string[]> = {};
      const loadedServerIds: Record<string, boolean> = {};
      const serverMetaById: Record<string, ServerEmojiMeta> = {};

      for (const item of items) {
        const emoji: ServerEmoji = {
          id: item.id,
          server_id: item.server_id,
          name: item.name,
          image_url: item.image_url,
          is_animated: item.is_animated,
          uploaded_by: item.uploaded_by,
          created_at: item.created_at,
        };
        emojisById[item.id] = emoji;

        if (!emojisByServer[item.server_id]) {
          emojisByServer[item.server_id] = [];
        }
        emojisByServer[item.server_id].push(emoji);

        if (!emojiIdsByServer[item.server_id]) {
          emojiIdsByServer[item.server_id] = [];
        }
        emojiIdsByServer[item.server_id].push(item.id);
        loadedServerIds[item.server_id] = true;

        if (!serverMetaById[item.server_id]) {
          serverMetaById[item.server_id] = {
            name: item.server_name,
            icon_url: item.server_icon_url,
          };
        }
      }

      set({
        emojisById,
        emojiById: emojisById,
        emojisByServer,
        emojiIdsByServer,
        loadedServerIds,
        serverMetaById,
        isLoading: false,
        error: null,
      });
    } catch (err) {
      set({
        isLoading: false,
        error: formatVietnameseError(
          err,
          "Không thể tải danh sách emoji tùy chỉnh.",
        ),
      });
    }
  },

  fetchServerEmojis: async (serverId, tokenOverride) => {
    const token = tokenOverride ?? useAuthStore.getState().token;
    if (!token || !serverId) return;

    try {
      const items = await api.listServerEmojis(token, serverId);
      set((state) => {
        const nextById = { ...state.emojisById };
        const prevIds = state.emojiIdsByServer[serverId] ?? [];
        for (const oldId of prevIds) {
          delete nextById[oldId];
        }
        const nextIds: string[] = [];
        for (const emoji of items) {
          nextById[emoji.id] = emoji;
          nextIds.push(emoji.id);
        }
        return {
          emojisById: nextById,
          emojiById: nextById,
          emojisByServer: {
            ...state.emojisByServer,
            [serverId]: items,
          },
          emojiIdsByServer: {
            ...state.emojiIdsByServer,
            [serverId]: nextIds,
          },
          loadedServerIds: {
            ...state.loadedServerIds,
            [serverId]: true,
          },
        };
      });
    } catch {
      // Bỏ qua lỗi mạng tạm thời khi tự động đồng bộ emoji máy chủ
    }
  },

  uploadServerEmoji: async (serverId, name, file) => {
    const token = useAuthStore.getState().token;
    if (!token) {
      throw new Error("Bạn chưa đăng nhập.");
    }

    const created = await api.uploadServerEmoji(token, serverId, name, file);
    set((state) => {
      const prevIds = state.emojiIdsByServer[serverId] ?? [];
      const nextIds = prevIds.includes(created.id)
        ? prevIds
        : [created.id, ...prevIds];
      const prevList = state.emojisByServer[serverId] ?? [];
      const nextList = prevList.some((e) => e.id === created.id)
        ? prevList
        : [created, ...prevList];
      const nextById = {
        ...state.emojisById,
        [created.id]: created,
      };
      return {
        emojisById: nextById,
        emojiById: nextById,
        emojisByServer: {
          ...state.emojisByServer,
          [serverId]: nextList,
        },
        emojiIdsByServer: {
          ...state.emojiIdsByServer,
          [serverId]: nextIds,
        },
        loadedServerIds: {
          ...state.loadedServerIds,
          [serverId]: true,
        },
      };
    });
    return created;
  },

  deleteServerEmoji: async (serverId, emojiId) => {
    const token = useAuthStore.getState().token;
    if (!token) {
      throw new Error("Bạn chưa đăng nhập.");
    }

    await api.deleteServerEmoji(token, serverId, emojiId);
    set((state) => {
      const nextById = { ...state.emojisById };
      delete nextById[emojiId];

      const prevIds = state.emojiIdsByServer[serverId] ?? [];
      const nextIds = prevIds.filter((id) => id !== emojiId);
      const prevList = state.emojisByServer[serverId] ?? [];
      const nextList = prevList.filter((e) => e.id !== emojiId);

      return {
        emojisById: nextById,
        emojiById: nextById,
        emojisByServer: {
          ...state.emojisByServer,
          [serverId]: nextList,
        },
        emojiIdsByServer: {
          ...state.emojiIdsByServer,
          [serverId]: nextIds,
        },
      };
    });
  },

  clear: () => {
    set({
      emojisById: {},
      emojiById: {},
      emojisByServer: {},
      emojiIdsByServer: {},
      loadedServerIds: {},
      serverMetaById: {},
      isLoading: false,
      error: null,
    });
  },
}));
