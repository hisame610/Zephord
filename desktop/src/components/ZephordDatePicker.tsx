import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

interface ZephordDatePickerProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  rangeStart?: string;
  rangeEnd?: string;
  disabled?: boolean;
}

interface PopupCoords {
  top: number;
  left: number;
}

const WEEKDAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;
const MONTHS_SHORT = [
  "Th1",
  "Th2",
  "Th3",
  "Th4",
  "Th5",
  "Th6",
  "Th7",
  "Th8",
  "Th9",
  "Th10",
  "Th11",
  "Th12",
] as const;

const POPUP_WIDTH = 264;
const POPUP_HEIGHT_EST = 312;

function toYyyyMmDd(year: number, monthIndex: number, day: number): string {
  const m = String(monthIndex + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function parseYyyyMmDd(
  raw: string,
): { year: number; monthIndex: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(year, monthIndex, day);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== monthIndex ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return { year, monthIndex, day };
}

function formatDisplayDdMmYyyy(raw: string): string {
  const parsed = parseYyyyMmDd(raw);
  if (!parsed) return "";
  const d = String(parsed.day).padStart(2, "0");
  const m = String(parsed.monthIndex + 1).padStart(2, "0");
  return `${d}/${m}/${parsed.year}`;
}

export function ZephordDatePicker({
  value,
  onChange,
  ariaLabel = "Chọn ngày",
  placeholder = "dd/mm/yyyy",
  rangeStart,
  rangeEnd,
  disabled = false,
}: ZephordDatePickerProps) {
  const [open, setOpen] = useState(false);
  const [showMonthYear, setShowMonthYear] = useState(false);
  const [coords, setCoords] = useState<PopupCoords | null>(null);

  const now = useMemo(() => new Date(), []);
  const todayKey = toYyyyMmDd(now.getFullYear(), now.getMonth(), now.getDate());

  const parsedValue = useMemo(() => parseYyyyMmDd(value), [value]);
  const [viewYear, setViewYear] = useState(
    () => parsedValue?.year ?? now.getFullYear(),
  );
  const [viewMonth, setViewMonth] = useState(
    () => parsedValue?.monthIndex ?? now.getMonth(),
  );

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const popupHeight = popupRef.current?.offsetHeight || POPUP_HEIGHT_EST;
    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openAbove = spaceBelow < popupHeight && spaceAbove > spaceBelow;

    const top = openAbove
      ? Math.max(margin, rect.top - gap - popupHeight)
      : Math.min(vh - margin - popupHeight, rect.bottom + gap);

    const left = Math.max(
      margin,
      Math.min(rect.left, vw - POPUP_WIDTH - margin),
    );

    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, showMonthYear, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popupRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  const handleToggleOpen = () => {
    if (disabled) return;
    if (!open) {
      const base = parseYyyyMmDd(value);
      if (base) {
        setViewYear(base.year);
        setViewMonth(base.monthIndex);
      } else {
        const d = new Date();
        setViewYear(d.getFullYear());
        setViewMonth(d.getMonth());
      }
      setShowMonthYear(false);
    }
    setOpen((prev) => !prev);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const next = prev + delta;
      if (next < 0) {
        setViewYear((y) => y - 1);
        return 11;
      }
      if (next > 11) {
        setViewYear((y) => y + 1);
        return 0;
      }
      return next;
    });
  };

  const calendarDays = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    // Monday-first: Mon=0 .. Sun=6
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();

    const cells: Array<{
      key: string;
      day: number;
      inCurrentMonth: boolean;
    }> = [];

    for (let i = startOffset - 1; i >= 0; i--) {
      const d = prevMonthDays - i;
      const m = viewMonth === 0 ? 11 : viewMonth - 1;
      const y = viewMonth === 0 ? viewYear - 1 : viewYear;
      cells.push({
        key: toYyyyMmDd(y, m, d),
        day: d,
        inCurrentMonth: false,
      });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        key: toYyyyMmDd(viewYear, viewMonth, d),
        day: d,
        inCurrentMonth: true,
      });
    }

    const remaining = 42 - cells.length;
    for (let d = 1; d <= remaining; d++) {
      const m = viewMonth === 11 ? 0 : viewMonth + 1;
      const y = viewMonth === 11 ? viewYear + 1 : viewYear;
      cells.push({
        key: toYyyyMmDd(y, m, d),
        day: d,
        inCurrentMonth: false,
      });
    }

    return cells;
  }, [viewYear, viewMonth]);

  const normalizedRange = useMemo(() => {
    const a = rangeStart?.trim() || "";
    const b = rangeEnd?.trim() || "";
    if (!a || !b) return null;
    return a <= b ? { start: a, end: b } : { start: b, end: a };
  }, [rangeStart, rangeEnd]);

  const displayLabel = formatDisplayDdMmYyyy(value);

  const selectDate = (dateKey: string) => {
    onChange(dateKey);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="relative flex w-full min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={handleToggleOpen}
        className={`flex w-full min-w-0 items-center gap-1.5 rounded-md border bg-[#120d1d] py-1 pl-2 text-left text-[11px] outline-none transition disabled:cursor-not-allowed disabled:opacity-50 ${
          displayLabel ? "pr-6" : "pr-2"
        } ${
          open
            ? "border-[#e879f9] text-white shadow-[0_0_0_1px_rgba(232,121,249,0.28)]"
            : "border-purple-500/25 text-[#ede9fe] hover:border-purple-400/50"
        }`}
      >
        <Calendar className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
        <span
          className={`min-w-0 flex-1 truncate ${
            displayLabel ? "font-medium text-[#ede9fe]" : "text-[#8e82b5]"
          }`}
        >
          {displayLabel || placeholder}
        </span>
      </button>

      {displayLabel && !disabled && (
        <button
          type="button"
          title="Xóa ngày"
          aria-label="Xóa ngày"
          onClick={(e) => {
            e.stopPropagation();
            onChange("");
          }}
          className="absolute right-1 flex h-4 w-4 items-center justify-center rounded text-[#9a8ec2] transition hover:bg-[#2e2246] hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      )}

      {open &&
        coords &&
        createPortal(
          <div
            ref={popupRef}
            role="dialog"
            aria-label={ariaLabel}
            style={{
              top: coords.top,
              left: coords.left,
              width: POPUP_WIDTH,
            }}
            className="fixed z-[10050] select-none rounded-xl border border-purple-500/35 bg-[#130d1f] p-3 text-[#ede9fe] shadow-[0_16px_40px_rgba(6,3,15,0.85)]"
          >
            {/* Header */}
            <div className="mb-2.5 flex items-center justify-between gap-1">
              <button
                type="button"
                aria-label={showMonthYear ? "Năm trước" : "Tháng trước"}
                onClick={() =>
                  showMonthYear
                    ? setViewYear((y) => y - 1)
                    : shiftMonth(-1)
                }
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-purple-500/20 bg-[#1b122b] text-[#c4b5fd] transition hover:border-[#e879f9]/50 hover:bg-[#25183c] hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowMonthYear((prev) => !prev)}
                className="rounded-lg px-2.5 py-1 text-xs font-bold text-[#f5f3ff] transition hover:bg-[#1f1533] hover:text-[#f0abfc]"
              >
                {showMonthYear
                  ? `Năm ${viewYear}`
                  : `Tháng ${viewMonth + 1}, ${viewYear}`}
              </button>

              <button
                type="button"
                aria-label={showMonthYear ? "Năm sau" : "Tháng sau"}
                onClick={() =>
                  showMonthYear ? setViewYear((y) => y + 1) : shiftMonth(1)
                }
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-purple-500/20 bg-[#1b122b] text-[#c4b5fd] transition hover:border-[#e879f9]/50 hover:bg-[#25183c] hover:text-white"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {showMonthYear ? (
              <div className="grid grid-cols-3 gap-1.5 py-1">
                {MONTHS_SHORT.map((label, idx) => {
                  const isCurrentView = idx === viewMonth;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => {
                        setViewMonth(idx);
                        setShowMonthYear(false);
                      }}
                      className={`rounded-lg py-2 text-xs font-semibold transition ${
                        isCurrentView
                          ? "bg-gradient-to-r from-[#8b3dff] to-[#d946ef] text-white shadow-[0_2px_10px_rgba(217,70,239,0.35)]"
                          : "border border-purple-500/15 bg-[#1b122b] text-[#d8b4fe] hover:border-[#e879f9]/45 hover:bg-[#25183c] hover:text-white"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <>
                {/* Weekday headers (Mon -> Sun) */}
                <div className="mb-1 grid grid-cols-7 gap-0.5 text-center">
                  {WEEKDAYS.map((wd) => (
                    <div
                      key={wd}
                      className={`py-1 text-[10px] font-bold uppercase ${
                        wd === "CN" ? "text-[#f0abfc]" : "text-[#9a8ec2]"
                      }`}
                    >
                      {wd}
                    </div>
                  ))}
                </div>

                {/* Day cells */}
                <div className="grid grid-cols-7 gap-0.5">
                  {calendarDays.map((cell) => {
                    const isSelected = cell.key === value;
                    const isToday = cell.key === todayKey;
                    const isRangeEdge =
                      normalizedRange !== null &&
                      (cell.key === normalizedRange.start ||
                        cell.key === normalizedRange.end);
                    const isInRange =
                      normalizedRange !== null &&
                      cell.key > normalizedRange.start &&
                      cell.key < normalizedRange.end;

                    return (
                      <button
                        key={cell.key}
                        type="button"
                        onClick={() => selectDate(cell.key)}
                        className={`relative flex h-7 w-full items-center justify-center rounded-md text-[11px] transition ${
                          isSelected || isRangeEdge
                            ? "bg-gradient-to-r from-[#8b3dff] to-[#d946ef] font-bold text-white shadow-[0_2px_10px_rgba(217,70,239,0.35)]"
                            : isInRange
                              ? "bg-[#b545f0]/20 font-medium text-[#f5d0fe] hover:bg-[#b545f0]/35"
                              : cell.inCurrentMonth
                                ? "text-[#ede9fe] hover:bg-[#25183c] hover:text-white"
                                : "text-[#6b5f8e] hover:bg-[#1e1431] hover:text-[#a79bc8]"
                        } ${
                          isToday && !isSelected && !isRangeEdge
                            ? "border border-[#e879f9]/65 font-semibold text-[#f5d0fe]"
                            : ""
                        }`}
                      >
                        <span>{cell.day}</span>
                        {isToday && (
                          <span
                            className={`absolute bottom-0.5 h-1 w-1 rounded-full ${
                              isSelected || isRangeEdge
                                ? "bg-white"
                                : "bg-[#e879f9]"
                            }`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* Footer */}
            <div className="mt-2.5 flex items-center justify-between border-t border-purple-500/20 pt-2">
              <button
                type="button"
                onClick={() => {
                  onChange("");
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="rounded-md px-2 py-1 text-[11px] font-medium text-[#a79bc8] transition hover:bg-[#25183c] hover:text-white"
              >
                Xóa
              </button>
              <button
                type="button"
                onClick={() => selectDate(todayKey)}
                className="rounded-md border border-[#e879f9]/35 bg-[#221538] px-2.5 py-1 text-[11px] font-semibold text-[#f5d0fe] transition hover:border-[#e879f9]/70 hover:bg-[#2e1c4d] hover:text-white"
              >
                Hôm nay
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
