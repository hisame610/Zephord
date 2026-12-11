import { Plus } from "lucide-react";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";

interface ServerSidebarProps {
  onOpenServerModal: () => void;
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function ServerSidebar({ onOpenServerModal }: ServerSidebarProps) {
  const token = useAuthStore((s) => s.token);
  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const selectServer = useChatStore((s) => s.selectServer);

  return (
    <aside className="flex h-full w-[72px] shrink-0 flex-col items-center gap-2 bg-[#1e1f22] py-3">
      <div
        title="Zephord"
        className="mb-1 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#313338] text-xs font-bold tracking-wider text-[#5865f2] select-none"
      >
        ZP
      </div>

      <div className="h-[2px] w-8 rounded-full bg-[#35363c]" />

      <div className="flex flex-1 flex-col items-center gap-2 overflow-y-auto py-1">
        {servers.map((server) => {
          const isActive = server.id === activeServerId;
          return (
            <div key={server.id} className="group relative flex items-center">
              <span
                className={`absolute -left-3 w-1 rounded-r-full bg-white transition-all ${
                  isActive
                    ? "h-10"
                    : "h-0 group-hover:h-5"
                }`}
              />
              <button
                type="button"
                title={server.name}
                onClick={() => {
                  if (token) void selectServer(token, server.id);
                }}
                className={`flex h-12 w-12 items-center justify-center overflow-hidden text-sm font-semibold transition-all ${
                  isActive
                    ? "rounded-2xl bg-[#5865f2] text-white"
                    : "rounded-3xl bg-[#313338] text-[#dbdee1] hover:rounded-2xl hover:bg-[#5865f2] hover:text-white"
                }`}
              >
                {server.icon_url ? (
                  <img
                    src={server.icon_url}
                    alt={server.name}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  getInitials(server.name)
                )}
              </button>
            </div>
          );
        })}

        <button
          type="button"
          title="Tạo Server mới hoặc Tham gia bằng Mã mời"
          onClick={onOpenServerModal}
          className="mt-1 flex h-12 w-12 items-center justify-center rounded-3xl bg-[#313338] text-[#23a55a] transition-all hover:rounded-2xl hover:bg-[#23a55a] hover:text-white"
        >
          <Plus className="h-6 w-6" />
        </button>
      </div>
    </aside>
  );
}
