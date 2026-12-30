export function formatVietnameseError(
  err: unknown,
  fallback = "Đã xảy ra lỗi, vui lòng thử lại sau.",
): string {
  let raw = "";
  let statusCode: number | null = null;

  if (typeof err === "string") {
    raw = err.trim();
  } else if (err && typeof err === "object") {
    if (
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
    ) {
      statusCode = (err as { status: number }).status;
    }
    if (
      "statusCode" in err &&
      typeof (err as { statusCode?: unknown }).statusCode === "number"
    ) {
      statusCode = (err as { statusCode: number }).statusCode;
    }
    if (err instanceof Error) {
      raw = err.message.trim();
    } else if (
      "message" in err &&
      typeof (err as { message?: unknown }).message === "string"
    ) {
      raw = (err as { message: string }).message.trim();
    }
  }

  const name =
    err instanceof Error ? err.name.toLowerCase() : "";
  const lower = raw.toLowerCase();

  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network error") ||
    lower.includes("load failed") ||
    lower.includes("err_connection_refused") ||
    lower.includes("fetch failed")
  ) {
    return "Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng hoặc thử lại sau.";
  }

  if (
    name === "notallowederror" ||
    lower.includes("notallowederror") ||
    lower.includes("permission denied") ||
    lower.includes("permission dismissed")
  ) {
    return "Bạn chưa cấp quyền truy cập Micro/Camera hoặc màn hình.";
  }

  if (
    name === "notfounderror" ||
    lower.includes("notfounderror") ||
    lower.includes("requested device not found") ||
    lower.includes("device not found")
  ) {
    return "Không tìm thấy thiết bị Micro hoặc Camera trên máy.";
  }

  if (name === "aborterror" || lower.includes("aborterror")) {
    return "Thao tác đã bị hủy.";
  }

  if (
    lower.includes("could not establish signal connection") ||
    lower.includes("signal connection") ||
    lower.includes("ice") ||
    lower.includes("pc connection") ||
    lower.includes("livekit") ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return "Không thể kết nối tới máy chủ thoại. Vui lòng thử lại sau.";
  }

  if (
    lower === "bad request" ||
    (statusCode === 400 && (!raw || /^http\s*400$/i.test(raw)))
  ) {
    return "Yêu cầu không hợp lệ, vui lòng kiểm tra lại thông tin.";
  }

  if (
    lower === "unauthorized" ||
    lower === "invalid or expired token" ||
    lower === "missing authorization header" ||
    (statusCode === 401 && (!raw || /^http\s*401$/i.test(raw)))
  ) {
    return "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.";
  }

  if (
    lower === "forbidden" ||
    (statusCode === 403 && (!raw || /^http\s*403$/i.test(raw)))
  ) {
    return "Bạn không có quyền thực hiện thao tác này.";
  }

  if (
    lower === "not found" ||
    (statusCode === 404 && (!raw || /^http\s*404$/i.test(raw)))
  ) {
    return "Không tìm thấy dữ liệu yêu cầu.";
  }

  if (
    lower.includes("too many requests") ||
    lower.includes("rate limit") ||
    (statusCode === 429 && (!raw || /^http\s*429$/i.test(raw)))
  ) {
    return "Bạn thao tác quá nhanh, vui lòng chờ một lát rồi thử lại.";
  }

  if (
    lower.includes("bad gateway") ||
    lower.includes("service unavailable") ||
    lower.includes("gateway timeout") ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  ) {
    return "Dịch vụ tạm thời gián đoạn, vui lòng thử lại sau.";
  }

  if (
    lower === "internal server error" ||
    (statusCode !== null && statusCode >= 500 && (!raw || /^http\s*5\d\d$/i.test(raw)))
  ) {
    return "Máy chủ đang gặp sự cố, vui lòng thử lại sau.";
  }

  if (
    lower.includes("tauri") ||
    lower.includes("invoke") ||
    lower.includes("command") && lower.includes("not found")
  ) {
    return "Không thể thực hiện tác vụ trên ứng dụng Windows.";
  }

  if (/^http\s*\d{3}$/i.test(raw)) {
    return fallback;
  }

  if (raw) {
    const hasVietnameseChars = /[\u00C0-\u024F\u1E00-\u1EFF]/.test(raw);
    if (hasVietnameseChars) {
      return raw;
    }
    return fallback;
  }

  return fallback;
}
