import { create } from "zustand";
import { api } from "../lib/api";
import type { ThreadMessageResponse, ThreadResponse } from "../types/api";

const DEFAULT_THREAD_MESSAGE_LIMIT = 50;

function mergeUniqueMessages(
  existing: ThreadMessageResponse[],
  incoming: ThreadMessageResponse[],
  prepend: boolean,
): ThreadMessageResponse[] {
  const byId = new Map<string, ThreadMessageResponse>();
  const order = prepend ? [...incoming, ...existing] : [...existing, ...incoming];
  for (const msg of order) {
    byId.set(msg.id, msg);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const diff = Date.parse(a.created_at) - Date.parse(b.created_at);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

function sortChannelThreadIds(
  ids: string[],
  threadsById: Record<string, ThreadResponse>,
): string[] {
  return Array.from(new Set(ids))
    .filter((id) => Boolean(threadsById[id]))
    .sort((a, b) => {
      const ta = threadsById[a];
      const tb = threadsById[b];
      return Date.parse(tb.last_message_at) - Date.parse(ta.last_message_at);
    });
}

interface ThreadState {
  activeThreadId: string | null;
  threadsById: Record<string, ThreadResponse>;
  threadIdsByChannel: Record<string, string[]>;
  messagesByThread: Record<string, ThreadMessageResponse[]>;
  hasMoreByThread: Record<string, boolean>;

  openThread: (threadId: string, token?: string | null) => void;
  closeThread: () => void;
  fetchChannelThreads: (
    channelId: string,
    status: "active" | "archived" | "all",
    token: string,
  ) => Promise<ThreadResponse[]>;
  fetchThreadMessages: (
    threadId: string,
    token: string,
    before?: string,
  ) => Promise<ThreadMessageResponse[]>;
  upsertThread: (thread: ThreadResponse) => void;
  removeThread: (threadId: string) => void;
  removeThreadByParentMessage: (
    parentMessageId: string,
    fallbackThreadId?: string | null,
  ) => void;
  onThreadMessageCreated: (
    threadId: string,
    message: ThreadMessageResponse,
    messageCount: number,
    lastMessageAt: string,
  ) => void;
  onThreadMessageUpdated: (
    threadId: string,
    message: ThreadMessageResponse,
  ) => void;
  onThreadMessageDeleted: (
    threadId: string,
    messageId: string,
    messageCount: number,
  ) => void;
  purgeChannelThreads: (channelId: string) => void;
  purgeServerThreads: (serverId: string) => void;
  flushInactiveThreadMessages: () => void;
  reset: () => void;
}

export const useThreadStore = create<ThreadState>((set, get) => ({
  activeThreadId: null,
  threadsById: {},
  threadIdsByChannel: {},
  messagesByThread: {},
  hasMoreByThread: {},

  openThread: (threadId, _token) => {
    set({ activeThreadId: threadId });
  },

  closeThread: () => {
    if (get().activeThreadId !== null) {
      set({ activeThreadId: null });
    }
  },

  fetchChannelThreads: async (channelId, status, token) => {
    const list = await api.listChannelThreads(token, channelId, { status });
    set((state) => {
      const nextThreadsById = { ...state.threadsById };
      const incomingIds: string[] = [];
      const incomingSet = new Set<string>();
      for (const thread of list) {
        nextThreadsById[thread.id] = thread;
        incomingIds.push(thread.id);
        incomingSet.add(thread.id);
      }

      const existingIds = state.threadIdsByChannel[channelId] ?? [];
      const matchesStatus = (t: ThreadResponse | undefined) => {
        if (!t) return false;
        if (status === "active") return !t.is_archived;
        if (status === "archived") return t.is_archived;
        return true;
      };

      const keptExistingIds = existingIds.filter((id) => {
        if (incomingSet.has(id)) return false;
        const existing = nextThreadsById[id];
        if (matchesStatus(existing)) {
          delete nextThreadsById[id];
          return false;
        }
        return Boolean(existing);
      });

      return {
        threadsById: nextThreadsById,
        threadIdsByChannel: {
          ...state.threadIdsByChannel,
          [channelId]: sortChannelThreadIds(
            [...keptExistingIds, ...incomingIds],
            nextThreadsById,
          ),
        },
      };
    });
    return list;
  },

  fetchThreadMessages: async (threadId, token, before) => {
    const rows = await api.listThreadMessages(token, threadId, {
      before,
      limit: DEFAULT_THREAD_MESSAGE_LIMIT,
    });
    set((state) => {
      const existing = state.messagesByThread[threadId] ?? [];
      const merged = before
        ? mergeUniqueMessages(existing, rows, true)
        : mergeUniqueMessages(existing, rows, false);
      return {
        messagesByThread: {
          ...state.messagesByThread,
          [threadId]: merged,
        },
        hasMoreByThread: {
          ...state.hasMoreByThread,
          [threadId]: rows.length >= DEFAULT_THREAD_MESSAGE_LIMIT,
        },
      };
    });
    return rows;
  },

  upsertThread: (thread) => {
    set((state) => {
      const nextThreadsById = {
        ...state.threadsById,
        [thread.id]: thread,
      };
      const existingIds = state.threadIdsByChannel[thread.channel_id] ?? [];
      return {
        threadsById: nextThreadsById,
        threadIdsByChannel: {
          ...state.threadIdsByChannel,
          [thread.channel_id]: sortChannelThreadIds(
            [...existingIds, thread.id],
            nextThreadsById,
          ),
        },
      };
    });
  },

  removeThread: (threadId) => {
    set((state) => {
      const target = state.threadsById[threadId];
      const { [threadId]: _removedThread, ...restThreads } = state.threadsById;
      const { [threadId]: _removedMsgs, ...restMessages } =
        state.messagesByThread;
      const { [threadId]: _removedMore, ...restHasMore } =
        state.hasMoreByThread;

      let nextThreadIdsByChannel = state.threadIdsByChannel;
      if (target && state.threadIdsByChannel[target.channel_id]) {
        nextThreadIdsByChannel = {
          ...state.threadIdsByChannel,
          [target.channel_id]: state.threadIdsByChannel[
            target.channel_id
          ].filter((id) => id !== threadId),
        };
      }

      return {
        activeThreadId:
          state.activeThreadId === threadId ? null : state.activeThreadId,
        threadsById: restThreads,
        threadIdsByChannel: nextThreadIdsByChannel,
        messagesByThread: restMessages,
        hasMoreByThread: restHasMore,
      };
    });
  },

  removeThreadByParentMessage: (parentMessageId, fallbackThreadId) => {
    const matchedIds = new Set<string>();
    const threads = get().threadsById;
    for (const [id, thread] of Object.entries(threads)) {
      if (thread.parent_message_id === parentMessageId) {
        matchedIds.add(id);
      }
    }
    if (fallbackThreadId) {
      matchedIds.add(fallbackThreadId);
    }
    for (const id of matchedIds) {
      get().removeThread(id);
    }
  },

  onThreadMessageCreated: (threadId, message, messageCount, lastMessageAt) => {
    set((state) => {
      const existingMsgs = state.messagesByThread[threadId] ?? [];
      const alreadyExists = existingMsgs.some((m) => m.id === message.id);
      const nextMsgs = mergeUniqueMessages(existingMsgs, [message], false);
      const existingThread = state.threadsById[threadId];

      let nextThreadsById = state.threadsById;
      let nextThreadIdsByChannel = state.threadIdsByChannel;

      if (existingThread) {
        const existingTs = Date.parse(existingThread.last_message_at) || 0;
        const incomingTs = Date.parse(lastMessageAt) || 0;
        const nextLastMessageAt =
          incomingTs >= existingTs
            ? lastMessageAt
            : existingThread.last_message_at;
        const minExpectedCount = alreadyExists
          ? existingThread.message_count
          : existingThread.message_count + 1;
        const nextMessageCount = Math.max(
          existingThread.message_count,
          messageCount,
          minExpectedCount,
        );

        nextThreadsById = {
          ...state.threadsById,
          [threadId]: {
            ...existingThread,
            message_count: nextMessageCount,
            last_message_at: nextLastMessageAt,
          },
        };

        const channelIds = state.threadIdsByChannel[existingThread.channel_id];
        if (channelIds) {
          nextThreadIdsByChannel = {
            ...state.threadIdsByChannel,
            [existingThread.channel_id]: sortChannelThreadIds(
              channelIds,
              nextThreadsById,
            ),
          };
        }
      }

      return {
        threadsById: nextThreadsById,
        threadIdsByChannel: nextThreadIdsByChannel,
        messagesByThread: {
          ...state.messagesByThread,
          [threadId]: nextMsgs,
        },
      };
    });
  },

  onThreadMessageUpdated: (threadId, message) => {
    set((state) => {
      const existing = state.messagesByThread[threadId];
      if (!existing) return state;
      return {
        messagesByThread: {
          ...state.messagesByThread,
          [threadId]: existing.map((m) => (m.id === message.id ? message : m)),
        },
      };
    });
  },

  onThreadMessageDeleted: (threadId, messageId, messageCount) => {
    set((state) => {
      const existing = state.messagesByThread[threadId];
      const existingThread = state.threadsById[threadId];
      return {
        ...(existing
          ? {
              messagesByThread: {
                ...state.messagesByThread,
                [threadId]: existing.filter((m) => m.id !== messageId),
              },
            }
          : {}),
        ...(existingThread
          ? {
              threadsById: {
                ...state.threadsById,
                [threadId]: {
                  ...existingThread,
                  message_count: messageCount,
                },
              },
            }
          : {}),
      };
    });
  },

  purgeChannelThreads: (channelId) => {
    set((state) => {
      const idsToRemove = new Set(state.threadIdsByChannel[channelId] ?? []);
      for (const [id, thread] of Object.entries(state.threadsById)) {
        if (thread.channel_id === channelId) idsToRemove.add(id);
      }
      if (
        idsToRemove.size === 0 &&
        state.threadIdsByChannel[channelId] === undefined
      ) {
        return state;
      }

      const nextThreadsById: Record<string, ThreadResponse> = {};
      for (const [id, t] of Object.entries(state.threadsById)) {
        if (!idsToRemove.has(id)) nextThreadsById[id] = t;
      }

      const nextMessages: Record<string, ThreadMessageResponse[]> = {};
      for (const [id, msgs] of Object.entries(state.messagesByThread)) {
        if (!idsToRemove.has(id)) nextMessages[id] = msgs;
      }

      const nextHasMore: Record<string, boolean> = {};
      for (const [id, more] of Object.entries(state.hasMoreByThread)) {
        if (!idsToRemove.has(id)) nextHasMore[id] = more;
      }

      const { [channelId]: _removedChannel, ...restChannels } =
        state.threadIdsByChannel;

      return {
        activeThreadId:
          state.activeThreadId && idsToRemove.has(state.activeThreadId)
            ? null
            : state.activeThreadId,
        threadsById: nextThreadsById,
        threadIdsByChannel: restChannels,
        messagesByThread: nextMessages,
        hasMoreByThread: nextHasMore,
      };
    });
  },

  purgeServerThreads: (serverId) => {
    set((state) => {
      const idsToRemove = new Set<string>();
      const channelsToRemove = new Set<string>();
      for (const [id, thread] of Object.entries(state.threadsById)) {
        if (thread.server_id === serverId) {
          idsToRemove.add(id);
          channelsToRemove.add(thread.channel_id);
        }
      }
      if (idsToRemove.size === 0) return state;

      const nextThreadsById: Record<string, ThreadResponse> = {};
      for (const [id, t] of Object.entries(state.threadsById)) {
        if (!idsToRemove.has(id)) nextThreadsById[id] = t;
      }

      const nextChannels: Record<string, string[]> = {};
      for (const [cid, ids] of Object.entries(state.threadIdsByChannel)) {
        if (!channelsToRemove.has(cid)) {
          const filtered = ids.filter((id) => !idsToRemove.has(id));
          if (filtered.length > 0) nextChannels[cid] = filtered;
        }
      }

      const nextMessages: Record<string, ThreadMessageResponse[]> = {};
      for (const [id, msgs] of Object.entries(state.messagesByThread)) {
        if (!idsToRemove.has(id)) nextMessages[id] = msgs;
      }

      const nextHasMore: Record<string, boolean> = {};
      for (const [id, more] of Object.entries(state.hasMoreByThread)) {
        if (!idsToRemove.has(id)) nextHasMore[id] = more;
      }

      return {
        activeThreadId:
          state.activeThreadId && idsToRemove.has(state.activeThreadId)
            ? null
            : state.activeThreadId,
        threadsById: nextThreadsById,
        threadIdsByChannel: nextChannels,
        messagesByThread: nextMessages,
        hasMoreByThread: nextHasMore,
      };
    });
  },

  flushInactiveThreadMessages: () => {
    set((state) => {
      const keepId = state.activeThreadId;
      const nextMessages: Record<string, ThreadMessageResponse[]> = {};
      const nextHasMore: Record<string, boolean> = {};
      if (keepId) {
        if (state.messagesByThread[keepId] !== undefined) {
          nextMessages[keepId] = state.messagesByThread[keepId];
        }
        if (state.hasMoreByThread[keepId] !== undefined) {
          nextHasMore[keepId] = state.hasMoreByThread[keepId];
        }
      }
      return {
        messagesByThread: nextMessages,
        hasMoreByThread: nextHasMore,
      };
    });
  },

  reset: () => {
    set({
      activeThreadId: null,
      threadsById: {},
      threadIdsByChannel: {},
      messagesByThread: {},
      hasMoreByThread: {},
    });
  },
}));
