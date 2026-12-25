import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E2E_ROOT = path.resolve(__dirname, "..");
export const ENV_LOCAL_PATH = path.join(E2E_ROOT, ".env.test.local");

const PLACEHOLDERS = new Set([
  "user_a_test@example.com",
  "user_b_test@example.com",
  "your_user_a_password_here",
  "your_user_b_password_here",
]);

function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function exitWithConfigGuide(title, details = []) {
  console.error(`\n[CẤU HÌNH E2E] ${title}`);
  for (const item of details) {
    console.error(`  - ${item}`);
  }
  console.error("\nHướng dẫn thiết lập nhanh:");
  console.error(
    "  1. Sao chép file mẫu: Copy-Item scripts/e2e/.env.test.example scripts/e2e/.env.test.local"
  );
  console.error(
    "  2. Điền thông tin 2 tài khoản test thật (User A & User B) vào scripts/e2e/.env.test.local"
  );
  console.error("  3. Chạy lại lệnh: node scripts/e2e/run.mjs\n");
  process.exit(1);
}

export function loadE2eConfig() {
  if (typeof globalThis.fetch !== "function" || typeof globalThis.WebSocket !== "function") {
    exitWithConfigGuide(
      `Phiên bản Node hiện tại (${process.version}) chưa hỗ trợ sẵn fetch/WebSocket gốc.`,
      ["Vui lòng chạy bằng Node.js >= 22 (môi trường dự án đang dùng Node >= 22, 0 dependency)."]
    );
  }

  let fileVars = {};
  const hasEnvFile = fs.existsSync(ENV_LOCAL_PATH);
  if (hasEnvFile) {
    fileVars = parseDotEnv(fs.readFileSync(ENV_LOCAL_PATH, "utf8"));
  }

  const get = (key) => (process.env[key] ?? fileVars[key] ?? "").trim();

  if (!hasEnvFile && !get("USER_A_EMAIL") && !get("USER_A_IDENTIFIER")) {
    exitWithConfigGuide(
      "Không tìm thấy file cấu hình scripts/e2e/.env.test.local.",
      ["File này bị chặn trong .gitignore để bảo vệ thông tin đăng nhập test của bạn."]
    );
  }

  const rawApiBase = get("ZEPHORD_API_BASE") || "https://zephord.onrender.com";
  const apiBase = rawApiBase.replace(/\/+$/, "");
  let wsBase;
  try {
    const parsed = new URL(apiBase);
    parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    wsBase = parsed.origin;
  } catch {
    exitWithConfigGuide("Giá trị ZEPHORD_API_BASE không phải URL hợp lệ.", [
      `Giá trị hiện tại: "${rawApiBase}"`,
    ]);
  }

  const userAIdentifier = get("USER_A_IDENTIFIER") || get("USER_A_EMAIL");
  const userAPassword = get("USER_A_PASSWORD");
  const userBIdentifier = get("USER_B_IDENTIFIER") || get("USER_B_EMAIL");
  const userBPassword = get("USER_B_PASSWORD");

  const missing = [];
  if (!userAIdentifier || PLACEHOLDERS.has(userAIdentifier)) {
    missing.push("Thiếu hoặc chưa thay giá trị mẫu cho USER_A_EMAIL / USER_A_IDENTIFIER");
  }
  if (!userAPassword || PLACEHOLDERS.has(userAPassword)) {
    missing.push("Thiếu hoặc chưa thay giá trị mẫu cho USER_A_PASSWORD");
  }
  if (!userBIdentifier || PLACEHOLDERS.has(userBIdentifier)) {
    missing.push("Thiếu hoặc chưa thay giá trị mẫu cho USER_B_EMAIL / USER_B_IDENTIFIER");
  }
  if (!userBPassword || PLACEHOLDERS.has(userBPassword)) {
    missing.push("Thiếu hoặc chưa thay giá trị mẫu cho USER_B_PASSWORD");
  }
  if (
    userAIdentifier &&
    userBIdentifier &&
    userAIdentifier.toLowerCase() === userBIdentifier.toLowerCase()
  ) {
    missing.push("USER_A và USER_B phải là 2 tài khoản khác nhau để kiểm thử song song.");
  }

  if (missing.length > 0) {
    exitWithConfigGuide("Thông tin đăng nhập trong .env.test.local chưa đầy đủ:", missing);
  }

  return {
    apiBase,
    wsBase,
    userA: { identifier: userAIdentifier, password: userAPassword },
    userB: { identifier: userBIdentifier, password: userBPassword },
  };
}
