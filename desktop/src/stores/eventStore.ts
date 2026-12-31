import { create } from "zustand";
import { api } from "../lib/api";
import type {
  ServerEventResponse,
  ServerEventRsvpStatusResponse,
  ServerEventRsvpUser,
  ServerEventStatus,
} from "../types/api";

export type EventFetchStatus = "upcoming" | "past" | "all";

interface EventStoreState {
  eventsByServer: Record<string, ServerEventResponse[]>;
  loadedUpcomingByServer: Record<string, boolean>;
  rsvpsByEvent: Record<string, ServerEventRsvpUser[]>;

  fetchServerEvents: (
    serverId: string,
    status: EventFetchStatus,
    token: string,
  ) => Promise<ServerEventResponse[]>;
  fetchEventRsvps: (
    serverId: string,
    eventId: string,
    token: string,
    limit?: number,
  ) => Promise<ServerEventRsvpUser[]>;
  onEventCreated: (serverId: string, event: ServerEventResponse) => void;
  onEventUpdated: (serverId: string, event: ServerEventResponse) => void;
  removeEvent: (serverId: string, eventId: string) => void;
  onEventRsvpUpdated: (
    payload: {
      server_id: string;
      event_id: string;
      user_id: string;
      rsvped: boolean;
      rsvp_count: number;
    },
    currentUserId: string | null,
  ) => void;
  setEventRsvpStatus: (
    serverId: string,
    eventId: string,
    status: ServerEventRsvpStatusResponse,
  ) => void;
  purgeServerEvents: (serverId: string) => void;
  purgeChannelEvents: (serverId: string, channelId: string) => void;
  detachDeletedChannel: (serverId: string, channelId: string) => void;
  flushInactiveEventRsvps: () => void;
  reset: () => void;
}

const inflightEventFetches = new Map<string, Promise<ServerEventResponse[]>>();

function isUpcomingStatus(status: ServerEventStatus): boolean {
  return status === "active" || status === "scheduled";
}

function statusRank(status: ServerEventStatus): number {
  if (status === "active") return 0;
  if (status === "scheduled") return 1;
  return 2;
}

export function sortServerEvents(
  events: ServerEventResponse[],
): ServerEventResponse[] {
  return [...events].sort((a, b) => {
    const rankDiff = statusRank(a.status) - statusRank(b.status);
    if (rankDiff !== 0) return rankDiff;

    const aTime = Date.parse(a.starts_at) || 0;
    const bTime = Date.parse(b.starts_at) || 0;
    if (aTime !== bTime) {
      return isUpcomingStatus(a.status) ? aTime - bTime : bTime - aTime;
    }
    return a.id.localeCompare(b.id);
  });
}

function upsertEvent(
  list: ServerEventResponse[],
  incoming: ServerEventResponse,
): ServerEventResponse[] {
  const existing = list.find((ev) => ev.id === incoming.id);
  // WS broadcasts carry user_rsvped=false; preserve existing local RSVP state if already cached.
  const merged: ServerEventResponse = existing
    ? { ...incoming, user_rsvped: existing.user_rsvped }
    : incoming;
  const next = existing
    ? list.map((ev) => (ev.id === incoming.id ? merged : ev))
    : [...list, merged];
  return sortServerEvents(next);
}

export const useEventStore = create<EventStoreState>((set, get) => ({
  eventsByServer: {},
  loadedUpcomingByServer: {},
  rsvpsByEvent: {},

  fetchServerEvents: async (serverId, status, token) => {
    const inflightKey = `${serverId}:${status}`;
    const existingPromise = inflightEventFetches.get(inflightKey);
    if (existingPromise) return existingPromise;

    const promise = (async () => {
      const fetched = await api.listServerEvents(token, serverId, status);
      set((state) => {
        const current = state.eventsByServer[serverId] ?? [];
        let nextList: ServerEventResponse[];
        if (status === "upcoming") {
          const pastOnly = current.filter((ev) => !isUpcomingStatus(ev.status));
          nextList = sortServerEvents([...fetched, ...pastOnly]);
        } else if (status === "past") {
          const upcomingOnly = current.filter((ev) =>
            isUpcomingStatus(ev.status),
          );
          nextList = sortServerEvents([...upcomingOnly, ...fetched]);
        } else {
          nextList = sortServerEvents(fetched);
        }

        return {
          eventsByServer: {
            ...state.eventsByServer,
            [serverId]: nextList,
          },
          loadedUpcomingByServer:
            status === "upcoming" || status === "all"
              ? { ...state.loadedUpcomingByServer, [serverId]: true }
              : state.loadedUpcomingByServer,
        };
      });
      return fetched;
    })().finally(() => {
      inflightEventFetches.delete(inflightKey);
    });

    inflightEventFetches.set(inflightKey, promise);
    return promise;
  },

  fetchEventRsvps: async (serverId, eventId, token, limit = 50) => {
    const users = await api.listServerEventRsvps(token, serverId, eventId, limit);
    set((state) => ({
      rsvpsByEvent: {
        ...state.rsvpsByEvent,
        [eventId]: users,
      },
    }));
    return users;
  },

  onEventCreated: (serverId, event) => {
    set((state) => ({
      eventsByServer: {
        ...state.eventsByServer,
        [serverId]: upsertEvent(state.eventsByServer[serverId] ?? [], event),
      },
    }));
  },

  onEventUpdated: (serverId, event) => {
    set((state) => ({
      eventsByServer: {
        ...state.eventsByServer,
        [serverId]: upsertEvent(state.eventsByServer[serverId] ?? [], event),
      },
    }));
  },

  removeEvent: (serverId, eventId) => {
    set((state) => {
      const current = state.eventsByServer[serverId];
      const { [eventId]: _removedRsvps, ...restRsvps } = state.rsvpsByEvent;
      if (!current) {
        return { rsvpsByEvent: restRsvps };
      }
      return {
        eventsByServer: {
          ...state.eventsByServer,
          [serverId]: current.filter((ev) => ev.id !== eventId),
        },
        rsvpsByEvent: restRsvps,
      };
    });
  },

  onEventRsvpUpdated: (payload, currentUserId) => {
    set((state) => {
      const current = state.eventsByServer[payload.server_id];
      const { [payload.event_id]: _staleRsvps, ...restRsvps } =
        state.rsvpsByEvent;
      if (!current) {
        return { rsvpsByEvent: restRsvps };
      }
      const isSelf = Boolean(currentUserId && payload.user_id === currentUserId);
      return {
        eventsByServer: {
          ...state.eventsByServer,
          [payload.server_id]: current.map((ev) =>
            ev.id === payload.event_id
              ? {
                  ...ev,
                  rsvp_count: payload.rsvp_count,
                  user_rsvped: isSelf ? payload.rsvped : ev.user_rsvped,
                }
              : ev,
          ),
        },
        rsvpsByEvent: restRsvps,
      };
    });
  },

  setEventRsvpStatus: (serverId, eventId, status) => {
    set((state) => {
      const current = state.eventsByServer[serverId];
      const { [eventId]: _staleRsvps, ...restRsvps } = state.rsvpsByEvent;
      if (!current) {
        return { rsvpsByEvent: restRsvps };
      }
      return {
        eventsByServer: {
          ...state.eventsByServer,
          [serverId]: current.map((ev) =>
            ev.id === eventId
              ? {
                  ...ev,
                  rsvp_count: status.rsvp_count,
                  user_rsvped: status.user_rsvped,
                }
              : ev,
          ),
        },
        rsvpsByEvent: restRsvps,
      };
    });
  },

  purgeServerEvents: (serverId) => {
    set((state) => {
      const removedEvents = state.eventsByServer[serverId] ?? [];
      const { [serverId]: _ev, ...restEvents } = state.eventsByServer;
      const { [serverId]: _loaded, ...restLoaded } =
        state.loadedUpcomingByServer;
      const nextRsvps = { ...state.rsvpsByEvent };
      for (const ev of removedEvents) {
        delete nextRsvps[ev.id];
      }
      return {
        eventsByServer: restEvents,
        loadedUpcomingByServer: restLoaded,
        rsvpsByEvent: nextRsvps,
      };
    });
  },

  purgeChannelEvents: (serverId, channelId) => {
    set((state) => {
      const current = state.eventsByServer[serverId];
      if (!current) return state;
      const removed = current.filter((ev) => ev.channel_id === channelId);
      if (removed.length === 0) return state;
      const nextRsvps = { ...state.rsvpsByEvent };
      for (const ev of removed) {
        delete nextRsvps[ev.id];
      }
      return {
        eventsByServer: {
          ...state.eventsByServer,
          [serverId]: current.filter((ev) => ev.channel_id !== channelId),
        },
        rsvpsByEvent: nextRsvps,
      };
    });
  },

  detachDeletedChannel: (serverId, channelId) => {
    set((state) => {
      const current = state.eventsByServer[serverId];
      if (!current || !current.some((ev) => ev.channel_id === channelId)) {
        return state;
      }
      return {
        eventsByServer: {
          ...state.eventsByServer,
          [serverId]: current.map((ev) =>
            ev.channel_id === channelId
              ? {
                  ...ev,
                  channel_id: null,
                  channel_name: null,
                  channel_kind: null,
                }
              : ev,
          ),
        },
      };
    });
  },

  flushInactiveEventRsvps: () => {
    if (Object.keys(get().rsvpsByEvent).length > 0) {
      set({ rsvpsByEvent: {} });
    }
  },

  reset: () => {
    inflightEventFetches.clear();
    set({
      eventsByServer: {},
      loadedUpcomingByServer: {},
      rsvpsByEvent: {},
    });
  },
}));
