import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { useGamingModeStore } from "../stores/gamingModeStore";

interface EmojiEntry {
  emoji: string;
  keywords: string;
}

interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  items: EmojiEntry[];
}

const RECENT_EMOJIS_KEY = "zephord_recent_emojis_v1";
const DEFAULT_RECENTS = [
  "👍",
  "❤️",
  "😂",
  "😭",
  "🔥",
  "🎉",
  "😮",
  "🥳",
  "😎",
  "🤝",
  "💯",
  "🎮",
  "⚡",
  "🚀",
  "🥰",
  "🫡",
];

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "faces",
    label: "Cảm xúc",
    icon: "😀",
    items: [
      { emoji: "😀", keywords: "cuoi vui smile happy" },
      { emoji: "😃", keywords: "cuoi lon vui ve happy" },
      { emoji: "😄", keywords: "cuoi tuoi mat hip happy" },
      { emoji: "😁", keywords: "cuoi nhe rang grin" },
      { emoji: "😆", keywords: "cuoi ha ha laugh" },
      { emoji: "😅", keywords: "cuoi guong mo hoi sweat" },
      { emoji: "🤣", keywords: "cuoi lan lon rofl haha" },
      { emoji: "😂", keywords: "cuoi ra nuoc mat lol haha" },
      { emoji: "🙂", keywords: "mim cuoi nhe" },
      { emoji: "🙃", keywords: "nguoc doi troi oi" },
      { emoji: "😉", keywords: "nhay mat wink" },
      { emoji: "😊", keywords: "cuoi hien do ma blush" },
      { emoji: "😇", keywords: "thien than ngay tho angel" },
      { emoji: "🥰", keywords: "yeu thuong tim love" },
      { emoji: "😍", keywords: "me man mat tim heart eyes" },
      { emoji: "🤩", keywords: "ngoi sao than tuong wow" },
      { emoji: "😘", keywords: "hon gio kiss" },
      { emoji: "😋", keywords: "ngon le luoi yum" },
      { emoji: "😛", keywords: "the luoi treu" },
      { emoji: "😜", keywords: "nhay mat le luoi tinh nghich" },
      { emoji: "🤪", keywords: "dien khung hai huoc zany" },
      { emoji: "🤨", keywords: "nghi ngo nhiu may" },
      { emoji: "🧐", keywords: "kinh lup soi xet" },
      { emoji: "🤓", keywords: "mot sach deo kinh nerd" },
      { emoji: "😎", keywords: "ngau kinh ram cool" },
      { emoji: "🥳", keywords: "tiec tung sinh nhat chuc mung party" },
      { emoji: "😏", keywords: "cuoi nhech mep smirk" },
      { emoji: "😒", keywords: "chan nan khinh bi" },
      { emoji: "😞", keywords: "buon that vong sad" },
      { emoji: "😔", keywords: "buon ba suy tu" },
      { emoji: "😟", keywords: "lo lang" },
      { emoji: "😕", keywords: "boi roi" },
      { emoji: "🙁", keywords: "buon nhe" },
      { emoji: "😣", keywords: "chiu dung" },
      { emoji: "😖", keywords: "kho chiu" },
      { emoji: "😫", keywords: "met moi kiet suc" },
      { emoji: "😩", keywords: "ren ri chan" },
      { emoji: "🥺", keywords: "nan ni mat long lanh xin xo" },
      { emoji: "😢", keywords: "khoc mot giot le sad cry" },
      { emoji: "😭", keywords: "khoc oa nuoc mat hu hu cry" },
      { emoji: "😤", keywords: "buc tuc phuong mui" },
      { emoji: "😠", keywords: "tuc gian angry" },
      { emoji: "😡", keywords: "gian du do mat mad" },
      { emoji: "🤬", keywords: "chui the tuc gian" },
      { emoji: "🤯", keywords: "no nao soc mind blown" },
      { emoji: "😳", keywords: "ngai ngung do mat" },
      { emoji: "🥵", keywords: "nong buc hot" },
      { emoji: "🥶", keywords: "lanh cong cold" },
      { emoji: "😱", keywords: "hoang hot so hai scream" },
      { emoji: "😨", keywords: "so set" },
      { emoji: "😰", keywords: "lo so toat mo hoi" },
      { emoji: "😓", keywords: "buon met" },
      { emoji: "🤗", keywords: "om hug" },
      { emoji: "🤔", keywords: "suy nghi think" },
      { emoji: "🫡", keywords: "chao nghiem tuc tuan lenh salute" },
      { emoji: "🤭", keywords: "che mieng cuoi tham" },
      { emoji: "🤫", keywords: "suyt im lang" },
      { emoji: "🤥", keywords: "noi doi mui dai" },
      { emoji: "😶", keywords: "khong noi nen loi" },
      { emoji: "😐", keywords: "bo tay mat lanh" },
      { emoji: "😑", keywords: "vo cam" },
      { emoji: "😬", keywords: "ngai can rang" },
      { emoji: "🙄", keywords: "dao mat ngan ngam" },
      { emoji: "😮", keywords: "o mieng ngac nhien wow" },
      { emoji: "😯", keywords: "sung sot" },
      { emoji: "😲", keywords: "kinh ngac" },
      { emoji: "🥱", keywords: "ngap buon ngu" },
      { emoji: "😴", keywords: "ngu ngon zzz sleep" },
      { emoji: "🤤", keywords: "chay nuoc mieng them" },
      { emoji: "😵", keywords: "chong mat hoa mat" },
      { emoji: "🫠", keywords: "tan chay ngai ngung melt" },
      { emoji: "🤐", keywords: "khoa mieng giu bi mat" },
      { emoji: "🥴", keywords: "say xin chong mat" },
      { emoji: "🤢", keywords: "buon non ghe" },
      { emoji: "🤮", keywords: "non mua" },
      { emoji: "🤧", keywords: "hat xi cam" },
      { emoji: "😷", keywords: "deo khau trang om" },
      { emoji: "🤒", keywords: "sot om" },
      { emoji: "🤕", keywords: "dau dau bang bo" },
      { emoji: "😈", keywords: "ac quy cuoi tinh nghich" },
      { emoji: "🤡", keywords: "chu he clown hai" },
      { emoji: "👻", keywords: "con ma ghost" },
      { emoji: "💀", keywords: "dau lau chet cuoi skull" },
      { emoji: "👽", keywords: "nguoi ngoai hanh tinh" },
      { emoji: "🤖", keywords: "robot may moc" },
      { emoji: "💩", keywords: "cuc phan hai huoc" },
    ],
  },
  {
    id: "gestures",
    label: "Cử chỉ",
    icon: "👍",
    items: [
      { emoji: "👍", keywords: "thich ok dong y like good" },
      { emoji: "👎", keywords: "khong thich che dislike" },
      { emoji: "👏", keywords: "vo tay hoan ho clap" },
      { emoji: "🙌", keywords: "gio tay an mung" },
      { emoji: "🤝", keywords: "bat tay hop tac deal" },
      { emoji: "🙏", keywords: "cam on xin chao chap tay please" },
      { emoji: "✌️", keywords: "chien thang peace hi" },
      { emoji: "🤞", keywords: "chuc may man chéo ngón tay" },
      { emoji: "🤟", keywords: "yeu rock" },
      { emoji: "🤘", keywords: "rock metal" },
      { emoji: "👌", keywords: "tuyet voi chuan ok" },
      { emoji: "🤌", keywords: "hoan hao y" },
      { emoji: "🤏", keywords: "mot chut xiu" },
      { emoji: "👈", keywords: "chi trai" },
      { emoji: "👉", keywords: "chi phai" },
      { emoji: "👆", keywords: "chi len" },
      { emoji: "👇", keywords: "chi xuong" },
      { emoji: "☝️", keywords: "mot y kien" },
      { emoji: "✋", keywords: "dung lai gio tay" },
      { emoji: "👋", keywords: "vay tay xin chao tam biet bye" },
      { emoji: "🤚", keywords: "ban tay" },
      { emoji: "🖐️", keywords: "nam ngon" },
      { emoji: "💪", keywords: "co bap manh me co len strong" },
      { emoji: "🫶", keywords: "ban tay trai tim yeu love" },
      { emoji: "🫵", keywords: "chi ban you" },
      { emoji: "🤜", keywords: "dam phai" },
      { emoji: "🤛", keywords: "dam trai cuong" },
      { emoji: "✊", keywords: "nam dam quyet tam" },
      { emoji: "👊", keywords: "cu dam brofist" },
      { emoji: "✍️", keywords: "viet ghi chu" },
      { emoji: "💅", keywords: "lam mong sang chanh" },
      { emoji: "👀", keywords: "nhin soi doi mat eyes" },
      { emoji: "🧠", keywords: "nao thong minh brain" },
      { emoji: "🫂", keywords: "om an ui hug" },
    ],
  },
  {
    id: "gaming",
    label: "Chơi game",
    icon: "🎮",
    items: [
      { emoji: "🎮", keywords: "game tay cam choi game" },
      { emoji: "🕹️", keywords: "may choi game arcade" },
      { emoji: "🎧", keywords: "tai nghe nhac voice" },
      { emoji: "🎤", keywords: "micro hat noi" },
      { emoji: "🔊", keywords: "loa am thanh soundboard" },
      { emoji: "📢", keywords: "loa thong bao" },
      { emoji: "🏆", keywords: "cup vo dich thang win" },
      { emoji: "🥇", keywords: "huy chuong vang nhat" },
      { emoji: "🥈", keywords: "huy chuong bac nhi" },
      { emoji: "🥉", keywords: "huy chuong dong ba" },
      { emoji: "🏅", keywords: "huy chuong thanh tich" },
      { emoji: "🎯", keywords: "muc tieu chinh xac target" },
      { emoji: "🎲", keywords: "xuc xac may rui" },
      { emoji: "♟️", keywords: "co vua chien thuat" },
      { emoji: "🃏", keywords: "bai joker" },
      { emoji: "⚔️", keywords: "kiem dau pk combat" },
      { emoji: "🛡️", keywords: "khien bao ve tank shield" },
      { emoji: "🏹", keywords: "cung ten xa thu" },
      { emoji: "💣", keywords: "bom no" },
      { emoji: "🧨", keywords: "phao no" },
      { emoji: "🔫", keywords: "sung ban" },
      { emoji: "💎", keywords: "kim cuong rank diamond" },
      { emoji: "👑", keywords: "vuong mien vua king" },
      { emoji: "🚀", keywords: "ten lua tang toc rocket" },
      { emoji: "🛸", keywords: "dia bay ufo" },
      { emoji: "💻", keywords: "laptop may tinh" },
      { emoji: "🖥️", keywords: "man hinh pc" },
      { emoji: "⌨️", keywords: "ban phim" },
      { emoji: "🖱️", keywords: "chuot may tinh" },
      { emoji: "📡", keywords: "tin hieu mang ping" },
      { emoji: "🔋", keywords: "pin nang luong" },
      { emoji: "⚙️", keywords: "banh rang cai dat" },
    ],
  },
  {
    id: "animals",
    label: "Động vật",
    icon: "🐱",
    items: [
      { emoji: "🐶", keywords: "cho cun dog" },
      { emoji: "🐱", keywords: "meo cat" },
      { emoji: "🐭", keywords: "chuot mouse" },
      { emoji: "🐹", keywords: "chuot hamster" },
      { emoji: "🐰", keywords: "tho bunny" },
      { emoji: "🦊", keywords: "cao fox" },
      { emoji: "🐻", keywords: "gau bear" },
      { emoji: "🐼", keywords: "gau truc panda" },
      { emoji: "🐨", keywords: "koala" },
      { emoji: "🐯", keywords: "ho cop tiger" },
      { emoji: "🦁", keywords: "su tu lion" },
      { emoji: "🐮", keywords: "bo sua cow" },
      { emoji: "🐷", keywords: "heo lon pig" },
      { emoji: "🐸", keywords: "ech pepe frog" },
      { emoji: "🐵", keywords: "khi monkey" },
      { emoji: "🙈", keywords: "khi che mat ngai" },
      { emoji: "🙉", keywords: "khi che tai" },
      { emoji: "🙊", keywords: "khi che mieng" },
      { emoji: "🐔", keywords: "ga chicken" },
      { emoji: "🐧", keywords: "chim canh cut" },
      { emoji: "🐦", keywords: "chim bird" },
      { emoji: "🐤", keywords: "ga con" },
      { emoji: "🦆", keywords: "vit duck" },
      { emoji: "🦅", keywords: "dai bang" },
      { emoji: "🦉", keywords: "cu dem" },
      { emoji: "🐺", keywords: "soi wolf" },
      { emoji: "🐝", keywords: "ong cham chi" },
      { emoji: "🦋", keywords: "buom" },
      { emoji: "🐢", keywords: "rua cham" },
      { emoji: "🐍", keywords: "ran snake" },
      { emoji: "🐙", keywords: "bach tuoc" },
      { emoji: "🦈", keywords: "ca map shark" },
      { emoji: "🐬", keywords: "ca heo" },
      { emoji: "🐳", keywords: "ca voi" },
      { emoji: "🐉", keywords: "rong dragon" },
      { emoji: "🦄", keywords: "ky lan unicorn" },
    ],
  },
  {
    id: "food",
    label: "Đồ ăn",
    icon: "🍔",
    items: [
      { emoji: "🍕", keywords: "pizza banh" },
      { emoji: "🍔", keywords: "burger hamburger" },
      { emoji: "🍟", keywords: "khoai tay chien" },
      { emoji: "🌭", keywords: "xuc xich hotdog" },
      { emoji: "🍗", keywords: "dui ga ran" },
      { emoji: "🍖", keywords: "thit suon" },
      { emoji: "🍜", keywords: "mi pho bun ramen" },
      { emoji: "🍣", keywords: "sushi ca hoi" },
      { emoji: "🍤", keywords: "tom chien" },
      { emoji: "🍙", keywords: "com nam" },
      { emoji: "🍚", keywords: "com trang" },
      { emoji: "🥟", keywords: "banh bao ha cao" },
      { emoji: "🌮", keywords: "taco" },
      { emoji: "🥪", keywords: "banh mi kep" },
      { emoji: "🍰", keywords: "banh ngot kem sinh nhat" },
      { emoji: "🎂", keywords: "banh sinh nhat" },
      { emoji: "🧁", keywords: "cupcake" },
      { emoji: "🍩", keywords: "banh donut" },
      { emoji: "🍪", keywords: "banh quy cookie" },
      { emoji: "🍫", keywords: "socola chocolate" },
      { emoji: "🍬", keywords: "keo ngot" },
      { emoji: "🍦", keywords: "kem oc que" },
      { emoji: "🍎", keywords: "tao do" },
      { emoji: "🍉", keywords: "dua hau" },
      { emoji: "🍓", keywords: "dau tay" },
      { emoji: "🍑", keywords: "qua dao" },
      { emoji: "🍌", keywords: "chuoi" },
      { emoji: "🥭", keywords: "xoai" },
      { emoji: "☕", keywords: "ca phe tra nong" },
      { emoji: "🧋", keywords: "tra sua tran chau boba" },
      { emoji: "🥤", keywords: "nuoc ngot" },
      { emoji: "🍺", keywords: "bia nhau cheers" },
      { emoji: "🍻", keywords: "cung ly bia cheers" },
      { emoji: "🥂", keywords: "sam banh chuc mung" },
      { emoji: "🍷", keywords: "ruou vang" },
    ],
  },
  {
    id: "symbols",
    label: "Biểu tượng",
    icon: "✨",
    items: [
      { emoji: "❤️", keywords: "trai tim do yeu love heart" },
      { emoji: "🩷", keywords: "tim hong pink" },
      { emoji: "💜", keywords: "tim tim zephord purple" },
      { emoji: "💙", keywords: "tim xanh duong" },
      { emoji: "💚", keywords: "tim xanh la" },
      { emoji: "💛", keywords: "tim vang" },
      { emoji: "🧡", keywords: "tim cam" },
      { emoji: "🖤", keywords: "tim den" },
      { emoji: "🤍", keywords: "tim trang" },
      { emoji: "💔", keywords: "tan vo that tinh" },
      { emoji: "❤️‍🔥", keywords: "tim chay bong dam me" },
      { emoji: "💖", keywords: "tim lap lanh" },
      { emoji: "💘", keywords: "mui ten tinh yeu" },
      { emoji: "🔥", keywords: "lua chay hot fire lit" },
      { emoji: "✨", keywords: "lap lanh sao dep" },
      { emoji: "⭐", keywords: "ngoi sao star" },
      { emoji: "🌟", keywords: "sao sang" },
      { emoji: "⚡", keywords: "tia set nhanh lightning" },
      { emoji: "💥", keywords: "no bung" },
      { emoji: "🎉", keywords: "phao hoa chuc mung" },
      { emoji: "🎊", keywords: "tung hoa chuc mung" },
      { emoji: "🎈", keywords: "bong bay" },
      { emoji: "🎁", keywords: "qua tang" },
      { emoji: "💯", keywords: "tram diem chuan 100" },
      { emoji: "✅", keywords: "dau tich dung ok check" },
      { emoji: "❌", keywords: "dau x sai khong" },
      { emoji: "⚠️", keywords: "canh bao" },
      { emoji: "❓", keywords: "hoi cham thac mac" },
      { emoji: "❗", keywords: "cham than chu y" },
      { emoji: "💤", keywords: "buon ngu zzz" },
      { emoji: "💢", keywords: "tuc gian" },
      { emoji: "💬", keywords: "tin nhan binh luan" },
      { emoji: "📌", keywords: "ghim pin" },
      { emoji: "🔔", keywords: "chuong thong bao" },
      { emoji: "🔇", keywords: "tat tieng im lang" },
      { emoji: "🎵", keywords: "not nhac" },
      { emoji: "🎶", keywords: "am nhac" },
      { emoji: "🌈", keywords: "cau vong" },
      { emoji: "☀️", keywords: "mat troi nang" },
      { emoji: "🌙", keywords: "mat trang dem" },
    ],
  },
];

const ALL_EMOJIS: EmojiEntry[] = EMOJI_CATEGORIES.flatMap((c) => c.items);

export const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "🔥", "🎉"];

function readRecentEmojis(): string[] {
  if (typeof window === "undefined") return DEFAULT_RECENTS;
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return DEFAULT_RECENTS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_RECENTS;
    return parsed.filter((x): x is string => typeof x === "string").slice(0, 24);
  } catch {
    return DEFAULT_RECENTS;
  }
}

function saveRecentEmoji(emoji: string): void {
  if (typeof window === "undefined") return;
  try {
    const current = readRecentEmojis().filter((item) => item !== emoji);
    const next = [emoji, ...current].slice(0, 24);
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch {
    // Ignore localStorage quota restrictions
  }
}

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  align?: "left" | "right";
  position?: "top" | "bottom";
  anchorRect?: DOMRect | null;
  anchorElement?: HTMLElement | null;
}

export function EmojiPicker({
  onSelect,
  onClose,
  align = "right",
  position = "top",
  anchorRect = null,
  anchorElement = null,
}: EmojiPickerProps) {
  const [activeTab, setActiveTab] = useState<string>("faces");
  const [searchQuery, setSearchQuery] = useState("");
  const [recentList, setRecentList] = useState<string[]>(readRecentEmojis);
  const [portalCoords, setPortalCoords] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const isPortal = Boolean(anchorRect);

  const updatePortalPosition = useCallback(() => {
    if (!anchorRect) return;
    const margin = 8;
    const gap = 8;
    const pickerWidth = 332;
    const measuredHeight = containerRef.current?.offsetHeight || 360;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceBelow = vh - anchorRect.bottom - margin - gap;
    const spaceAbove = anchorRect.top - margin - gap;

    const preferTop = position === "top";
    const openAbove = preferTop
      ? spaceAbove >= measuredHeight || spaceAbove > spaceBelow
      : spaceBelow < measuredHeight && spaceAbove > spaceBelow;

    let top = openAbove
      ? anchorRect.top - gap - measuredHeight
      : anchorRect.bottom + gap;
    top = Math.max(margin, Math.min(vh - margin - measuredHeight, top));

    let left =
      align === "right" ? anchorRect.right - pickerWidth : anchorRect.left;
    left = Math.max(margin, Math.min(vw - margin - pickerWidth, left));

    setPortalCoords({ top, left });
  }, [align, anchorRect, position]);

  useLayoutEffect(() => {
    if (!isPortal) return;
    updatePortalPosition();
  }, [isPortal, updatePortalPosition, activeTab, searchQuery]);

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (anchorElement?.contains(target)) return;
      onClose();
    };
    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const handleResize = () => {
      if (isPortal) onClose();
    };
    const handleScroll = (e: Event) => {
      if (!isPortal) return;
      const target = e.target as Node | null;
      if (target && containerRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [anchorElement, isPortal, onClose]);

  const filteredEmojis = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return ALL_EMOJIS.filter(
        (item) => item.keywords.includes(q) || item.emoji.includes(q),
      ).map((item) => item.emoji);
    }
    if (activeTab === "recent") {
      return recentList;
    }
    const category = EMOJI_CATEGORIES.find((c) => c.id === activeTab);
    return (category ?? EMOJI_CATEGORIES[0]).items.map((item) => item.emoji);
  }, [searchQuery, activeTab, recentList]);

  const handlePick = (emoji: string) => {
    saveRecentEmoji(emoji);
    setRecentList((prev) => [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 24));
    onSelect(emoji);
    onClose();
  };

  const isGamingActive = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  if (isGamingActive && isWindowBackgrounded) {
    return null;
  }

  const posClass = position === "top" ? "bottom-full mb-2" : "top-full mt-2";
  const alignClass = align === "right" ? "right-0" : "left-0";

  const pickerNode = (
    <div
      ref={containerRef}
      style={
        isPortal
          ? {
              position: "fixed",
              top: portalCoords ? portalCoords.top : -9999,
              left: portalCoords ? portalCoords.left : -9999,
              visibility: portalCoords ? "visible" : "hidden",
            }
          : undefined
      }
      className={`${
        isPortal ? "z-[9999]" : `absolute ${posClass} ${alignClass} z-40`
      } w-[332px] overflow-hidden rounded-xl border border-purple-500/30 bg-[#161122] shadow-[0_14px_38px_rgba(0,0,0,0.72)]`}
    >
      {/* Search Bar */}
      <div className="border-b border-[#1e1f22] p-2.5">
        <div className="flex items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#0f0b16] px-2.5 py-1.5 focus-within:border-[#5865f2]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#949ba4]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm biểu cảm..."
            className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#6d6f78] outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
              className="text-[#949ba4] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category Tabs */}
      {!searchQuery.trim() && (
        <div className="flex items-center gap-0.5 overflow-x-auto border-b border-[#1e1f22] bg-[#120d1d] px-2 py-1.5">
          {[
            { id: "recent", label: "Gần đây", icon: "🕒" },
            ...EMOJI_CATEGORIES.map((c) => ({
              id: c.id,
              label: c.label,
              icon: c.icon,
            })),
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                title={tab.label}
                onClick={() => setActiveTab(tab.id)}
                className={`flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                  active
                    ? "bg-[#5865f2] text-white"
                    : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
                }`}
              >
                <span>{tab.icon}</span>
                {active && <span>{tab.label}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Emoji Grid */}
      <div className="max-h-60 overflow-y-auto p-2.5">
        {filteredEmojis.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#949ba4]">
            Không tìm thấy biểu cảm phù hợp.
          </div>
        ) : (
          <div className="grid grid-cols-8 gap-1">
            {filteredEmojis.map((emoji, idx) => (
              <button
                key={`${emoji}-${idx}`}
                type="button"
                onClick={() => handlePick(emoji)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-lg transition hover:bg-[#2e2246]"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  if (isPortal) {
    return createPortal(pickerNode, document.body);
  }

  return pickerNode;
}
