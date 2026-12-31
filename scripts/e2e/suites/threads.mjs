import crypto from "node:crypto";
import { assert, assertStatus } from "../lib/client.mjs";

async function sendWsChannelMessage(session, serverId, channelId, content) {
  const clientTempId = `e2e-s13-${crypto.randomUUID()}`;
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

/**
 * Suite 13 — Luồng thảo luận trong kênh văn bản (Discussion Threads):
 *   1) Validation tiêu đề UTF-8 (rỗng / >100 ký tự / ký tự điều khiển -> 400), chặn kênh thoại (400) & chống cross-channel IDOR (404)
 *   2) Mở luồng kèm initial_message (201), đồng bộ WS thread_created, chống mở trùng luồng (409) & batch hydration thread_summary (message_count = 1)
 *   3) User B gửi tin vào luồng (WS thread_message_created, message_count = 2), sửa tin của mình (200), chặn sửa tin người khác (403) & chặn thành viên thường/creator khóa luồng (403)
 *   4) User A khóa luồng -> chặn gửi tin (403); mở khóa + lưu trữ -> chặn gửi tin (403); mở lại lưu trữ -> User B xóa tin giảm message_count về 1
 *   5) Cách ly tuyệt đối kênh riêng tư: User B không nhận WS thread_created và bị chặn 403/404 ở mọi endpoint luồng riêng tư
 *   6) User A xóa luồng -> User B nhận WS thread_deleted, GET /threads/{id} trả 404 & Audit Logs ghi đủ thread.create/update/delete
 */
export async function runSuite13Threads({ userA, userB, reporter }) {
  const SUITE = "Suite 13";

  let tempServerId = null;
  let tempServerName = null;
  let mainChannelId = null;
  let secondChannelId = null;
  let voiceChannelId = null;
  let privateChannelId = null;

  let parentMsg = null;
  let otherChannelMsg = null;
  let normalMsgWithoutThread = null;
  let mainThread = null;
  let userAThreadInitialMsgId = null;
  let userBThreadMsgId = null;

  try {
    const setupStep = await reporter.step(
      SUITE,
      "Tạo server test tạm riêng cho Suite 13, thêm kênh văn bản phụ + kênh thoại và mời User B tham gia",
      async () => {
        tempServerName = `E2E-Threads-${Date.now().toString(36)}`;
        const srvRes = await userA.api("POST", "/api/v1/servers", {
          name: tempServerName,
        });
        assertStatus(srvRes, 201, "POST /api/v1/servers (Suite 13)");
        tempServerId = srvRes.data?.id;
        tempServerName = srvRes.data?.name || tempServerName;
        mainChannelId =
          srvRes.data?.channels?.find((c) => c.kind === "text")?.id ?? null;
        voiceChannelId =
          srvRes.data?.channels?.find((c) => c.kind === "voice")?.id ?? null;

        assert(
          tempServerId && mainChannelId,
          "Server test tạm Suite 13 thiếu id hoặc kênh văn bản mặc định",
          { responseBody: srvRes.data }
        );

        const ch2Res = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/channels`,
          {
            name: "kenh-phu-threads",
            kind: "text",
            is_private: false,
          }
        );
        assertStatus(ch2Res, 201, "Tạo kênh văn bản thứ 2 cho kiểm thử IDOR");
        secondChannelId = ch2Res.data?.id;

        if (!voiceChannelId) {
          const vRes = await userA.api(
            "POST",
            `/api/v1/servers/${tempServerId}/channels`,
            {
              name: "phong-thoai-threads",
              kind: "voice",
              is_private: false,
            }
          );
          assertStatus(vRes, 201, "Tạo kênh thoại phụ cho Suite 13");
          voiceChannelId = vRes.data?.id;
        }

        const invRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/invites`,
          {}
        );
        assertStatus(invRes, [200, 201], "POST /invites (Suite 13)");
        const joinRes = await userB.api(
          "POST",
          `/api/v1/invites/${invRes.data?.code}/join`,
          {}
        );
        assertStatus(joinRes, 200, "User B tham gia server test Suite 13");
      }
    );
    if (!setupStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 1. VALIDATION TIÊU ĐỀ & CHỐNG CROSS-CHANNEL IDOR
    // ─────────────────────────────────────────────────────────────────────────
    const validationStep = await reporter.step(
      SUITE,
      "Validation tiêu đề luồng (rỗng, >100 ký tự UTF-8, ký tự điều khiển -> 400), chặn kênh thoại (400) & chống cross-channel IDOR (404)",
      async () => {
        parentMsg = await sendWsChannelMessage(
          userA,
          tempServerId,
          mainChannelId,
          "[E2E-S13] Tin nhắn gốc mở luồng thảo luận chiến thuật"
        );
        normalMsgWithoutThread = await sendWsChannelMessage(
          userA,
          tempServerId,
          mainChannelId,
          "[E2E-S13] Tin nhắn thường không mở luồng"
        );
        otherChannelMsg = await sendWsChannelMessage(
          userA,
          tempServerId,
          secondChannelId,
          "[E2E-S13] Tin nhắn ở kênh thứ hai (kiểm thử cross-channel IDOR)"
        );

        const emptyTitleRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: parentMsg.id,
            title: "    ",
          }
        );
        assertStatus(emptyTitleRes, 400, "Tiêu đề luồng rỗng phải trả 400");

        const longTitleRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: parentMsg.id,
            title: "Đ".repeat(101),
          }
        );
        assertStatus(longTitleRes, 400, "Tiêu đề luồng > 100 ký tự UTF-8 phải trả 400");

        const ctrlTitleRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: parentMsg.id,
            title: "Luồng thảo luận\ncó ký tự xuống dòng",
          }
        );
        assertStatus(ctrlTitleRes, 400, "Tiêu đề luồng chứa ký tự điều khiển phải trả 400");

        if (voiceChannelId) {
          const voiceThreadRes = await userA.api(
            "POST",
            `/api/v1/channels/${voiceChannelId}/threads`,
            {
              parent_message_id: parentMsg.id,
              title: "Mở luồng trong kênh thoại",
            }
          );
          assertStatus(voiceThreadRes, 400, "Mở luồng trên kênh thoại phải trả 400");
        }

        const crossChannelRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: otherChannelMsg.id,
            title: "Cross-channel IDOR test",
          }
        );
        assertStatus(
          crossChannelRes,
          404,
          "parent_message_id thuộc kênh khác phải bị chặn 404"
        );
      }
    );
    if (!validationStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. TẠO LUỒNG KÈM INITIAL_MESSAGE, WS, CHỐNG TRÙNG (409) & THREAD_SUMMARY
    // ─────────────────────────────────────────────────────────────────────────
    const createStep = await reporter.step(
      SUITE,
      "User A mở luồng kèm initial_message (201), User B nhận WS thread_created, mở trùng trả 409 & GET /channels/{id}/messages đính kèm thread_summary (message_count = 1)",
      async () => {
        const markB = userB.mark();
        const createRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: parentMsg.id,
            title: "  Bàn đội hình leo rank tối nay 🎯  ",
            initial_message: "  Anh em vào đây chốt tướng và giờ đánh nhé!  ",
          }
        );
        assertStatus(createRes, 201, "POST /channels/{id}/threads kèm initial_message");
        mainThread = createRes.data;
        assert(
          mainThread?.id &&
            mainThread.server_id === tempServerId &&
            mainThread.channel_id === mainChannelId &&
            mainThread.parent_message_id === parentMsg.id &&
            mainThread.creator_id === userA.user.id &&
            mainThread.title === "Bàn đội hình leo rank tối nay 🎯" &&
            mainThread.is_archived === false &&
            mainThread.is_locked === false &&
            mainThread.message_count === 1,
          "Payload ThreadResponse khi tạo luồng không đúng hợp đồng",
          { responseBody: mainThread }
        );

        const wsCreated = await userB.waitForEvent(
          "thread_created",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.channel_id === mainChannelId &&
            ev.thread?.id === mainThread.id,
          8000,
          markB
        );
        assert(
          wsCreated.thread?.title === "Bàn đội hình leo rank tối nay 🎯" &&
            wsCreated.thread?.message_count === 1,
          "WS thread_created gửi tới User B sai dữ liệu",
          { wsPayload: wsCreated }
        );

        const wsInitMsg = await userB.waitForEvent(
          "thread_message_created",
          (ev) => ev.thread_id === mainThread.id && ev.message_count === 1,
          8000,
          markB
        );
        userAThreadInitialMsgId = wsInitMsg.message?.id;
        assert(
          userAThreadInitialMsgId &&
            wsInitMsg.message?.content ===
              "Anh em vào đây chốt tướng và giờ đánh nhé!",
          "WS thread_message_created cho initial_message sai nội dung",
          { wsPayload: wsInitMsg }
        );

        // Tạo trùng luồng trên cùng parent_message_id -> 409 Conflict
        const dupRes = await userA.api(
          "POST",
          `/api/v1/channels/${mainChannelId}/threads`,
          {
            parent_message_id: parentMsg.id,
            title: "Cố tình mở luồng thứ 2 trên cùng tin gốc",
          }
        );
        assertStatus(dupRes, 409, "Tạo trùng luồng trên cùng parent_message_id phải trả 409");

        // Kiểm tra batch hydration thread_summary trên GET /channels/{id}/messages
        const listMsgsRes = await userB.api(
          "GET",
          `/api/v1/channels/${mainChannelId}/messages?limit=20`
        );
        assertStatus(listMsgsRes, 200, "User B GET /channels/{id}/messages");
        const hydratedParent = listMsgsRes.data?.find((m) => m.id === parentMsg.id);
        const hydratedNormal = listMsgsRes.data?.find(
          (m) => m.id === normalMsgWithoutThread.id
        );

        assert(
          hydratedParent?.thread_summary &&
            hydratedParent.thread_summary.id === mainThread.id &&
            hydratedParent.thread_summary.title === "Bàn đội hình leo rank tối nay 🎯" &&
            hydratedParent.thread_summary.message_count === 1 &&
            hydratedParent.thread_summary.is_archived === false &&
            hydratedParent.thread_summary.is_locked === false &&
            typeof hydratedParent.thread_summary.last_message_at === "string",
          "GET /channels/{id}/messages không đính kèm đúng thread_summary",
          { responseBody: hydratedParent }
        );
        assert(
          hydratedNormal && !("thread_summary" in hydratedNormal),
          "Tin nhắn không có luồng không được serialize trường thread_summary thừa",
          { responseBody: hydratedNormal }
        );
      }
    );
    if (!createStep.ok || !mainThread?.id) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. GỬI TIN TRONG LUỒNG, SỬA TIN & PHÂN QUYỀN KHÓA LUỒNG
    // ─────────────────────────────────────────────────────────────────────────
    const msgAndRbacStep = await reporter.step(
      SUITE,
      "User B gửi tin vào luồng (WS thread_message_created, message_count = 2), sửa tin của mình (200), bị chặn sửa tin người khác & bị chặn khóa luồng (403)",
      async () => {
        // Đặt biệt danh cho User B để xác minh author_nickname trên ThreadMessageResponse
        const nickRes = await userB.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/members/@me/nickname`,
          { nickname: "Xạ Thủ B" }
        );
        assertStatus(nickRes, 200, "User B đặt biệt danh máy chủ");

        // Validation tin nhắn rỗng trong luồng -> 400
        const emptyMsgRes = await userB.api(
          "POST",
          `/api/v1/threads/${mainThread.id}/messages`,
          { content: "   " }
        );
        assertStatus(emptyMsgRes, 400, "Gửi tin rỗng vào luồng phải trả 400");

        const markA = userA.mark();
        const sendRes = await userB.api(
          "POST",
          `/api/v1/threads/${mainThread.id}/messages`,
          { content: "  Mình nhận vị trí xạ thủ lúc 21h nhé!  " }
        );
        assertStatus(sendRes, 201, "User B POST /threads/{id}/messages");
        userBThreadMsgId = sendRes.data?.id;
        assert(
          userBThreadMsgId &&
            sendRes.data?.thread_id === mainThread.id &&
            sendRes.data?.author_id === userB.user.id &&
            sendRes.data?.author_nickname === "Xạ Thủ B" &&
            sendRes.data?.content === "Mình nhận vị trí xạ thủ lúc 21h nhé!",
          "ThreadMessageResponse của User B thiếu thông tin hoặc sai author_nickname",
          { responseBody: sendRes.data }
        );

        const wsMsgA = await userA.waitForEvent(
          "thread_message_created",
          (ev) =>
            ev.thread_id === mainThread.id &&
            ev.message?.id === userBThreadMsgId,
          8000,
          markA
        );
        assert(
          wsMsgA.message_count === 2 &&
            wsMsgA.parent_message_id === parentMsg.id &&
            wsMsgA.message?.author_nickname === "Xạ Thủ B",
          "WS thread_message_created gửi tới User A không cập nhật message_count = 2",
          { wsPayload: wsMsgA }
        );

        // User B sửa tin của chính mình -> 200 + WS thread_message_updated
        const markEditA = userA.mark();
        const editOwnRes = await userB.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}/messages/${userBThreadMsgId}`,
          { content: "Mình chốt xạ thủ lúc 20h30 sớm hơn nhé!" }
        );
        assertStatus(editOwnRes, 200, "User B PATCH tin nhắn của mình trong luồng");
        assert(
          editOwnRes.data?.content === "Mình chốt xạ thủ lúc 20h30 sớm hơn nhé!" &&
            typeof editOwnRes.data?.edited_at === "string",
          "PATCH tin nhắn luồng chưa cập nhật content hoặc edited_at",
          { responseBody: editOwnRes.data }
        );

        await userA.waitForEvent(
          "thread_message_updated",
          (ev) =>
            ev.thread_id === mainThread.id &&
            ev.message?.id === userBThreadMsgId &&
            ev.message?.content === "Mình chốt xạ thủ lúc 20h30 sớm hơn nhé!",
          8000,
          markEditA
        );

        // User B cố sửa tin mở đầu của User A -> 403
        const editOtherRes = await userB.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}/messages/${userAThreadInitialMsgId}`,
          { content: "Sửa trộm tin User A" }
        );
        assertStatus(editOtherRes, 403, "Sửa tin nhắn của người khác trong luồng phải trả 403");

        // GET /threads/{id}/messages trả thứ tự tăng dần cũ -> mới
        const listThreadMsgs = await userA.api(
          "GET",
          `/api/v1/threads/${mainThread.id}/messages?limit=50`
        );
        assertStatus(listThreadMsgs, 200, "GET /threads/{id}/messages");
        assert(
          Array.isArray(listThreadMsgs.data) &&
            listThreadMsgs.data.length === 2 &&
            listThreadMsgs.data[0].id === userAThreadInitialMsgId &&
            listThreadMsgs.data[1].id === userBThreadMsgId,
          "GET /threads/{id}/messages không trả đúng thứ tự cũ -> mới",
          { responseBody: listThreadMsgs.data }
        );

        // User B cố khóa luồng của User A -> 403
        const lockByBRes = await userB.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}`,
          { is_locked: true }
        );
        assertStatus(lockByBRes, 403, "Thành viên thường cố khóa luồng phải bị chặn 403");

        // Ngay cả khi User B tự tạo luồng riêng (là creator), User B vẫn bị chặn sửa is_locked (403)
        const bOwnThreadRes = await userB.api(
          "POST",
          `/api/v1/channels/${secondChannelId}/threads`,
          {
            parent_message_id: otherChannelMsg.id,
            title: "Luồng do User B tạo",
          }
        );
        assertStatus(bOwnThreadRes, 201, "User B mở luồng trên kênh phụ");
        const creatorLockAttempt = await userB.api(
          "PATCH",
          `/api/v1/threads/${bOwnThreadRes.data.id}`,
          { is_locked: true }
        );
        assertStatus(
          creatorLockAttempt,
          403,
          "Creator không có quyền mod cố khóa luồng vẫn phải trả 403"
        );
      }
    );
    if (!msgAndRbacStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 4. KHÓA LUỒNG, LƯU TRỮ, MỞ LẠI & XÓA TIN GIẢM MESSAGE_COUNT
    // ─────────────────────────────────────────────────────────────────────────
    const lifecycleStep = await reporter.step(
      SUITE,
      "User A khóa luồng -> chặn gửi tin (403), mở khóa + lưu trữ -> chặn gửi tin (403), mở lại lưu trữ -> User B xóa tin giảm message_count về 1",
      async () => {
        // 1) User A khóa luồng
        const markLockB = userB.mark();
        const lockRes = await userA.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}`,
          { is_locked: true }
        );
        assertStatus(lockRes, 200, "User A khóa luồng (is_locked: true)");
        assert(lockRes.data?.is_locked === true, "is_locked chưa bật true", {
          responseBody: lockRes.data,
        });

        await userB.waitForEvent(
          "thread_updated",
          (ev) => ev.thread?.id === mainThread.id && ev.thread?.is_locked === true,
          8000,
          markLockB
        );

        // User B gửi tin vào luồng đã bị khóa -> 403
        const sendWhenLocked = await userB.api(
          "POST",
          `/api/v1/threads/${mainThread.id}/messages`,
          { content: "Cố gửi khi luồng đang bị khóa" }
        );
        assertStatus(sendWhenLocked, 403, "Gửi tin vào luồng bị khóa phải trả 403");

        // 2) User A mở khóa + lưu trữ (is_locked: false, is_archived: true)
        const archiveRes = await userA.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}`,
          { is_locked: false, is_archived: true }
        );
        assertStatus(archiveRes, 200, "User A mở khóa + lưu trữ luồng");
        assert(
          archiveRes.data?.is_locked === false &&
            archiveRes.data?.is_archived === true &&
            typeof archiveRes.data?.archived_at === "string",
          "Lưu trữ luồng chưa đặt is_archived=true hoặc thiếu archived_at",
          { responseBody: archiveRes.data }
        );

        // Kiểm tra bộ lọc GET /channels/{id}/threads?status=active|archived
        const [activeList, archivedList] = await Promise.all([
          userA.api("GET", `/api/v1/channels/${mainChannelId}/threads?status=active`),
          userA.api("GET", `/api/v1/channels/${mainChannelId}/threads?status=archived`),
        ]);
        assertStatus(activeList, 200, "GET /threads?status=active");
        assertStatus(archivedList, 200, "GET /threads?status=archived");
        assert(
          !activeList.data?.some((t) => t.id === mainThread.id) &&
            archivedList.data?.some((t) => t.id === mainThread.id),
          "Bộ lọc status=active/archived trả danh sách luồng không chính xác",
          { responseBody: { active: activeList.data, archived: archivedList.data } }
        );

        // User B gửi tin vào luồng đang lưu trữ -> 403
        const sendWhenArchived = await userB.api(
          "POST",
          `/api/v1/threads/${mainThread.id}/messages`,
          { content: "Cố gửi khi luồng đã lưu trữ" }
        );
        assertStatus(sendWhenArchived, 403, "Gửi tin vào luồng đã lưu trữ phải trả 403");

        // 3) User A mở lại lưu trữ
        const unarchiveRes = await userA.api(
          "PATCH",
          `/api/v1/threads/${mainThread.id}`,
          { is_archived: false }
        );
        assertStatus(unarchiveRes, 200, "User A mở lại lưu trữ luồng");
        assert(
          unarchiveRes.data?.is_archived === false &&
            unarchiveRes.data?.archived_at === null,
          "Mở lại luồng chưa xóa archived_at về null",
          { responseBody: unarchiveRes.data }
        );

        // 4) User B xóa tin của chính mình -> message_count giảm về 1
        const markDelMsgA = userA.mark();
        const delMsgRes = await userB.api(
          "DELETE",
          `/api/v1/threads/${mainThread.id}/messages/${userBThreadMsgId}`
        );
        assertStatus(delMsgRes, 200, "User B DELETE tin nhắn của mình trong luồng");
        assert(
          delMsgRes.data?.message_count === 1,
          "Xóa tin trong luồng chưa giảm message_count về 1",
          { responseBody: delMsgRes.data }
        );

        const wsMsgDeleted = await userA.waitForEvent(
          "thread_message_deleted",
          (ev) =>
            ev.thread_id === mainThread.id && ev.message_id === userBThreadMsgId,
          8000,
          markDelMsgA
        );
        assert(
          wsMsgDeleted.message_count === 1 &&
            wsMsgDeleted.parent_message_id === parentMsg.id,
          "WS thread_message_deleted không khớp message_count = 1",
          { wsPayload: wsMsgDeleted }
        );
      }
    );
    if (!lifecycleStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 5. KIỂM TRA CÁCH LY TUYỆT ĐỐI KÊNH RIÊNG TƯ
    // ─────────────────────────────────────────────────────────────────────────
    const privacyStep = await reporter.step(
      SUITE,
      "Cách ly kênh riêng tư: tạo luồng trong kênh riêng tư -> User B không nhận WS thread_created và bị chặn 403/404 trên toàn bộ API luồng",
      async () => {
        const privChRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/channels`,
          {
            name: "mat-tham-rieng-tu",
            kind: "text",
            is_private: true,
          }
        );
        assertStatus(privChRes, 201, "Tạo kênh riêng tư chỉ User A xem được");
        privateChannelId = privChRes.data?.id;
        assert(
          privateChannelId && privChRes.data?.is_private === true,
          "Kênh riêng tư chưa bật is_private=true",
          { responseBody: privChRes.data }
        );

        const privParentMsg = await sendWsChannelMessage(
          userA,
          tempServerId,
          privateChannelId,
          "[E2E-S13] Tin nhắn mật trong kênh riêng tư"
        );

        const privMarkB = userB.mark();
        const privThreadRes = await userA.api(
          "POST",
          `/api/v1/channels/${privateChannelId}/threads`,
          {
            parent_message_id: privParentMsg.id,
            title: "Kế hoạch bí mật nội bộ Admin",
            initial_message: "Nội dung tối mật không được lộ sang User B",
          }
        );
        assertStatus(privThreadRes, 201, "User A tạo luồng trong kênh riêng tư");
        const privThreadId = privThreadRes.data?.id;
        assert(privThreadId, "Thiếu id luồng riêng tư");

        // User B tuyệt đối không nhận WS thread_created hoặc thread_message_created
        await userB.assertNoEvent(
          "*",
          (ev) =>
            (ev.type === "thread_created" || ev.type === "thread_message_created") &&
            (ev.channel_id === privateChannelId ||
              ev.thread?.id === privThreadId ||
              ev.thread_id === privThreadId),
          650,
          privMarkB
        );

        const [bListPriv, bGetPriv, bMsgsPriv, bSendPriv, bPatchPriv, bDelPriv] =
          await Promise.all([
            userB.api("GET", `/api/v1/channels/${privateChannelId}/threads`),
            userB.api("GET", `/api/v1/threads/${privThreadId}`),
            userB.api("GET", `/api/v1/threads/${privThreadId}/messages`),
            userB.api("POST", `/api/v1/threads/${privThreadId}/messages`, {
              content: "Thử chèn tin vào luồng mật",
            }),
            userB.api("PATCH", `/api/v1/threads/${privThreadId}`, {
              title: "Đổi tên trộm",
            }),
            userB.api("DELETE", `/api/v1/threads/${privThreadId}`),
          ]);

        assertStatus(
          bListPriv,
          [403, 404],
          "User B GET /channels/{private}/threads phải bị chặn 403/404"
        );
        assertStatus(
          bGetPriv,
          [403, 404],
          "User B GET /threads/{private_id} phải bị chặn 403/404"
        );
        assertStatus(
          bMsgsPriv,
          [403, 404],
          "User B GET /threads/{private_id}/messages phải bị chặn 403/404"
        );
        assertStatus(
          bSendPriv,
          [403, 404],
          "User B POST /threads/{private_id}/messages phải bị chặn 403/404"
        );
        assertStatus(
          bPatchPriv,
          [403, 404],
          "User B PATCH /threads/{private_id} phải bị chặn 403/404"
        );
        assertStatus(
          bDelPriv,
          [403, 404],
          "User B DELETE /threads/{private_id} phải bị chặn 403/404"
        );
      }
    );
    if (!privacyStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 6. XÓA LUỒNG, ĐỒNG BỘ WS thread_deleted & AUDIT LOGS
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "User A xóa luồng (200) -> User B nhận WS thread_deleted, GET /threads/{id} trả 404 & Audit Logs ghi đủ thread.create/update/delete",
      async () => {
        // User B không phải creator/mod không được xóa luồng của User A -> 403
        const bDelForbidden = await userB.api(
          "DELETE",
          `/api/v1/threads/${mainThread.id}`
        );
        assertStatus(bDelForbidden, 403, "User B xóa luồng của User A phải trả 403");

        const markDelB = userB.mark();
        const delRes = await userA.api(
          "DELETE",
          `/api/v1/threads/${mainThread.id}`
        );
        assertStatus(delRes, 200, "User A DELETE /threads/{id}");

        const wsDeleted = await userB.waitForEvent(
          "thread_deleted",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.channel_id === mainChannelId &&
            ev.thread_id === mainThread.id,
          8000,
          markDelB
        );
        assert(
          wsDeleted.parent_message_id === parentMsg.id,
          "WS thread_deleted lệch parent_message_id",
          { wsPayload: wsDeleted }
        );

        const getAfterDel = await userA.api(
          "GET",
          `/api/v1/threads/${mainThread.id}`
        );
        assertStatus(getAfterDel, 404, "GET /threads/{id} sau khi xóa phải trả 404");

        // Xác nhận tin nhắn gốc trên kênh chính không còn thread_summary
        const msgsAfterDel = await userA.api(
          "GET",
          `/api/v1/channels/${mainChannelId}/messages?limit=20`
        );
        assertStatus(msgsAfterDel, 200, "GET /channels/{id}/messages sau khi xóa luồng");
        const parentAfterDel = msgsAfterDel.data?.find((m) => m.id === parentMsg.id);
        assert(
          parentAfterDel && !("thread_summary" in parentAfterDel),
          "Tin nhắn gốc vẫn giữ thread_summary sau khi luồng đã bị xóa",
          { responseBody: parentAfterDel }
        );

        // Kiểm tra Audit Logs hỗ trợ lọc thread.*
        const auditRes = await userA.api(
          "GET",
          `/api/v1/servers/${tempServerId}/audit-logs?category=thread&limit=30`
        );
        assertStatus(auditRes, 200, "GET /servers/{id}/audit-logs?category=thread");
        const logs = auditRes.data?.logs ?? [];
        assert(
          logs.some(
            (l) => l.action_type === "thread.create" && l.target_id === mainThread.id
          ) &&
            logs.some(
              (l) => l.action_type === "thread.update" && l.target_id === mainThread.id
            ) &&
            logs.some(
              (l) => l.action_type === "thread.delete" && l.target_id === mainThread.id
            ),
          "Audit Logs thiếu bản ghi thread.create / thread.update / thread.delete",
          { responseBody: logs }
        );
      }
    );
  } finally {
    if (tempServerId && tempServerName && userA?.token) {
      try {
        await userA.api("DELETE", `/api/v1/servers/${tempServerId}`, {
          confirm_name: tempServerName,
        });
      } catch {}
    }
  }
}
