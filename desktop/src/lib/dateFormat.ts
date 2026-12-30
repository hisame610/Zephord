const VIETNAMESE_WEEKDAYS = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function parseValidDate(isoString: string): Date | null {
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isSameCalendarDate(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function isSameLocalDay(isoA: string, isoB: string): boolean {
  const a = parseValidDate(isoA);
  const b = parseValidDate(isoB);
  if (!a || !b) return false;
  return isSameCalendarDate(a, b);
}

export function formatDateDivider(isoString: string): string {
  const date = parseValidDate(isoString);
  if (!date) return "";
  const day = pad2(date.getDate());
  const month = date.getMonth() + 1;
  const year = date.getFullYear();
  return `${day} Tháng ${month}, ${year}`;
}

export function formatMessageTimestamp(isoString: string): string {
  const date = parseValidDate(isoString);
  if (!date) return "";

  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const now = new Date();
  if (isSameCalendarDate(date, now)) {
    return `Hôm nay ${time}`;
  }

  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (isSameCalendarDate(date, yesterday)) {
    return `Hôm qua ${time}`;
  }

  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${time}`;
}

export function formatFullDateTime(isoString: string): string {
  const date = parseValidDate(isoString);
  if (!date) return "";
  const weekday = VIETNAMESE_WEEKDAYS[date.getDay()];
  const d = `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`;
  const t = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  return `${weekday}, ${d} ${t}`;
}

export function formatSlowmodeDuration(seconds: number): string {
  if (seconds <= 0) return "Tắt";
  if (seconds < 60) return `${seconds} giây`;
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const remSecs = seconds % 60;
    return remSecs > 0 ? `${mins} phút ${remSecs} giây` : `${mins} phút`;
  }
  const hours = Math.floor(seconds / 3600);
  const remMins = Math.floor((seconds % 3600) / 60);
  return remMins > 0 ? `${hours} giờ ${remMins} phút` : `${hours} giờ`;
}
