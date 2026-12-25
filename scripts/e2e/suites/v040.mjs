import crypto from "node:crypto";
import { assert, assertStatus, sleep } from "../lib/client.mjs";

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

function assertAscendingMessages(messages, label) {
  for (let i = 1; i < messages.length; i++) {
    const prevTs = Date.parse(messages[i - 1].created_at);
    const currTs = Date.parse(messages[i].created_at);
    assert(
      !Number.isNaN(prevTs) && !Number.isNaN(currTs) && prevTs <= currTs,
      `${label}: thứ tự thời gian không tăng dần tại vị trí ${i - 1} -> ${i}`,
      { responseBody: [messages[i - 1], messages[i]] }
    );
  }
}

/**
 * Suite 1 — Danh mục kênh, Kéo-thả & Chống rò rỉ Kênh riêng tư
 */
export async function runSuite1CategoriesAndPrivacy({ userA, userB, reporter, cleanupCtx }) {
  const SUITE = "Suite 1";
  let serverId = null;
  let generalChannelId = null;
  let categoryId = null;
  let publicChannelId = null;
  let privateChannelId = null;

  const s1 = await reporter.step(
    SUITE,
    "Tạo server test tạm và mời User B tham gia",
    async () => {
      const serverName = `E2E-v040-${Date.now().toString(36)}`;
      const createRes = await userA.api("POST", "/api/v1/servers", { name: serverName });
      assertStatus(createRes, 201, "POST /api/v1/servers");
      assert(createRes.data?.id, "Phản hồi tạo server thiếu id", {
        httpStatus: createRes.status,
        responseBody: createRes.data,
      });

      serverId = createRes.data.id;
      cleanupCtx.tempServer = { id: serverId, name: createRes.data.name };
      generalChannelId =
        createRes.data.channels?.find((c) => c.kind === "text")?.id ?? null;

      const invRes = await userA.api("POST", `/api/v1/servers/${serverId}/invites`, {});
      assertStatus(invRes, 200, "POST /api/v1/servers/{id}/invites");
      const code = invRes.data?.code;
      assert(typeof code === "string" && code.length > 0, "Thiếu mã mời server", {
        responseBody: invRes.data,
      });

      const joinMarkA = userA.mark();
      const joinRes = await userB.api("POST", `/api/v1/invites/${code}/join`, {});
      assertStatus(joinRes, 200, "POST /api/v1/invites/{code}/join");

      await userA.waitForEvent(
        "member_joined",
        (ev) => ev.server_id === serverId && ev.member?.user_id === userB.user.id,
        8000,
        joinMarkA
      );
    }
  );
  if (!s1.ok) return null;

  const s2 = await reporter.step(
    SUITE,
    "Tạo danh mục & đổi tên danh mục đồng bộ WS tới User B",
    async () => {
      const createMarkB = userB.mark();
      const createCatRes = await userA.api(
        "POST",
        `/api/v1/servers/${serverId}/categories`,
        { name: "Danh mục E2E" }
      );
      assertStatus(createCatRes, 201, "POST /categories");
      categoryId = createCatRes.data?.id;
      assert(categoryId, "Thiếu category.id khi tạo danh mục", {
        responseBody: createCatRes.data,
      });

      const createdEv = await userB.waitForEvent(
        "category_created",
        (ev) => ev.server_id === serverId && ev.category?.id === categoryId,
        8000,
        createMarkB
      );
      assert(
        createdEv.category?.name === "Danh mục E2E",
        "WS category_created sai tên danh mục",
        { wsPayload: createdEv }
      );

      const updateMarkB = userB.mark();
      const renameRes = await userA.api(
        "PATCH",
        `/api/v1/servers/${serverId}/categories/${categoryId}`,
        { name: "Danh mục E2E Đổi Tên" }
      );
      assertStatus(renameRes, 200, "PATCH /categories/{id}");

      const updatedEv = await userB.waitForEvent(
        "category_updated",
        (ev) => ev.server_id === serverId && ev.category?.id === categoryId,
        8000,
        updateMarkB
      );
      assert(
        updatedEv.category?.name === "Danh mục E2E Đổi Tên",
        "WS category_updated không khớp tên mới",
        { wsPayload: updatedEv }
      );
    }
  );
  if (!s2.ok) return null;

  const s3 = await reporter.step(
    SUITE,
    "Tạo kênh công khai + kênh riêng tư & PUT /channels/reorder không rò rỉ UUID kênh riêng tư",
    async () => {
      const pubMarkB = userB.mark();
      const pubRes = await userA.api("POST", `/api/v1/servers/${serverId}/channels`, {
        name: "cong-khai-v040",
        kind: "text",
        category_id: categoryId,
        is_private: false,
      });
      assertStatus(pubRes, 201, "POST /channels (public)");
      publicChannelId = pubRes.data?.id;
      assert(publicChannelId, "Thiếu publicChannelId", { responseBody: pubRes.data });

      await userB.waitForEvent(
        "channel_created",
        (ev) => ev.server_id === serverId && ev.channel?.id === publicChannelId,
        8000,
        pubMarkB
      );

      const privMarkB = userB.mark();
      const privRes = await userA.api("POST", `/api/v1/servers/${serverId}/channels`, {
        name: "rieng-tu-v040",
        kind: "text",
        category_id: categoryId,
        is_private: true,
      });
      assertStatus(privRes, 201, "POST /channels (private)");
      privateChannelId = privRes.data?.id;
      assert(
        privateChannelId && privRes.data?.is_private === true,
        "Kênh riêng tư chưa bật cờ is_private=true",
        { responseBody: privRes.data }
      );

      // Xác nhận User B bị chặn VIEW_CHANNEL qua HTTP & không nhận channel_created
      const forbiddenCheck = await userB.api(
        "GET",
        `/api/v1/channels/${privateChannelId}/messages?limit=5`
      );
      assertStatus(forbiddenCheck, 403, "User B đọc kênh riêng tư phải bị chặn 403");
      await userB.assertNoEvent(
        "channel_created",
        (ev) => ev.channel?.id === privateChannelId,
        450,
        privMarkB
      );

      // Kéo-thả sắp xếp cả danh mục, kênh riêng tư và kênh công khai
      const reorderMarkB = userB.mark();
      const reorderRes = await userA.api(
        "PUT",
        `/api/v1/servers/${serverId}/channels/reorder`,
        {
          categories: [{ id: categoryId, position: 0 }],
          channels: [
            { id: privateChannelId, position: 0, category_id: categoryId },
            { id: publicChannelId, position: 1, category_id: categoryId },
          ],
        }
      );
      assertStatus(reorderRes, 200, "PUT /channels/reorder");

      const reorderEv = await userB.waitForEvent(
        "channels_reordered",
        (ev) => ev.server_id === serverId,
        8000,
        reorderMarkB
      );

      const leakedPrivate =
        reorderEv.channels?.some((ch) => ch.id === privateChannelId) ||
        JSON.stringify(reorderEv).includes(privateChannelId);
      assert(
        !leakedPrivate,
        "RÒ RỈ BẢO MẬT: WS channels_reordered gửi tới User B chứa UUID kênh riêng tư!",
        { wsPayload: reorderEv }
      );

      const seenPublic = reorderEv.channels?.find((ch) => ch.id === publicChannelId);
      assert(
        seenPublic && seenPublic.category_id === categoryId && seenPublic.position === 1,
        "WS channels_reordered thiếu hoặc sai thông tin kênh công khai của User B",
        { wsPayload: reorderEv }
      );
    }
  );
  if (!s3.ok) return null;

  await reporter.step(
    SUITE,
    "Xóa danh mục -> User B nhận category_deleted và kênh con còn nguyên (category_id === null)",
    async () => {
      const delMarkB = userB.mark();
      const delRes = await userA.api(
        "DELETE",
        `/api/v1/servers/${serverId}/categories/${categoryId}`
      );
      assertStatus(delRes, 200, "DELETE /categories/{id}");

      await userB.waitForEvent(
        "category_deleted",
        (ev) => ev.server_id === serverId && ev.category_id === categoryId,
        8000,
        delMarkB
      );

      const serversRes = await userB.api("GET", "/api/v1/servers");
      assertStatus(serversRes, 200, "User B GET /api/v1/servers");
      const targetServer = serversRes.data?.find((s) => s.id === serverId);
      assert(targetServer, "User B không thấy server test trong GET /api/v1/servers", {
        responseBody: serversRes.data,
      });

      const pubCh = targetServer.channels?.find((c) => c.id === publicChannelId);
      assert(pubCh, "Kênh con bị mất sau khi xóa danh mục", {
        responseBody: targetServer.channels,
      });
      assert(
        pubCh.category_id === null,
        `Kênh con phải chuyển về category_id === null, nhưng nhận ${pubCh.category_id}`,
        { responseBody: pubCh }
      );

      const leakedInList = targetServer.channels?.some((c) => c.id === privateChannelId);
      assert(
        !leakedInList,
        "RÒ RỈ BẢO MẬT: GET /api/v1/servers của User B lộ kênh riêng tư",
        { responseBody: targetServer.channels }
      );
    }
  );

  return {
    serverId,
    generalChannelId,
    publicChannelId,
    privateChannelId,
  };
}

/**
 * Suite 2 — Lịch sử sâu ?around= & ?after=
 */
export async function runSuite2DeepHistory({ userA, userB, reporter, serverCtx }) {
  const SUITE = "Suite 2";
  if (!serverCtx?.publicChannelId || !serverCtx?.serverId) {
    reporter.warnSkip(SUITE, "Lịch sử sâu ?around= & ?after=", "Bỏ qua do Suite 1 chưa tạo được kênh test.");
    return;
  }

  const { serverId, publicChannelId, generalChannelId, privateChannelId } = serverCtx;
  const sentMessages = [];
  let otherChannelMessageId = null;

  const seedStep = await reporter.step(
    SUITE,
    "Gửi chuỗi 15 tin nhắn đánh dấu tuần tự (nhịp nhẹ chống chạm rate-limit)",
    async () => {
      for (let i = 1; i <= 15; i++) {
        const tag = String(i).padStart(2, "0");
        const msg = await sendServerChannelMessage(
          userA,
          serverId,
          publicChannelId,
          `[E2E-v040-SEQ-${tag}] Kiểm thử phân trang lịch sử sâu`
        );
        sentMessages.push(msg);
        await sleep(75);
      }

      const otherChId = generalChannelId || privateChannelId;
      assert(otherChId, "Không tìm thấy kênh thứ 2 để tạo mẫu test IDOR");
      const otherMsg = await sendServerChannelMessage(
        userA,
        serverId,
        otherChId,
        "[E2E-v040-OTHER] Tin nhắn ở kênh khác để kiểm tra IDOR 404"
      );
      otherChannelMessageId = otherMsg.id;
    }
  );
  if (!seedStep.ok) return;

  const midMsg = sentMessages[7]; // Tin thứ 8 (index 7)

  await reporter.step(
    SUITE,
    "Truy vấn ?around=<mid_id>&limit=6 trả đúng cửa sổ bao quanh theo thời gian tăng dần",
    async () => {
      const res = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?around=${midMsg.id}&limit=6`
      );
      assertStatus(res, 200, "GET /messages?around=&limit=6");
      const list = res.data;
      assert(
        Array.isArray(list) && list.length === 6,
        `Kỳ vọng đúng 6 tin nhắn, nhận ${Array.isArray(list) ? list.length : typeof list}`,
        { responseBody: list }
      );
      assertAscendingMessages(list, "?around=");

      const expectedIds = sentMessages.slice(5, 11).map((m) => m.id);
      const actualIds = list.map((m) => m.id);
      assert(
        actualIds.includes(midMsg.id) &&
          JSON.stringify(actualIds) === JSON.stringify(expectedIds),
        `Cửa sổ ?around= lệch kỳ vọng: nhận [${actualIds.join(", ")}], kỳ vọng [${expectedIds.join(", ")}]`,
        { responseBody: list }
      );
    }
  );

  await reporter.step(
    SUITE,
    "Truy vấn ?after=<mid_id>&limit=6 trả đúng 6 tin mới hơn theo thời gian tăng dần",
    async () => {
      const res = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?after=${midMsg.id}&limit=6`
      );
      assertStatus(res, 200, "GET /messages?after=&limit=6");
      const list = res.data;
      assert(
        Array.isArray(list) && list.length === 6,
        `Kỳ vọng đúng 6 tin nhắn sau mid_id, nhận ${Array.isArray(list) ? list.length : typeof list}`,
        { responseBody: list }
      );
      assertAscendingMessages(list, "?after=");

      const expectedIds = sentMessages.slice(8, 14).map((m) => m.id);
      const actualIds = list.map((m) => m.id);
      assert(
        !actualIds.includes(midMsg.id) &&
          JSON.stringify(actualIds) === JSON.stringify(expectedIds),
        `Cửa sổ ?after= lệch kỳ vọng: nhận [${actualIds.join(", ")}], kỳ vọng [${expectedIds.join(", ")}]`,
        { responseBody: list }
      );
    }
  );

  await reporter.step(
    SUITE,
    "Truyền đồng thời 2 cursor (around+after / before+around) bị chặn HTTP 400",
    async () => {
      const res1 = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?around=${midMsg.id}&after=${midMsg.id}&limit=6`
      );
      assertStatus(res1, 400, "GET /messages?around=&after=");

      const res2 = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?before=${encodeURIComponent(
          midMsg.created_at
        )}&around=${midMsg.id}&limit=6`
      );
      assertStatus(res2, 400, "GET /messages?before=&around=");
    }
  );

  await reporter.step(
    SUITE,
    "Chống IDOR: truyền around/after bằng ID tin nhắn của kênh khác trả HTTP 404",
    async () => {
      const aroundIdor = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?around=${otherChannelMessageId}&limit=6`
      );
      assertStatus(aroundIdor, 404, "GET /messages?around=<other_channel_msg_id>");

      const afterIdor = await userB.api(
        "GET",
        `/api/v1/channels/${publicChannelId}/messages?after=${otherChannelMessageId}&limit=6`
      );
      assertStatus(afterIdor, 404, "GET /messages?after=<other_channel_msg_id>");
    }
  );
}

/**
 * Mở / kiểm tra điều kiện kết bạn cho kênh DM giữa User A & User B
 */
export async function resolveSharedDmChannel({ userA, userB, reporter, cleanupCtx }) {
  const friendsRes = await userA.api("GET", "/api/v1/friends");
  assertStatus(friendsRes, 200, "GET /api/v1/friends");

  const isBlocked = friendsRes.data?.blocked_users?.some(
    (b) => b.user?.id === userB.user.id
  );
  if (isBlocked) {
    const reason =
      "User A đang chặn User B — bỏ qua kịch bản DM để không làm sai lệch trạng thái tài khoản.";
    reporter.warnSkip("Suite 3", "Mở/lấy kênh DM", reason);
    reporter.warnSkip("Suite 4", "Lịch sử cuộc gọi DM & Chống ghi trùng", reason);
    return null;
  }

  const isFriend = friendsRes.data?.friends?.some(
    (f) => f.peer?.id === userB.user.id
  );
  if (!isFriend && process.env.E2E_ALLOW_NON_FRIEND_DM !== "1") {
    const reason =
      "User A và User B chưa kết bạn — bỏ qua kịch bản DM theo thiết kế (hãy kết bạn giữa 2 nick test để kiểm thử đầy đủ Suite 3 & Suite 4).";
    reporter.warnSkip("Suite 3", "Ghim tin nhắn DM & Đồng bộ WS", reason);
    reporter.warnSkip("Suite 4", "Lịch sử cuộc gọi DM & Chống ghi trùng", reason);
    return null;
  }

  const dmRes = await userA.api("POST", "/api/v1/dms", {
    target_user_id: userB.user.id,
  });
  if (dmRes.status === 403) {
    const reason = `Không thể mở DM giữa User A và User B (HTTP 403: ${
      dmRes.data?.error || dmRes.rawText
    }).`;
    reporter.warnSkip("Suite 3", "Ghim tin nhắn DM & Đồng bộ WS", reason);
    reporter.warnSkip("Suite 4", "Lịch sử cuộc gọi DM & Chống ghi trùng", reason);
    return null;
  }
  assertStatus(dmRes, 200, "POST /api/v1/dms");
  assert(dmRes.data?.id, "POST /api/v1/dms thiếu id kênh DM", {
    responseBody: dmRes.data,
  });

  cleanupCtx.dmChannelId = dmRes.data.id;
  return dmRes.data.id;
}

/**
 * Suite 3 — Ghim tin nhắn DM & Đồng bộ WS
 */
export async function runSuite3DmPins({ userA, userB, reporter, cleanupCtx, dmChannelId }) {
  const SUITE = "Suite 3";
  if (!dmChannelId) return;

  let testMsgId = null;

  const sendStep = await reporter.step(
    SUITE,
    "Gửi tin nhắn test trong DM & đồng bộ WS dm_message_created",
    async () => {
      const markB = userB.mark();
      const sendRes = await userA.api(
        "POST",
        `/api/v1/dms/${dmChannelId}/messages`,
        { content: `[E2E v0.4.0] Kiểm thử ghim DM (${Date.now()})` }
      );
      assertStatus(sendRes, 201, "POST /api/v1/dms/{id}/messages");
      testMsgId = sendRes.data?.id;
      assert(testMsgId, "Phản hồi gửi tin DM thiếu id", { responseBody: sendRes.data });
      cleanupCtx.userADmMessageIds.add(testMsgId);

      await userB.waitForEvent(
        "dm_message_created",
        (ev) => ev.dm_channel_id === dmChannelId && ev.message?.id === testMsgId,
        8000,
        markB
      );
    }
  );
  if (!sendStep.ok) return;

  await reporter.step(
    SUITE,
    "Ghim tin DM -> User B nhận WS dm_message_pin_update (is_pinned: true) & có trong GET /pins",
    async () => {
      const pinMarkB = userB.mark();
      const pinRes = await userA.api(
        "POST",
        `/api/v1/dms/${dmChannelId}/pins/${testMsgId}`
      );
      assertStatus(pinRes, 200, "POST /api/v1/dms/{id}/pins/{msg_id}");
      assert(pinRes.data?.pinned_at, "Tin DM sau khi ghim thiếu pinned_at", {
        responseBody: pinRes.data,
      });

      const wsEv = await userB.waitForEvent(
        "dm_message_pin_update",
        (ev) => ev.dm_channel_id === dmChannelId && ev.message_id === testMsgId,
        8000,
        pinMarkB
      );
      assert(
        wsEv.is_pinned === true && wsEv.pinned_by === userA.user.id,
        "WS dm_message_pin_update khi ghim không khớp hợp đồng (is_pinned: true)",
        { wsPayload: wsEv }
      );

      const listPins = await userB.api("GET", `/api/v1/dms/${dmChannelId}/pins`);
      assertStatus(listPins, 200, "GET /api/v1/dms/{id}/pins");
      assert(
        Array.isArray(listPins.data) && listPins.data.some((m) => m.id === testMsgId),
        "GET /api/v1/dms/{id}/pins không chứa tin nhắn vừa ghim",
        { responseBody: listPins.data }
      );
    }
  );

  await reporter.step(
    SUITE,
    "Bỏ ghim tin DM -> User B nhận WS dm_message_pin_update (is_pinned: false) & xóa sạch tin test",
    async () => {
      const unpinMarkB = userB.mark();
      const unpinRes = await userA.api(
        "DELETE",
        `/api/v1/dms/${dmChannelId}/pins/${testMsgId}`
      );
      assertStatus(unpinRes, 200, "DELETE /api/v1/dms/{id}/pins/{msg_id}");

      const wsEv = await userB.waitForEvent(
        "dm_message_pin_update",
        (ev) => ev.dm_channel_id === dmChannelId && ev.message_id === testMsgId,
        8000,
        unpinMarkB
      );
      assert(
        wsEv.is_pinned === false && wsEv.pinned_at === null,
        "WS dm_message_pin_update khi bỏ ghim không khớp hợp đồng (is_pinned: false)",
        { wsPayload: wsEv }
      );

      const listPins = await userB.api("GET", `/api/v1/dms/${dmChannelId}/pins`);
      assertStatus(listPins, 200, "GET /api/v1/dms/{id}/pins (sau bỏ ghim)");
      assert(
        Array.isArray(listPins.data) && !listPins.data.some((m) => m.id === testMsgId),
        "Tin nhắn vẫn còn nằm trong GET /pins sau khi đã bỏ ghim",
        { responseBody: listPins.data }
      );

      const delMarkB = userB.mark();
      const delRes = await userA.api(
        "DELETE",
        `/api/v1/dms/${dmChannelId}/messages/${testMsgId}`
      );
      assertStatus(delRes, 204, "DELETE /api/v1/dms/{id}/messages/{msg_id}");
      cleanupCtx.userADmMessageIds.delete(testMsgId);

      await userB.waitForEvent(
        "dm_message_deleted",
        (ev) => ev.dm_channel_id === dmChannelId && ev.message_id === testMsgId,
        8000,
        delMarkB
      );
    }
  );
}

/**
 * Suite 4 — Lịch sử cuộc gọi DM & Chống ghi trùng
 */
export async function runSuite4DmCallHistory({
  userA,
  userB,
  reporter,
  cleanupCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 4";
  if (!dmChannelId) return;

  const stateRes = await userA.api("GET", `/api/v1/dms/${dmChannelId}/call/state`);
  assertStatus(stateRes, 200, "GET /api/v1/dms/{id}/call/state");
  if (stateRes.data?.active_call) {
    reporter.warnSkip(
      SUITE,
      "Lịch sử cuộc gọi DM & Chống ghi trùng",
      "Đang có cuộc gọi DM thực tế giữa User A và User B — bỏ qua để không ngắt cuộc gọi."
    );
    return;
  }

  let declinedCallMsgId = null;
  let missedCallMsgId = null;
  let crossRaceCallMsgId = null;

  const s1 = await reporter.step(
    SUITE,
    "Nhánh Từ chối (decline song song Promise.all) -> sinh đúng 1 thẻ call (status=declined, duration_secs=0)",
    async () => {
      const markB = userB.mark();
      cleanupCtx.hasPendingDmCall = true;
      const startRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/start`);
      assertStatus(startRes, 200, "POST /call/start (decline case)");
      const callId = startRes.data?.call_id;
      assert(callId, "Thiếu call_id khi bắt đầu cuộc gọi", { responseBody: startRes.data });

      await userB.waitForEvent(
        "dm_call_incoming",
        (ev) => ev.dm_channel_id === dmChannelId && ev.call_id === callId,
        8000,
        markB
      );

      const [dec1, dec2] = await Promise.all([
        userB.api("POST", `/api/v1/dms/${dmChannelId}/call/decline`),
        userB.api("POST", `/api/v1/dms/${dmChannelId}/call/decline`),
      ]);
      cleanupCtx.hasPendingDmCall = false;
      assertStatus(dec1, 204, "POST /call/decline #1");
      assertStatus(dec2, 204, "POST /call/decline #2");

      const callMsgEv = await userB.waitForEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId && ev.message?.message_type === "call",
        8000,
        markB
      );
      const msg = callMsgEv.message;
      declinedCallMsgId = msg.id;
      cleanupCtx.userADmMessageIds.add(declinedCallMsgId);

      assert(
        msg.call_metadata?.status === "declined" &&
          msg.call_metadata?.duration_secs === 0 &&
          msg.call_metadata?.caller_id === userA.user.id,
        "call_metadata của cuộc gọi bị từ chối không đúng hợp đồng",
        { wsPayload: callMsgEv }
      );

      // Chứng minh không sinh thẻ call thứ 2
      await userB.assertNoEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId &&
          ev.message?.message_type === "call" &&
          ev.message?.id !== declinedCallMsgId,
        650,
        markB
      );
    }
  );
  if (!s1.ok) return;

  const s2 = await reporter.step(
    SUITE,
    "Nhánh Nhỡ (end khi đang ringing + race song song 2 bên) -> sinh đúng 1 thẻ call (status=missed, duration_secs=0)",
    async () => {
      const markB = userB.mark();
      cleanupCtx.hasPendingDmCall = true;
      const startRes = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/start`);
      assertStatus(startRes, 200, "POST /call/start (missed case)");
      const callId = startRes.data?.call_id;

      await userB.waitForEvent(
        "dm_call_incoming",
        (ev) => ev.dm_channel_id === dmChannelId && ev.call_id === callId,
        8000,
        markB
      );

      const [endA, endB] = await Promise.all([
        userA.api("POST", `/api/v1/dms/${dmChannelId}/call/end`),
        userB.api("POST", `/api/v1/dms/${dmChannelId}/call/end`),
      ]);
      cleanupCtx.hasPendingDmCall = false;
      assertStatus(endA, 204, "User A POST /call/end");
      assertStatus(endB, 204, "User B POST /call/end");

      const callMsgEv = await userB.waitForEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId &&
          ev.message?.message_type === "call" &&
          ev.message?.id !== declinedCallMsgId,
        8000,
        markB
      );
      const msg = callMsgEv.message;
      missedCallMsgId = msg.id;
      cleanupCtx.userADmMessageIds.add(missedCallMsgId);

      assert(
        msg.call_metadata?.status === "missed" &&
          msg.call_metadata?.duration_secs === 0 &&
          msg.call_metadata?.caller_id === userA.user.id,
        "call_metadata của cuộc gọi nhỡ không đúng hợp đồng",
        { wsPayload: callMsgEv }
      );

      await userB.assertNoEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId &&
          ev.message?.message_type === "call" &&
          ev.message?.id !== missedCallMsgId,
        650,
        markB
      );

      // Bắn chéo song song decline (User B) + end (User A) để khóa chặt race condition chéo nhánh
      const raceMarkB = userB.mark();
      cleanupCtx.hasPendingDmCall = true;
      const startRace = await userA.api("POST", `/api/v1/dms/${dmChannelId}/call/start`);
      assertStatus(startRace, 200, "POST /call/start (cross-race)");
      await userB.waitForEvent(
        "dm_call_incoming",
        (ev) =>
          ev.dm_channel_id === dmChannelId && ev.call_id === startRace.data?.call_id,
        8000,
        raceMarkB
      );

      const [rDec, rEnd] = await Promise.all([
        userB.api("POST", `/api/v1/dms/${dmChannelId}/call/decline`),
        userA.api("POST", `/api/v1/dms/${dmChannelId}/call/end`),
      ]);
      cleanupCtx.hasPendingDmCall = false;
      assertStatus(rDec, 204, "Race POST /call/decline");
      assertStatus(rEnd, 204, "Race POST /call/end");

      const raceEv = await userB.waitForEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId &&
          ev.message?.message_type === "call" &&
          ev.message?.id !== declinedCallMsgId &&
          ev.message?.id !== missedCallMsgId,
        8000,
        raceMarkB
      );
      crossRaceCallMsgId = raceEv.message.id;
      cleanupCtx.userADmMessageIds.add(crossRaceCallMsgId);
      assert(
        ["declined", "missed"].includes(raceEv.message.call_metadata?.status) &&
          raceEv.message.call_metadata?.duration_secs === 0,
        "Thẻ call khi race decline/end sai hợp đồng",
        { wsPayload: raceEv }
      );
      await userB.assertNoEvent(
        "dm_message_created",
        (ev) =>
          ev.dm_channel_id === dmChannelId &&
          ev.message?.message_type === "call" &&
          ev.message?.id !== crossRaceCallMsgId,
        650,
        raceMarkB
      );
    }
  );
  if (!s2.ok) return;

  await reporter.step(
    SUITE,
    "Chặn PATCH sửa (400), chặn POST /pins (400) trên thẻ cuộc gọi & ẩn khỏi tìm kiếm author_id",
    async () => {
      const editCallRes = await userA.api(
        "PATCH",
        `/api/v1/dms/${dmChannelId}/messages/${declinedCallMsgId}`,
        { content: "Thử sửa thẻ cuộc gọi" }
      );
      assertStatus(editCallRes, 400, "PATCH sửa thẻ cuộc gọi phải trả 400");

      const pinCallRes = await userA.api(
        "POST",
        `/api/v1/dms/${dmChannelId}/pins/${declinedCallMsgId}`
      );
      assertStatus(pinCallRes, 400, "POST ghim thẻ cuộc gọi phải trả 400");

      // Gửi 1 tin văn bản thường của User A để đối chứng tìm kiếm theo author_id
      const textRes = await userA.api(
        "POST",
        `/api/v1/dms/${dmChannelId}/messages`,
        { content: `[E2E v0.4.0] Đối chứng search DM author_id (${Date.now()})` }
      );
      assertStatus(textRes, 201, "POST tin thường đối chứng search");
      const textMsgId = textRes.data?.id;
      cleanupCtx.userADmMessageIds.add(textMsgId);

      const searchRes = await userA.api(
        "GET",
        `/api/v1/dms/${dmChannelId}/messages/search?author_id=${userA.user.id}&limit=25`
      );
      assertStatus(searchRes, 200, "GET /api/v1/dms/{id}/messages/search?author_id=");

      const items = searchRes.data?.items;
      assert(Array.isArray(items), "Phản hồi search DM thiếu mảng items", {
        responseBody: searchRes.data,
      });
      assert(
        items.some((it) => it.id === textMsgId),
        "Tìm kiếm theo author_id không trả về tin văn bản thường của User A",
        { responseBody: searchRes.data }
      );

      const leakedCallCard = items.find(
        (it) =>
          it.message_type === "call" ||
          it.id === declinedCallMsgId ||
          it.id === missedCallMsgId ||
          it.id === crossRaceCallMsgId
      );
      assert(
        !leakedCallCard,
        "GET /dms/{id}/messages/search?author_id= vẫn trả về thẻ cuộc gọi trống",
        { responseBody: leakedCallCard }
      );
    }
  );
}

/**
 * Suite 5 — Cập nhật nhanh Trạng thái (online/idle/dnd/offline + custom_status_text)
 */
export async function runSuite5QuickStatus({ userA, userB, reporter, cleanupCtx }) {
  const SUITE = "Suite 5";

  const snapStep = await reporter.step(
    SUITE,
    "Lưu trạng thái gốc của User A, đổi sang dnd + custom_status_text & xác nhận đồng bộ",
    async () => {
      const meRes = await userA.api("GET", "/api/v1/auth/me");
      assertStatus(meRes, 200, "GET /api/v1/auth/me");

      cleanupCtx.originalUserAStatus = {
        status: meRes.data.status || "online",
        custom_status_text: meRes.data.custom_status_text ?? "",
        custom_status_emoji: meRes.data.custom_status_emoji ?? "",
        custom_status_expires_at: meRes.data.custom_status_expires_at ?? null,
      };
      cleanupCtx.needRestoreUserAStatus = true;

      const customText = "E2E v0.4.0 kiểm thử trạng thái nhanh";
      const markB = userB.mark();
      const updateRes = await userA.api("PATCH", "/api/v1/users/me", {
        status: "dnd",
        custom_status_text: customText,
      });
      assertStatus(updateRes, 200, "PATCH /api/v1/users/me (dnd)");
      assert(
        updateRes.data?.status === "dnd" &&
          updateRes.data?.custom_status_text === customText,
        "Phản hồi PATCH /api/v1/users/me không khớp dnd + custom_status_text",
        { responseBody: updateRes.data }
      );

      // User B cùng chung server test tạm với User A nên bắt buộc nhận WS user_profile_updated
      const wsEv = await userB.waitForEvent(
        "user_profile_updated",
        (ev) =>
          ev.user_id === userA.user.id &&
          ev.status === "dnd" &&
          ev.custom_status_text === customText,
        8000,
        markB
      );
      assert(wsEv.status === "dnd", "WS user_profile_updated sai status", {
        wsPayload: wsEv,
      });

      const profileRes = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(profileRes, 200, "User B GET /api/v1/users/{userA}/profile");
      assert(
        profileRes.data?.status === "dnd" &&
          profileRes.data?.custom_status_text === customText,
        "User B xem profile User A không thấy status=dnd hoặc custom_status_text mới",
        { responseBody: profileRes.data }
      );

      // Kiểm chứng thêm chế độ ẩn (offline) vẫn hợp lệ khi đang mở WS
      const invRes = await userA.api("PATCH", "/api/v1/users/me", {
        status: "offline",
      });
      assertStatus(invRes, 200, "PATCH /api/v1/users/me (offline)");
      const invProfile = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(invProfile, 200, "User B GET profile khi User A ẩn (offline)");
      assert(
        invProfile.data?.status === "offline",
        `Khi User A chọn offline (ẩn), User B phải thấy offline nhưng lại thấy ${invProfile.data?.status}`,
        { responseBody: invProfile.data }
      );
    }
  );
  if (!snapStep.ok) return;

  await reporter.step(
    SUITE,
    "Khôi phục nguyên vẹn trạng thái gốc của User A & xác nhận qua API",
    async () => {
      const orig = cleanupCtx.originalUserAStatus;
      const markB = userB.mark();
      const restoreRes = await userA.api("PATCH", "/api/v1/users/me", orig);
      assertStatus(restoreRes, 200, "PATCH /api/v1/users/me (khôi phục gốc)");
      assert(
        restoreRes.data?.status === orig.status &&
          restoreRes.data?.custom_status_text === orig.custom_status_text,
        "Trạng thái của User A sau khi khôi phục chưa khớp bản gốc",
        { responseBody: restoreRes.data }
      );

      await userB.waitForEvent(
        "user_profile_updated",
        (ev) =>
          ev.user_id === userA.user.id &&
          ev.status === orig.status &&
          ev.custom_status_text === orig.custom_status_text,
        8000,
        markB
      );
      cleanupCtx.needRestoreUserAStatus = false;
    }
  );
}
