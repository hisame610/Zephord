import crypto from "node:crypto";
import { assert, assertStatus, E2eError, sleep } from "../lib/client.mjs";

const VN_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

async function sendServerChannelMessage(session, serverId, channelId, content) {
  const clientTempId = `e2e-${crypto.randomUUID()}`;
  const mark = session.mark();
  session.sendWs({
    type: "send_message",
    channel_id: channelId,
    content,
    client_temp_id: clientTempId,
  });
  const ev = await session.waitForEvent(
    "message_created",
    (p) => p.server_id === serverId && p.client_temp_id === clientTempId,
    10000,
    mark
  );
  assert(ev.message?.id, "WS message_created thiếu message.id", { wsPayload: ev });
  return ev.message;
}

function buildVnDayUtcBounds(minIsoTs, maxIsoTs = minIsoTs) {
  const minVn = new Date(Date.parse(minIsoTs) + VN_UTC_OFFSET_MS);
  const maxVn = new Date(Date.parse(maxIsoTs) + VN_UTC_OFFSET_MS);
  const dateFrom = new Date(
    Date.UTC(minVn.getUTCFullYear(), minVn.getUTCMonth(), minVn.getUTCDate(), 0, 0, 0, 0) -
      VN_UTC_OFFSET_MS
  ).toISOString();
  const dateTo = new Date(
    Date.UTC(
      maxVn.getUTCFullYear(),
      maxVn.getUTCMonth(),
      maxVn.getUTCDate(),
      23,
      59,
      59,
      999
    ) - VN_UTC_OFFSET_MS
  ).toISOString();
  return { dateFrom, dateTo };
}

/**
 * Kiểm thử tìm kiếm tin nhắn theo khoảng ngày (date_from / date_to chuẩn RFC3339 UTC, q rỗng)
 * và chống rò rỉ tin nhắn kênh riêng tư (Server + DM).
 */
export async function runMessageDateSearchChecks({
  userA,
  userB,
  reporter,
  cleanupCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 6";
  const serverId = cleanupCtx?.tempServer?.id;
  if (!serverId) {
    reporter.warnSkip(
      SUITE,
      "Tìm kiếm tin nhắn theo ngày (date_from/date_to, không cần q) & Chống rò rỉ kênh riêng tư",
      "Bỏ qua do Suite 1 chưa tạo được server test tạm."
    );
    return;
  }

  await reporter.step(
    SUITE,
    "Tìm kiếm tin nhắn theo ngày (date_from/date_to không cần q): trả đúng tin hôm nay, năm 2020 trả 0, sai RFC3339 hoặc date_from > date_to trả 400 & User B không lộ kênh riêng tư",
    async () => {
      const serversRes = await userA.api("GET", "/api/v1/servers");
      assertStatus(serversRes, 200, "User A GET /api/v1/servers");
      const tempServer = serversRes.data?.find((s) => s.id === serverId);
      assert(tempServer, "User A không tìm thấy server test tạm", {
        responseBody: serversRes.data,
      });

      const publicCh = tempServer.channels?.find(
        (c) => c.kind === "text" && !c.is_private
      );
      let privateCh = tempServer.channels?.find(
        (c) => c.kind === "text" && c.is_private === true
      );
      assert(publicCh?.id, "Thiếu kênh văn bản công khai trên server test tạm", {
        responseBody: tempServer.channels,
      });

      if (!privateCh?.id) {
        const privRes = await userA.api(
          "POST",
          `/api/v1/servers/${serverId}/channels`,
          {
            name: "rieng-tu-date-search",
            kind: "text",
            is_private: true,
          }
        );
        assertStatus(privRes, 201, "POST /channels (private fallback)");
        privateCh = privRes.data;
      }

      const nonce = Date.now();
      const pubMsg = await sendServerChannelMessage(
        userA,
        serverId,
        publicCh.id,
        `[E2E-v041-DATE-PUB-${nonce}] Tin công khai kiểm thử lọc theo ngày`
      );
      const privMsg = await sendServerChannelMessage(
        userA,
        serverId,
        privateCh.id,
        `[E2E-v041-DATE-PRIV-${nonce}] Tin mật trong kênh riêng tư`
      );

      const { dateFrom: todayFrom, dateTo: todayTo } = buildVnDayUtcBounds(
        pubMsg.created_at,
        privMsg.created_at
      );
      const qsToday = `date_from=${encodeURIComponent(
        todayFrom
      )}&date_to=${encodeURIComponent(todayTo)}&limit=50`;

      // 1) Tìm kiếm trên Server chỉ với date_from + date_to (không truyền q)
      const ownerTodayRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?${qsToday}`
      );
      assertStatus(
        ownerTodayRes,
        200,
        "User A GET /servers/{id}/messages/search?date_from=&date_to= (không q)"
      );
      const ownerItems = ownerTodayRes.data?.items;
      assert(
        Array.isArray(ownerItems) &&
          ownerTodayRes.data?.total >= 2 &&
          ownerItems.some((it) => it.id === pubMsg.id) &&
          ownerItems.some((it) => it.id === privMsg.id),
        "User A lọc theo ngày hôm nay (không truyền q) phải thấy đủ tin vừa gửi",
        { responseBody: ownerTodayRes.data }
      );

      // 2) Khoảng ngày trong quá khứ (năm 2020) trả về 0 kết quả
      const pastQs =
        "date_from=2020-01-01T00:00:00.000Z&date_to=2020-01-01T23:59:59.999Z";
      const pastRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?${pastQs}`
      );
      assertStatus(pastRes, 200, "GET /servers/{id}/messages/search (năm 2020)");
      assert(
        pastRes.data?.total === 0 &&
          Array.isArray(pastRes.data?.items) &&
          pastRes.data.items.length === 0,
        "Tìm kiếm khoảng ngày năm 2020 phải trả 0 kết quả",
        { responseBody: pastRes.data }
      );

      // 3) Sai định dạng RFC3339, date_from > date_to, hoặc rỗng toàn bộ bộ lọc -> HTTP 400
      const badFmtRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?date_from=2026-10-05`
      );
      assertStatus(badFmtRes, 400, "date_from thiếu chuẩn RFC3339 phải trả 400");

      const badToFmtRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?date_to=not-a-timestamp`
      );
      assertStatus(badToFmtRes, 400, "date_to sai định dạng RFC3339 phải trả 400");

      const invertedRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?date_from=2026-10-05T17:00:00.000Z&date_to=2026-10-04T17:00:00.000Z`
      );
      assertStatus(invertedRes, 400, "date_from > date_to phải trả 400");

      const emptyAllRes = await userA.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search`
      );
      assertStatus(emptyAllRes, 400, "Không truyền bất kỳ bộ lọc nào phải trả 400");

      // 4) User B không có quyền VIEW_CHANNEL trên kênh riêng tư -> tìm theo ngày tuyệt đối không lộ tin riêng tư
      const memberTodayRes = await userB.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?${qsToday}`
      );
      assertStatus(
        memberTodayRes,
        200,
        "User B GET /servers/{id}/messages/search?date_from=&date_to="
      );
      const memberItems = memberTodayRes.data?.items;
      assert(
        Array.isArray(memberItems) &&
          memberItems.some((it) => it.id === pubMsg.id),
        "User B lọc theo ngày phải thấy tin ở kênh công khai",
        { responseBody: memberTodayRes.data }
      );
      const leakedPrivate =
        memberItems.some(
          (it) => it.id === privMsg.id || it.channel_id === privateCh.id
        ) || JSON.stringify(memberTodayRes.data).includes(privMsg.id);
      assert(
        !leakedPrivate,
        "RÒ RỈ BẢO MẬT: User B tìm kiếm theo ngày thấy tin nhắn của kênh riêng tư!",
        { responseBody: memberTodayRes.data }
      );

      const directPrivSearchRes = await userB.api(
        "GET",
        `/api/v1/servers/${serverId}/messages/search?channel_id=${privateCh.id}&${qsToday}`
      );
      assertStatus(
        directPrivSearchRes,
        200,
        "User B truyền thẳng channel_id kênh riêng tư khi lọc theo ngày"
      );
      assert(
        directPrivSearchRes.data?.total === 0 &&
          Array.isArray(directPrivSearchRes.data?.items) &&
          directPrivSearchRes.data.items.length === 0,
        "User B truyền channel_id kênh riêng tư phải nhận 0 kết quả",
        { responseBody: directPrivSearchRes.data }
      );

      // 5) Nếu có kênh DM chung: kiểm chứng cả tìm kiếm DM theo ngày (q rỗng, ẩn thẻ call, dọn sạch tin test)
      if (dmChannelId) {
        const dmSendRes = await userA.api(
          "POST",
          `/api/v1/dms/${dmChannelId}/messages`,
          { content: `[E2E-v041-DM-DATE-${nonce}] Kiểm thử lọc ngày trên DM` }
        );
        assertStatus(dmSendRes, 201, "POST tin DM kiểm thử lọc theo ngày");
        const dmMsgId = dmSendRes.data?.id;
        assert(dmMsgId, "Phản hồi gửi tin DM thiếu id", {
          responseBody: dmSendRes.data,
        });
        cleanupCtx.userADmMessageIds.add(dmMsgId);

        const { dateFrom: dmFrom, dateTo: dmTo } = buildVnDayUtcBounds(
          dmSendRes.data.created_at
        );
        const dmTodayQs = `date_from=${encodeURIComponent(
          dmFrom
        )}&date_to=${encodeURIComponent(dmTo)}&limit=50`;

        const dmTodayRes = await userA.api(
          "GET",
          `/api/v1/dms/${dmChannelId}/messages/search?${dmTodayQs}`
        );
        assertStatus(
          dmTodayRes,
          200,
          "GET /dms/{id}/messages/search?date_from=&date_to= (không q)"
        );
        const dmItems = dmTodayRes.data?.items;
        assert(
          Array.isArray(dmItems) && dmItems.some((it) => it.id === dmMsgId),
          "Tìm kiếm DM theo ngày hôm nay (không truyền q) phải trả về tin vừa gửi",
          { responseBody: dmTodayRes.data }
        );
        assert(
          !dmItems.some((it) => it.message_type === "call"),
          "Tìm kiếm DM theo ngày không được làm lộ thẻ cuộc gọi trống",
          { responseBody: dmItems }
        );

        const dmPastRes = await userA.api(
          "GET",
          `/api/v1/dms/${dmChannelId}/messages/search?${pastQs}`
        );
        assertStatus(dmPastRes, 200, "GET /dms/{id}/messages/search (năm 2020)");
        assert(
          dmPastRes.data?.total === 0 &&
            Array.isArray(dmPastRes.data?.items) &&
            dmPastRes.data.items.length === 0,
          "Tìm kiếm DM năm 2020 phải trả 0 kết quả",
          { responseBody: dmPastRes.data }
        );

        const dmBadRes = await userA.api(
          "GET",
          `/api/v1/dms/${dmChannelId}/messages/search?date_from=2026-10-05T17:00:00Z&date_to=2026-10-04T17:00:00Z`
        );
        assertStatus(dmBadRes, 400, "DM search date_from > date_to phải trả 400");

        const dmDelRes = await userA.api(
          "DELETE",
          `/api/v1/dms/${dmChannelId}/messages/${dmMsgId}`
        );
        assertStatus(dmDelRes, 204, "Xóa tin nhắn DM test lọc theo ngày");
        cleanupCtx.userADmMessageIds.delete(dmMsgId);
      }
    }
  );
}

/**
 * Suite 6 — DM Call Active Lifecycle, Quyền chấp nhận/từ chối & Tìm kiếm tin nhắn theo ngày
 */
export async function runSuite6DmCallActiveLifecycle({
  userA,
  userB,
  reporter,
  cleanupCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 6";

  await runMessageDateSearchChecks({
    userA,
    userB,
    reporter,
    cleanupCtx,
    dmChannelId,
  });

  if (!dmChannelId) return;

  const stateRes = await userA.api("GET", `/api/v1/dms/${dmChannelId}/call/state`);
  assertStatus(stateRes, 200, "GET /api/v1/dms/{id}/call/state");
  if (stateRes.data?.active_call) {
    reporter.warnSkip(
      SUITE,
      "DM Call Active Lifecycle & Quyền chấp nhận/từ chối",
      "Đang có cuộc gọi DM thực tế giữa User A và User B — bỏ qua để không ngắt cuộc gọi."
    );
    return;
  }

  await reporter.step(
    SUITE,
    "DM Call Active Lifecycle: caller bị chặn accept/decline (403), callee accept -> end (1200ms+) tạo đúng 1 thẻ ended và không kẹt 409",
    async () => {
      cleanupCtx.hasPendingDmCall = true;
      const startRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/start`);
      assertStatus(startRes, 200, "User A POST /call/start");
      const callId = startRes.data?.call_id;
      assert(callId, "Thiếu call_id khi start DM call", { responseBody: startRes.data });

      const selfAccept = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/accept`);
      assertStatus(selfAccept, 403, "Caller tự gọi /call/accept khi ringing phải trả 403");

      const selfDecline = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/decline`);
      assertStatus(selfDecline, 403, "Caller tự gọi /call/decline khi ringing phải trả 403");

      const acceptMarkA = userA.mark();
      const acceptRes = await userB.api("POST", `/api/v1/dms/${dmChannelId}/call/accept`);
      assertStatus(acceptRes, 200, "User B POST /call/accept");
      assert(acceptRes.data?.status === "active", "Trạng thái sau accept phải là active", {
        responseBody: acceptRes.data,
      });

      await userA.waitForEvent(
        "dm_call_accepted",
        (ev) => ev.dm_channel_id === dmChannelId && ev.call_id === callId,
        8000,
        acceptMarkA
      );

      await sleep(1200);

      const endMarkA = userA.mark();
      const endMarkB = userB.mark();
      const msgMarkA = userA.mark();
      const msgMarkB = userB.mark();

      const endRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/end`);
      assertStatus(endRes, 204, "User A POST /call/end khi đang active");
      cleanupCtx.hasPendingDmCall = false;

      await Promise.all([
        userA.waitForEvent(
          "dm_call_ended",
          (ev) => ev.dm_channel_id === dmChannelId && ev.call_id === callId,
          8000,
          endMarkA
        ),
        userB.waitForEvent(
          "dm_call_ended",
          (ev) => ev.dm_channel_id === dmChannelId && ev.call_id === callId,
          8000,
          endMarkB
        ),
      ]);

      const [cardA, cardB] = await Promise.all([
        userA.waitForEvent(
          "dm_message_created",
          (ev) =>
            ev.dm_channel_id === dmChannelId &&
            ev.message?.message_type === "call" &&
            ev.message?.call_metadata?.status === "ended",
          8000,
          msgMarkA
        ),
        userB.waitForEvent(
          "dm_message_created",
          (ev) =>
            ev.dm_channel_id === dmChannelId &&
            ev.message?.message_type === "call" &&
            ev.message?.call_metadata?.status === "ended",
          8000,
          msgMarkB
        ),
      ]);

      const cardId = cardA.message?.id;
      assert(cardId && cardId === cardB.message?.id, "Cả 2 bên phải nhận cùng 1 thẻ lịch sử call", {
        wsPayload: { cardA, cardB },
      });
      cleanupCtx.userADmMessageIds.add(cardId);

      const duration = cardA.message?.call_metadata?.duration_secs;
      assert(
        typeof duration === "number" && duration >= 1,
        `duration_secs kỳ vọng >= 1, nhận ${duration}`,
        { wsPayload: cardA }
      );

      // Xác nhận không có thẻ call trùng lặp nào khác được tạo trong khoảng thời gian này
      await sleep(250);
      const dupCards = userA.events
        .slice(msgMarkA)
        .map((entry) => entry.payload)
        .filter(
          (ev) =>
            ev?.type === "dm_message_created" &&
            ev?.dm_channel_id === dmChannelId &&
            ev?.message?.message_type === "call"
        );
      assert(
        dupCards.length === 1,
        `Kỳ vọng sinh đúng 1 thẻ call, nhận ${dupCards.length}`,
        { wsPayload: dupCards }
      );

      // Gọi lại /call/start được ngay (không bị kẹt 409) rồi hủy êm
      cleanupCtx.hasPendingDmCall = true;
      const restartRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/start`);
      assertStatus(restartRes, 200, "POST /call/start lại sau khi kết thúc cuộc gọi active");

      const cancelMark = userA.mark();
      const cancelRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/end`);
      assertStatus(cancelRes, 204, "POST /call/end hủy cuộc gọi kiểm thử");
      cleanupCtx.hasPendingDmCall = false;

      const missedCard = await userA.waitForEvent(
        "dm_message_created",
        (ev) => ev.dm_channel_id === dmChannelId && ev.message?.message_type === "call",
        8000,
        cancelMark
      );
      if (missedCard.message?.id) {
        cleanupCtx.userADmMessageIds.add(missedCard.message.id);
      }
    }
  );
}

async function uploadRawFile(session, filename, mimeType, content) {
  const form = new FormData();
  form.append("file", new Blob([content], { type: mimeType }), filename);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`${session.apiBase}/api/v1/uploads`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.token}`,
        Accept: "application/json",
      },
      body: form,
      signal: controller.signal,
    });
    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok, data, rawText };
  } catch (err) {
    throw new E2eError(`[${session.label}] Lỗi upload ${filename}: ${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Suite 7 — Upload Security (.lnk, spoofed HTML image/png & spoofed HTML audio/webm)
 */
export async function runSuite7UploadSecurity({ userA, reporter }) {
  const SUITE = "Suite 7";

  await reporter.step(
    SUITE,
    "Upload Security: chặn file .lnk, HTML giả mạo image/png và HTML giả mạo audio/webm (HTTP 400)",
    async () => {
      const lnkRes = await uploadRawFile(
        userA,
        "shortcut.lnk",
        "application/octet-stream",
        "dummy-lnk-content"
      );
      assertStatus(lnkRes, 400, "POST /api/v1/uploads (.lnk)");

      const spoofRes = await uploadRawFile(
        userA,
        "fake-image.png",
        "image/png",
        "<html><script>alert(1)</script></html>"
      );
      assertStatus(spoofRes, 400, "POST /api/v1/uploads (HTML spoofed image/png)");

      const spoofAudioRes = await uploadRawFile(
        userA,
        "fake-voice.webm",
        "audio/webm;codecs=opus",
        "<html><script>alert(1)</script></html>"
      );
      assertStatus(
        spoofAudioRes,
        400,
        "POST /api/v1/uploads (HTML spoofed audio/webm)"
      );
    }
  );
}
