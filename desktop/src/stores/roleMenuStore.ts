import { create } from "zustand";
import { api } from "../lib/api";
import type { RoleMenuResponse } from "../types/api";

interface RoleMenuStoreState {
  menusByServer: Record<string, RoleMenuResponse[]>;
  loadedByServer: Record<string, boolean>;

  fetchRoleMenus: (
    serverId: string,
    token: string,
  ) => Promise<RoleMenuResponse[]>;
  upsertMenu: (serverId: string, menu: RoleMenuResponse) => void;
  removeMenu: (serverId: string, menuId: string) => void;
  invalidateServerRoleMenus: (serverId: string) => void;
  purgeServerRoleMenus: (serverId: string) => void;
  reset: () => void;
}

const inflightRoleMenuFetches = new Map<string, Promise<RoleMenuResponse[]>>();

function sortMenuItems(menu: RoleMenuResponse): RoleMenuResponse {
  return {
    ...menu,
    items: [...menu.items].sort((a, b) => a.position - b.position),
  };
}

export function sortRoleMenus(menus: RoleMenuResponse[]): RoleMenuResponse[] {
  return [...menus].map(sortMenuItems).sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    const aTime = Date.parse(a.created_at) || 0;
    const bTime = Date.parse(b.created_at) || 0;
    if (aTime !== bTime) return aTime - bTime;
    return a.id.localeCompare(b.id);
  });
}

export const useRoleMenuStore = create<RoleMenuStoreState>((set) => ({
  menusByServer: {},
  loadedByServer: {},

  fetchRoleMenus: async (serverId, token) => {
    const existing = inflightRoleMenuFetches.get(serverId);
    if (existing) return existing;

    const promise = (async () => {
      const fetched = await api.listRoleMenus(token, serverId);
      const sorted = sortRoleMenus(fetched);
      set((state) => ({
        menusByServer: {
          ...state.menusByServer,
          [serverId]: sorted,
        },
        loadedByServer: {
          ...state.loadedByServer,
          [serverId]: true,
        },
      }));
      return sorted;
    })();

    inflightRoleMenuFetches.set(serverId, promise);
    try {
      return await promise;
    } finally {
      if (inflightRoleMenuFetches.get(serverId) === promise) {
        inflightRoleMenuFetches.delete(serverId);
      }
    }
  },

  upsertMenu: (serverId, incoming) => {
    set((state) => {
      const current = state.menusByServer[serverId] ?? [];
      const existing = current.find((m) => m.id === incoming.id);
      const assignedByRoleId = new Map(
        (existing?.items ?? []).map((item) => [item.role_id, item.assigned]),
      );
      const merged: RoleMenuResponse = {
        ...incoming,
        items: incoming.items.map((item) => ({
          ...item,
          assigned: item.assigned || (assignedByRoleId.get(item.role_id) ?? false),
        })),
      };
      const next = existing
        ? current.map((m) => (m.id === incoming.id ? merged : m))
        : [...current, merged];
      return {
        menusByServer: {
          ...state.menusByServer,
          [serverId]: sortRoleMenus(next),
        },
      };
    });
  },

  removeMenu: (serverId, menuId) => {
    set((state) => {
      const current = state.menusByServer[serverId];
      if (!current) return state;
      const next = current.filter((m) => m.id !== menuId);
      if (next.length === current.length) return state;
      return {
        menusByServer: {
          ...state.menusByServer,
          [serverId]: next,
        },
      };
    });
  },

  invalidateServerRoleMenus: (serverId) => {
    set((state) => {
      if (!state.loadedByServer[serverId]) return state;
      return {
        loadedByServer: {
          ...state.loadedByServer,
          [serverId]: false,
        },
      };
    });
  },

  purgeServerRoleMenus: (serverId) => {
    inflightRoleMenuFetches.delete(serverId);
    set((state) => {
      const { [serverId]: _m, ...restMenus } = state.menusByServer;
      const { [serverId]: _l, ...restLoaded } = state.loadedByServer;
      return {
        menusByServer: restMenus,
        loadedByServer: restLoaded,
      };
    });
  },

  reset: () => {
    inflightRoleMenuFetches.clear();
    set({
      menusByServer: {},
      loadedByServer: {},
    });
  },
}));
