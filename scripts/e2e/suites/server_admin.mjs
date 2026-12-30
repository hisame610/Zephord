import crypto from "node:crypto";
import { assert, assertStatus } from "../lib/client.mjs";

async function sendWsTextMessage(session, serverId, channelId, content) {
  const clientTempId = `e2e-s10-${crypto.randomUUID()}`;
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
 * Suite 10 — Quản trị Server nâng cao:
 *   1) Biệt danh theo máy chủ (Per-Server Nicknames + UTF-8/Control-char validation + RBAC & WS + Audit Log)
 *   2) Chế độ chậm theo kênh văn bản (Channel Slowmode + WS/REST Polls 429 retry_after_secs + Owner Bypass)
 *   3) Chuyển quyền chủ sở hữu máy chủ (Transfer Server Ownership + Argon2 password verify + Transaction + WS + Chuyển trả)
 */
export async function runSuite10ServerAdmin({
  userA,
  userB,
  reporter,
  cleanupCtx,
  serverCtx,
}) {
  const SUITE = "Suite 10";
  if (!serverCtx?.serverId || !serverCtx?.publicChannelId) {
    reporter.warnSkip(
      SUITE,
      "Quản trị Server nâng cao (Nicknames, Slowmode, Transfer Ownership)",
      "Bỏ qua do Suite 1 chưa khởi tạo được server và kênh văn bản test."
    );
    return;
  }

  const { serverId, publicChannelId } = serverCtx;
  let voiceChannelId = null;
  let slowmodeActive = false;

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 1. BIỆT DANH THEO MÁY CHỦ (PER-SERVER NICKNAMES)
    // ─────────────────────────────────────────────────────────────────────────
    const nickStep = await reporter.step(
      SUITE,
      "Biệt danh máy chủ: tự đổi/@me, đồng bộ WS member_nickname_updated & GET /members, chặn >32 ký tự UTF-8/ký tự điều khiển (400), chặn thành viên thường sửa chủ server (403) & xóa về null",
      async () => {
        // Chặn biệt danh > 32 ký tự UTF-8 và ký tự điều khiển
        const tooLongRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${serverId}/members/@me/nickname`,
          { nickname: "Đ".repeat(33) }
        );
        assertStatus(tooLongRes, 400, "Biệt danh 33 ký tự tiếng Việt phải trả 400");

        const ctrlCharRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${serverId}/members/@me/nickname`,
          { nickname: "Cáo\nTuyết" }
        );
        assertStatus(ctrlCharRes, 400, "Biệt danh chứa ký tự điều khiển phải trả 400");

        // User A tự đổi biệt danh qua @me -> User B nhận WS member_nickname_updated
        const markB1 = userB.mark();
        const setNickARes = await userA.api(
          "PATCH",
          `/api/v1/servers/${serverId}/members/@me/nickname`,
          { nickname: "  Thủ Lĩnh Cáo 🦊  " }
        );
        assertStatus(setNickARes, 200, "User A PATCH /members/@me/nickname");
        assert(
          setNickARes.data?.server_id === serverId &&
            setNickARes.data?.user_id === userA.user.id &&
            setNickARes.data?.nickname === "Thủ Lĩnh Cáo 🦊",
          "Phản hồi đặt biệt danh User A sai hợp đồng",
          { responseBody: setNickARes.data }
        );

        const wsNickA = await userB.waitForEvent(
          "member_nickname_updated",
          (ev) => ev.server_id === serverId && ev.user_id === userA.user.id,
          8000,
          markB1
        );
        assert(
          wsNickA.nickname === "Thủ Lĩnh Cáo 🦊",
          "WS member_nickname_updated không khớp biệt danh mới",
          { wsPayload: wsNickA }
        );

        // Khớp trên GET /api/v1/servers/{server_id}/members
        const membersRes = await userB.api(
          "GET",
          `/api/v1/servers/${serverId}/members`
        );
        assertStatus(membersRes, 200, "GET /servers/{id}/members");
        const memberA = membersRes.data?.find((m) => m.user_id === userA.user.id);
        assert(
          memberA?.nickname === "Thủ Lĩnh Cáo 🦊",
          "GET /members không trả đúng nickname mới của User A",
          { responseBody: memberA }
        );

        // User B (thành viên thường) không thể đổi biệt danh của User A -> 403
        const forbiddenNickRes = await userB.api(
          "PATCH",
          `/api/v1/servers/${serverId}/members/${userA.user.id}/nickname`,
          { nickname: "Cố tình đổi tên chủ server" }
        );
        assertStatus(
          forbiddenNickRes,
          403,
          "Thành viên thường đổi biệt danh người khác phải bị chặn 403"
        );

        // Xóa biệt danh của User A về null
        const markB2 = userB.mark();
        const clearNickRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${serverId}/members/@me/nickname`,
          { nickname: null }
        );
        assertStatus(clearNickRes, 200, "User A xóa biệt danh về null");
        assert(
          clearNickRes.data?.nickname === null,
          "Xóa biệt danh phải trả nickname: null",
          { responseBody: clearNickRes.data }
        );

        const wsClearA = await userB.waitForEvent(
          "member_nickname_updated",
          (ev) =>
            ev.server_id === serverId &&
            ev.user_id === userA.user.id &&
            ev.nickname === null,
          8000,
          markB2
        );
        assert(wsClearA.nickname === null, "WS xóa biệt danh phải mang nickname: null", {
          wsPayload: wsClearA,
        });
      }
    );
    if (!nickStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. CHẾ ĐỘ CHẬM THEO KÊNH VĂN BẢN (CHANNEL SLOWMODE)
    // ─────────────────────────────────────────────────────────────────────────
    const slowStep = await reporter.step(
      SUITE,
      "Channel Slowmode: chặn >21600s & kênh thoại (400), chặn User B gửi tin 2 liên tiếp trên WS + REST Polls (429 retry_after_secs), miễn trừ chủ server & tắt về 0",
      async () => {
        const chListRes = await userA.api(
          "GET",
          `/api/v1/servers/${serverId}/channels`
        );
        assertStatus(chListRes, 200, "GET /servers/{id}/channels");
        voiceChannelId =
          chListRes.data?.find((c) => c.kind === "voice")?.id ?? null;

        // Từ chối 21601 -> 400
        const overMaxRes = await userA.api(
          "PATCH",
          `/api/v1/channels/${publicChannelId}`,
          { slowmode_seconds: 21601 }
        );
        assertStatus(overMaxRes, 400, "slowmode_seconds=21601 phải trả 400");

        // Từ chối bật slowmode > 0 trên kênh thoại -> 400
        if (voiceChannelId) {
          const voiceSlowRes = await userA.api(
            "PATCH",
            `/api/v1/channels/${voiceChannelId}`,
            { slowmode_seconds: 5 }
          );
          assertStatus(
            voiceSlowRes,
            400,
            "Đặt slowmode_seconds > 0 trên kênh thoại phải trả 400"
          );
        }

        // User B không có MANAGE_CHANNELS -> 403
        const unauthSlowRes = await userB.api(
          "PATCH",
          `/api/v1/channels/${publicChannelId}`,
          { slowmode_seconds: 5 }
        );
        assertStatus(
          unauthSlowRes,
          403,
          "Thành viên thường chỉnh slowmode phải bị chặn 403"
        );

        // User A đặt slowmode_seconds = 5 trên kênh văn bản -> đồng bộ WS channel_updated
        const markBUpdate = userB.mark();
        const enableSlowRes = await userA.api(
          "PATCH",
          `/api/v1/channels/${publicChannelId}`,
          { slowmode_seconds: 5 }
        );
        assertStatus(enableSlowRes, 200, "User A bật slowmode_seconds=5");
        slowmodeActive = true;
        assert(
          enableSlowRes.data?.slowmode_seconds === 5,
          "PATCH /channels/{id} chưa trả slowmode_seconds=5",
          { responseBody: enableSlowRes.data }
        );

        const wsChUpd = await userB.waitForEvent(
          "channel_updated",
          (ev) =>
            ev.server_id === serverId &&
            ev.channel?.id === publicChannelId &&
            ev.channel?.slowmode_seconds === 5,
          8000,
          markBUpdate
        );
        assert(wsChUpd.channel.slowmode_seconds === 5, "WS channel_updated lệch slowmode");

        // Tin rỗng lỗi validate của User B không được đốt lượt chờ slowmode
        const emptyTempId = `e2e-empty-${crypto.randomUUID()}`;
        const markEmpty = userB.mark();
        userB.sendWs({
          type: "send_message",
          channel_id: publicChannelId,
          content: "   ",
          client_temp_id: emptyTempId,
        });
        await userB.waitForEvent(
          "error",
          (ev) => ev.client_temp_id === emptyTempId,
          8000,
          markEmpty
        );

        // User B gửi tin 1 hợp lệ -> OK
        await sendWsTextMessage(
          userB,
          serverId,
          publicChannelId,
          "[E2E-S10] Tin nhắn 1 của User B khi bật slowmode 5s"
        );

        // User B gửi tin 2 ngay lập tức qua WS -> bị chặn ServerWsEvent::Error
        const blockedTempId = `e2e-slow-${crypto.randomUUID()}`;
        const markBlocked = userB.mark();
        userB.sendWs({
          type: "send_message",
          channel_id: publicChannelId,
          content: "[E2E-S10] Tin nhắn 2 của User B bị chặn slowmode",
          client_temp_id: blockedTempId,
        });
        const wsSlowErr = await userB.waitForEvent(
          "error",
          (ev) =>
            ev.client_temp_id === blockedTempId &&
            typeof ev.message === "string" &&
            ev.message.includes("chế độ chậm"),
          8000,
          markBlocked
        );
        assert(
          /\d+\s*giây/.test(wsSlowErr.message),
          "Thông báo lỗi WS slowmode thiếu số giây chờ tiếng Việt",
          { wsPayload: wsSlowErr }
        );

        // User B gọi REST POST /polls ngay lập tức trên cùng kênh -> bị chặn HTTP 429 kèm retry_after_secs
        const restSlowRes = await userB.api(
          "POST",
          `/api/v1/channels/${publicChannelId}/polls`,
          {
            question: "Poll thử chặn slowmode REST?",
            options: ["Có", "Không"],
          }
        );
        assertStatus(restSlowRes, 429, "POST /polls khi đang vướng slowmode phải trả 429");
        assert(
          typeof restSlowRes.data?.error === "string" &&
            restSlowRes.data.error.includes("chế độ chậm") &&
            Number.isInteger(restSlowRes.data?.retry_after_secs) &&
            restSlowRes.data.retry_after_secs >= 1 &&
            restSlowRes.data.retry_after_secs <= 5,
          "Payload HTTP 429 slowmode thiếu error tiếng Việt hoặc retry_after_secs hợp lệ",
          { responseBody: restSlowRes.data }
        );

        // User A (chủ server) được miễn trừ -> gửi 2 tin liên tiếp vẫn OK
        await sendWsTextMessage(
          userA,
          serverId,
          publicChannelId,
          "[E2E-S10] Chủ server bypass slowmode tin 1"
        );
        await sendWsTextMessage(
          userA,
          serverId,
          publicChannelId,
          "[E2E-S10] Chủ server bypass slowmode tin 2"
        );

        // Tắt slowmode về 0 -> User B gửi lại ngay lập tức OK
        const disableRes = await userA.api(
          "PATCH",
          `/api/v1/channels/${publicChannelId}`,
          { slowmode_seconds: 0 }
        );
        assertStatus(disableRes, 200, "User A tắt slowmode về 0");
        slowmodeActive = false;
        assert(
          disableRes.data?.slowmode_seconds === 0,
          "Tắt slowmode phải trả slowmode_seconds=0",
          { responseBody: disableRes.data }
        );

        await sendWsTextMessage(
          userB,
          serverId,
          publicChannelId,
          "[E2E-S10] User B gửi lại bình thường sau khi tắt slowmode"
        );
      }
    );
    if (!slowStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. CHUYỂN QUYỀN CHỦ SỞ HỮU MÁY CHỦ (TRANSFER SERVER OWNERSHIP)
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "Chuyển quyền sở hữu: chặn User B (403) & sai mật khẩu (401/403), User A chuyển cho User B đồng bộ API + WS + Audit Log, rồi User B chuyển trả lại User A",
      async () => {
        // User B không phải chủ server -> 403
        const nonOwnerRes = await userB.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userA.user.id,
            password: userB.password,
          }
        );
        assertStatus(nonOwnerRes, 403, "User B gọi transfer-ownership phải bị chặn 403");

        // User A tự chuyển cho chính mình -> 400
        const selfTransferRes = await userA.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userA.user.id,
            password: userA.password,
          }
        );
        assertStatus(selfTransferRes, 400, "Tự chuyển quyền cho chính mình phải trả 400");

        // User A truyền sai mật khẩu -> 401 hoặc 403
        const wrongPwRes = await userA.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userB.user.id,
            password: `${userA.password}_wrong_pw_check`,
          }
        );
        assertStatus(
          wrongPwRes,
          [401, 403],
          "Chuyển quyền sở hữu với mật khẩu sai phải trả 401/403"
        );

        // User A chuyển quyền cho User B bằng mật khẩu đúng
        const markBTransfer = userB.mark();
        const transferToBRes = await userA.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userB.user.id,
            password: userA.password,
          }
        );
        assertStatus(transferToBRes, 200, "User A chuyển quyền sở hữu cho User B");
        cleanupCtx.tempServerOwnerSession = userB;
        assert(
          transferToBRes.data?.server_id === serverId &&
            transferToBRes.data?.old_owner_id === userA.user.id &&
            transferToBRes.data?.new_owner_id === userB.user.id,
          "Phản hồi transfer-ownership A -> B sai hợp đồng",
          { responseBody: transferToBRes.data }
        );

        const wsSrvB = await userB.waitForEvent(
          "server_updated",
          (ev) =>
            ev.server_id === serverId && ev.server?.owner_id === userB.user.id,
          8000,
          markBTransfer
        );
        assert(
          wsSrvB.server?.owner_id === userB.user.id,
          "WS server_updated chưa cập nhật owner_id sang User B",
          { wsPayload: wsSrvB }
        );

        // Xác nhận trên GET /api/v1/servers
        const serversCheckB = await userB.api("GET", "/api/v1/servers");
        assertStatus(serversCheckB, 200, "User B GET /api/v1/servers");
        const targetSrv = serversCheckB.data?.find((s) => s.id === serverId);
        assert(
          targetSrv?.owner_id === userB.user.id,
          "GET /api/v1/servers chưa phản ánh owner_id mới là User B",
          { responseBody: targetSrv }
        );

        // User A đã mất quyền chủ server -> gọi lại transfer-ownership phải bị chặn 403
        const oldOwnerRetryRes = await userA.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userB.user.id,
            password: userA.password,
          }
        );
        assertStatus(
          oldOwnerRetryRes,
          403,
          "Chủ cũ User A gọi lại transfer-ownership phải bị chặn 403"
        );

        // Kiểm tra Audit Log server.ownership_transfer bằng quyền chủ mới của User B
        const auditRes = await userB.api(
          "GET",
          `/api/v1/servers/${serverId}/audit-logs?category=server&limit=10`
        );
        assertStatus(auditRes, 200, "Chủ mới User B GET /audit-logs?category=server");
        const transferLog = auditRes.data?.logs?.find(
          (l) => l.action_type === "server.ownership_transfer"
        );
        assert(
          transferLog &&
            transferLog.actor_id === userA.user.id &&
            transferLog.target_id === userB.user.id,
          "Thiếu bản ghi Audit Log server.ownership_transfer chính xác",
          { responseBody: auditRes.data }
        );

        // User B chuyển trả quyền chủ sở hữu lại cho User A để khôi phục trạng thái gốc
        const markATransferBack = userA.mark();
        const transferBackRes = await userB.api(
          "POST",
          `/api/v1/servers/${serverId}/transfer-ownership`,
          {
            new_owner_id: userA.user.id,
            password: userB.password,
          }
        );
        assertStatus(transferBackRes, 200, "User B chuyển trả quyền sở hữu cho User A");
        cleanupCtx.tempServerOwnerSession = userA;
        assert(
          transferBackRes.data?.old_owner_id === userB.user.id &&
            transferBackRes.data?.new_owner_id === userA.user.id,
          "Phản hồi transfer-ownership B -> A sai hợp đồng",
          { responseBody: transferBackRes.data }
        );

        await userA.waitForEvent(
          "server_updated",
          (ev) =>
            ev.server_id === serverId && ev.server?.owner_id === userA.user.id,
          8000,
          markATransferBack
        );
      }
    );
  } finally {
    if (slowmodeActive && userA?.token) {
      const ownerNow = cleanupCtx.tempServerOwnerSession || userA;
      try {
        await ownerNow.api("PATCH", `/api/v1/channels/${publicChannelId}`, {
          slowmode_seconds: 0,
        });
      } catch {}
    }
  }
}
