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

export const CUSTOM_EMOJI_REACTION_TOKEN_REGEX =
  /^ce:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function formatCustomEmojiReactionToken(emojiId: string): string {
  return `ce:${emojiId.trim().toLowerCase()}`;
}

export function parseCustomEmojiReactionToken(raw: string): string | null {
  const match = CUSTOM_EMOJI_REACTION_TOKEN_REGEX.exec(raw.trim());
  return match ? match[1].toLowerCase() : null;
}

export function isEmojiAnimated(
  emoji: Pick<ServerEmoji, "animated" | "is_animated"> | null | undefined,
): boolean {
  if (!emoji) return false;
  return emoji.animated ?? emoji.is_animated ?? false;
}

function normalizeServerEmoji(raw: ServerEmoji): ServerEmoji {
  const animated = raw.animated ?? raw.is_animated ?? false;
  return {
    ...raw,
    animated,
    is_animated: animated,
  };
}

export function formatCustomEmojiToken(
  emoji: Pick<ServerEmoji, "id" | "name" | "animated" | "is_animated">,
): string {
  return `<${isEmojiAnimated(emoji) ? "a" : ""}:${emoji.name}:${emoji.id}>`;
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
  emojisByServer: Record<string, ServerEmoji[]>;
  emojiIdsByServer: Record<string, string[]>;
  loadedServerIds: Record<string, boolean>;
  hasFetchedMyEmojis: boolean;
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
  renameEmoji: (
    token: string | null | undefined,
    serverId: string,
    emojiId: string,
    name: string,
  ) => Promise<ServerEmoji>;
  deleteServerEmoji: (serverId: string, emojiId: string) => Promise<void>;
  upsertEmoji: (serverId: string, emoji: ServerEmoji) => void;
  onEmojiCreated: (serverId: string, emoji: ServerEmoji) => void;
  onEmojiUpdated: (serverId: string, emoji: ServerEmoji) => void;
  onEmojiDeleted: (serverId: string, emojiId: string) => void;
  removeServerEmojis: (serverId: string) => void;
  getEmojiById: (id: string) => ServerEmoji | undefined;
  getEmojiByName: (serverId: string, name: string) => ServerEmoji | undefined;
  clear: () => void;
}

export const useEmojiStore = create<EmojiState>((set, get) => ({
  emojisById: {},
  emojisByServer: {},
  emojiIdsByServer: {},
  loadedServerIds: {},
  hasFetchedMyEmojis: false,
  serverMetaById: {},
  isLoading: false,
  error: null,

  fetchMyEmojis: async (tokenOverride) => {
    const token = tokenOverride ?? useAuthStore.getState().token;
    if (!token) {
      set({
        emojisById: {},
        emojisByServer: {},
        emojiIdsByServer: {},
        loadedServerIds: {},
        hasFetchedMyEmojis: false,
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
        const emoji = normalizeServerEmoji({
          id: item.id,
          server_id: item.server_id,
          name: item.name,
          image_url: item.image_url,
          animated: item.animated ?? item.is_animated ?? false,
          is_animated: item.is_animated ?? item.animated ?? false,
          uploaded_by: item.uploaded_by,
          created_at: item.created_at,
        });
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
        emojisByServer,
        emojiIdsByServer,
        loadedServerIds,
        hasFetchedMyEmojis: true,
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
      const rawItems = await api.getServerEmojis(token, serverId);
      const items = rawItems.map(normalizeServerEmoji);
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

    const created = normalizeServerEmoji(
      await api.uploadServerEmoji(token, serverId, name, file),
    );
    get().upsertEmoji(serverId, created);
    return created;
  },

  renameEmoji: async (tokenOverride, serverId, emojiId, name) => {
    const token = tokenOverride ?? useAuthStore.getState().token;
    if (!token) {
      throw new Error("Bạn chưa đăng nhập.");
    }

    const updated = normalizeServerEmoji(
      await api.updateServerEmoji(token, serverId, emojiId, name),
    );
    get().onEmojiUpdated(serverId, updated);
    return updated;
  },

  deleteServerEmoji: async (serverId, emojiId) => {
    const token = useAuthStore.getState().token;
    if (!token) {
      throw new Error("Bạn chưa đăng nhập.");
    }

    await api.deleteServerEmoji(token, serverId, emojiId);
    get().onEmojiDeleted(serverId, emojiId);
  },

  upsertEmoji: (serverId, rawEmoji) => {
    const emoji = normalizeServerEmoji(rawEmoji);
    const targetServerId = serverId || emoji.server_id;
    set((state) => {
      const prevIds = state.emojiIdsByServer[targetServerId] ?? [];
      const nextIds = prevIds.includes(emoji.id)
        ? prevIds
        : [emoji.id, ...prevIds];

      const prevList = state.emojisByServer[targetServerId] ?? [];
      const existsInList = prevList.some((e) => e.id === emoji.id);
      const nextList = existsInList
        ? prevList.map((e) => (e.id === emoji.id ? emoji : e))
        : [emoji, ...prevList];

      const nextById = {
        ...state.emojisById,
        [emoji.id]: emoji,
      };
      return {
        emojisById: nextById,
        emojisByServer: {
          ...state.emojisByServer,
          [targetServerId]: nextList,
        },
        emojiIdsByServer: {
          ...state.emojiIdsByServer,
          [targetServerId]: nextIds,
        },
        loadedServerIds: {
          ...state.loadedServerIds,
          [targetServerId]: true,
        },
      };
    });
  },

  onEmojiCreated: (serverId, emoji) => {
    get().upsertEmoji(serverId, emoji);
  },

  onEmojiUpdated: (serverId, emoji) => {
    get().upsertEmoji(serverId, emoji);
  },

  onEmojiDeleted: (serverId, emojiId) => {
    set((state) => {
      const existing = state.emojisById[emojiId];
      const targetServerId = serverId || existing?.server_id || "";
      const nextById = { ...state.emojisById };
      delete nextById[emojiId];

      if (!targetServerId) {
        return {
          emojisById: nextById,
        };
      }

      const prevIds = state.emojiIdsByServer[targetServerId] ?? [];
      const nextIds = prevIds.filter((id) => id !== emojiId);
      const prevList = state.emojisByServer[targetServerId] ?? [];
      const nextList = prevList.filter((e) => e.id !== emojiId);

      return {
        emojisById: nextById,
        emojisByServer: {
          ...state.emojisByServer,
          [targetServerId]: nextList,
        },
        emojiIdsByServer: {
          ...state.emojiIdsByServer,
          [targetServerId]: nextIds,
        },
      };
    });
  },

  removeServerEmojis: (serverId) => {
    if (!serverId) return;
    set((state) => {
      const nextById = { ...state.emojisById };
      const prevIds = state.emojiIdsByServer[serverId] ?? [];
      for (const id of prevIds) {
        delete nextById[id];
      }
      for (const [id, emoji] of Object.entries(nextById)) {
        if (emoji.server_id === serverId) {
          delete nextById[id];
        }
      }
      const { [serverId]: _removedList, ...nextByServer } = state.emojisByServer;
      const { [serverId]: _removedIds, ...nextIdsByServer } = state.emojiIdsByServer;
      const { [serverId]: _removedLoaded, ...nextLoaded } = state.loadedServerIds;
      const { [serverId]: _removedMeta, ...nextMeta } = state.serverMetaById;
      return {
        emojisById: nextById,
        emojisByServer: nextByServer,
        emojiIdsByServer: nextIdsByServer,
        loadedServerIds: nextLoaded,
        serverMetaById: nextMeta,
      };
    });
  },

  getEmojiById: (id) => get().emojisById[id],

  getEmojiByName: (serverId, name) => {
    const lower = name.trim().toLowerCase();
    if (!lower) return undefined;
    const list = get().emojisByServer[serverId];
    if (!list) return undefined;
    return list.find((e) => e.name.toLowerCase() === lower);
  },

  clear: () => {
    set({
      emojisById: {},
      emojisByServer: {},
      emojiIdsByServer: {},
      loadedServerIds: {},
      hasFetchedMyEmojis: false,
      serverMetaById: {},
      isLoading: false,
      error: null,
    });
  },
}));
