export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class E2eError extends Error {
  constructor(message, { httpStatus, responseBody, wsPayload } = {}) {
    super(message);
    this.name = "E2eError";
    this.httpStatus = httpStatus;
    this.responseBody = responseBody;
    this.wsPayload = wsPayload;
  }
}

export function assert(condition, message, details = {}) {
  if (!condition) {
    throw new E2eError(message, details);
  }
}

export function assertStatus(res, expected, context) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    throw new E2eError(
      `${context}: kỳ vọng HTTP ${allowed.join("/")}, nhận ${res.status}`,
      {
        httpStatus: res.status,
        responseBody: res.data ?? res.rawText,
      }
    );
  }
}

function formatSnippet(val, maxLen = 360) {
  if (val === undefined) return "";
  const raw = typeof val === "string" ? val : JSON.stringify(val);
  return raw.length > maxLen ? `${raw.slice(0, maxLen)}...` : raw;
}

export class ClientSession {
  constructor({ label, apiBase, wsBase, identifier, password }) {
    this.label = label;
    this.apiBase = apiBase;
    this.wsBase = wsBase;
    this.identifier = identifier;
    this.password = password;
    this.token = null;
    this.user = null;
    this.ws = null;
    this.events = [];
    this.consumedSeqs = new Set();
    this.waiters = new Set();
    this.nextSeq = 1;
  }

  async api(method, path, body = undefined, { timeoutMs = 25000 } = {}) {
    const headers = { Accept: "application/json" };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    let payload;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(`${this.apiBase}${path}`, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      });
    } catch (err) {
      const reason = err?.name === "AbortError" ? `quá thời gian ${timeoutMs}ms` : err?.message;
      throw new E2eError(`[${this.label}] Lỗi kết nối ${method} ${path}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }

    // Tuân thủ zephord-guardrails: xử lý an toàn 204 No Content & empty body trước khi parse JSON
    const rawText = res.status === 204 ? "" : await res.text();
    let data = null;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      data,
      rawText,
    };
  }

  async login() {
    // Khớp 100% LoginRequest { identifier, password } trong backend/src/routes/auth.rs
    // Timeout 55s cho lần gọi đầu phòng trường hợp Render free-tier đang cold-start
    const res = await this.api(
      "POST",
      "/api/v1/auth/login",
      {
        identifier: this.identifier,
        password: this.password,
      },
      { timeoutMs: 55000 }
    );
    assertStatus(res, 200, `[${this.label}] Đăng nhập POST /api/v1/auth/login`);
    assert(
      typeof res.data?.token === "string" && res.data?.user?.id,
      `[${this.label}] Phản hồi login thiếu token hoặc user.id`,
      { httpStatus: res.status, responseBody: res.data }
    );
    this.token = res.data.token;
    this.user = res.data.user;
    return this.user;
  }

  async connectWs({ timeoutMs = 20000 } = {}) {
    assert(this.token, `[${this.label}] Cần đăng nhập lấy JWT trước khi mở WebSocket`);
    const wsUrl = `${this.wsBase}/ws?token=${encodeURIComponent(this.token)}`;

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {}
          reject(new E2eError(`[${this.label}] Quá thời gian mở kết nối WebSocket (${timeoutMs}ms)`));
        }
      }, timeoutMs);

      ws.addEventListener("open", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });

      ws.addEventListener("message", (ev) => {
        const text = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        const entry = {
          seq: this.nextSeq++,
          receivedAt: Date.now(),
          payload: parsed,
        };
        this.events.push(entry);
        for (const waiter of [...this.waiters]) {
          waiter(entry);
        }
      });

      ws.addEventListener("error", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new E2eError(`[${this.label}] Không thể thiết lập kết nối WebSocket tới ${this.wsBase}/ws`));
        }
      });

      ws.addEventListener("close", (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new E2eError(
              `[${this.label}] WebSocket bị đóng sớm khi handshake (code=${ev.code}, reason=${ev.reason || "none"})`
            )
          );
        }
      });
    });

    const readyEv = await this.waitForEvent(
      "ready",
      (ev) => ev.user_id === this.user.id,
      timeoutMs
    );
    return readyEv;
  }

  mark() {
    return this.events.length;
  }

  sendWs(payload) {
    assert(
      this.ws && this.ws.readyState === WebSocket.OPEN,
      `[${this.label}] WebSocket chưa ở trạng thái OPEN khi gửi ${payload?.type}`
    );
    this.ws.send(JSON.stringify(payload));
  }

  waitForEvent(type, predicate = () => true, timeoutMs = 8000, fromIndex = 0) {
    for (let i = Math.max(0, fromIndex); i < this.events.length; i++) {
      const entry = this.events[i];
      if (this.consumedSeqs.has(entry.seq)) continue;
      if (entry.payload?.type === type && predicate(entry.payload)) {
        this.consumedSeqs.add(entry.seq);
        return Promise.resolve(entry.payload);
      }
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(onEntry);
        const sameTypeRecent = this.events
          .slice(Math.max(0, fromIndex))
          .filter((e) => e.payload?.type === type)
          .slice(-3)
          .map((e) => e.payload);
        const recentAny = this.events
          .slice(-5)
          .map((e) => e.payload?.type || "unknown");

        reject(
          new E2eError(
            `[${this.label}] Quá thời gian (${timeoutMs}ms) chờ WS event "${type}" (các event gần nhất: [${recentAny.join(", ")}])`,
            {
              wsPayload: sameTypeRecent.length > 0 ? sameTypeRecent : undefined,
            }
          )
        );
      }, timeoutMs);

      const onEntry = (entry) => {
        if (this.consumedSeqs.has(entry.seq)) return;
        if (entry.payload?.type === type && predicate(entry.payload)) {
          this.consumedSeqs.add(entry.seq);
          clearTimeout(timer);
          this.waiters.delete(onEntry);
          resolve(entry.payload);
        }
      };

      this.waiters.add(onEntry);
    });
  }

  assertNoEvent(type, predicate = () => true, durationMs = 650, fromIndex = 0) {
    const matches = (payload) =>
      (type === "*" || payload?.type === type) && predicate(payload);

    for (let i = Math.max(0, fromIndex); i < this.events.length; i++) {
      const entry = this.events[i];
      if (matches(entry.payload)) {
        return Promise.reject(
          new E2eError(
            `[${this.label}] Phát hiện sự kiện WS không được phép xuất hiện ("${entry.payload?.type}")`,
            { wsPayload: entry.payload }
          )
        );
      }
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(onEntry);
        resolve();
      }, durationMs);

      const onEntry = (entry) => {
        if (matches(entry.payload)) {
          clearTimeout(timer);
          this.waiters.delete(onEntry);
          reject(
            new E2eError(
              `[${this.label}] Phát hiện sự kiện WS không được phép xuất hiện ("${entry.payload?.type}")`,
              { wsPayload: entry.payload }
            )
          );
        }
      };

      this.waiters.add(onEntry);
    });
  }

  async close() {
    this.waiters.clear();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    if (ws.readyState === WebSocket.CLOSED) return;

    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500);
      ws.addEventListener(
        "close",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      try {
        ws.close(1000, "e2e_done");
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

export class TestReporter {
  constructor() {
    this.results = [];
    this.startedAt = Date.now();
  }

  async step(suite, name, fn) {
    const t0 = Date.now();
    try {
      const value = await fn();
      const ms = Date.now() - t0;
      this.results.push({ suite, name, status: "PASS", ms });
      console.log(`  [PASS] ${suite} :: ${name} (${ms}ms)`);
      return { ok: true, value };
    } catch (err) {
      const ms = Date.now() - t0;
      const record = {
        suite,
        name,
        status: "FAIL",
        ms,
        message: err?.message || String(err),
        httpStatus: err?.httpStatus,
        responseBody: err?.responseBody,
        wsPayload: err?.wsPayload,
      };
      this.results.push(record);
      console.error(`  [FAIL] ${suite} :: ${name} (${ms}ms) -> ${record.message}`);
      if (record.httpStatus !== undefined) {
        console.error(`         HTTP Status : ${record.httpStatus}`);
      }
      if (record.responseBody !== undefined) {
        console.error(`         HTTP Body   : ${formatSnippet(record.responseBody)}`);
      }
      if (record.wsPayload !== undefined) {
        console.error(`         WS Payload  : ${formatSnippet(record.wsPayload)}`);
      }
      return { ok: false, error: err };
    }
  }

  warnSkip(suite, name, reason) {
    this.results.push({ suite, name, status: "SKIP", ms: 0, message: reason });
    console.warn(`  [WARN] ${suite} :: ${name} -> ${reason}`);
  }

  get hasFailures() {
    return this.results.some((r) => r.status === "FAIL");
  }

  printSummary() {
    const totalMs = Date.now() - this.startedAt;
    const passCount = this.results.filter((r) => r.status === "PASS").length;
    const skipCount = this.results.filter((r) => r.status === "SKIP").length;
    const failCount = this.results.filter((r) => r.status === "FAIL").length;

    const line = "─".repeat(92);
    console.log(`\n${line}`);
    console.log("BẢNG BÁO CÁO KIỂM THỬ E2E ZEPHORD v0.4.0");
    console.log(line);
    console.log(
      `${"TRẠNG THÁI".padEnd(10)} | ${"THỜI GIAN".padStart(9)} | ${"SUITE".padEnd(10)} | KỊCH BẢN KIỂM THỬ`
    );
    console.log(line);

    for (const r of this.results) {
      const badge =
        r.status === "PASS" ? "PASS" : r.status === "SKIP" ? "WARN/SKIP" : "FAIL";
      const dur = `${r.ms}ms`;
      console.log(
        `${badge.padEnd(10)} | ${dur.padStart(9)} | ${r.suite.padEnd(10)} | ${r.name}`
      );
      if (r.status === "SKIP" && r.message) {
        console.log(`             └─ Cảnh báo: ${r.message}`);
      }
      if (r.status === "FAIL") {
        console.log(`             └─ Lỗi: ${r.message}`);
        if (r.httpStatus !== undefined) {
          console.log(`             └─ HTTP Status: ${r.httpStatus}`);
        }
        if (r.responseBody !== undefined) {
          console.log(`             └─ Body lỗi: ${formatSnippet(r.responseBody)}`);
        }
        if (r.wsPayload !== undefined) {
          console.log(`             └─ WS lệch hợp đồng: ${formatSnippet(r.wsPayload)}`);
        }
      }
    }

    console.log(line);
    console.log(
      `TỔNG KẾT: ${passCount} PASS | ${skipCount} WARN/SKIP | ${failCount} FAIL | Tổng thời gian: ${(
        totalMs / 1000
      ).toFixed(2)}s`
    );
    console.log(`${line}\n`);
  }
}
