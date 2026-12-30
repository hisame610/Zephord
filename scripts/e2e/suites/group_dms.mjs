import crypto from "node:crypto";
import { assert, assertStatus } from "../lib/client.mjs";

/**
 * Suite 11 — Nhóm chat riêng tư (Group DMs — 2..=10 thành viên):
 *   1) Validate tên nhóm UTF-8 <= 64 ký tự / chặn ký tự điều khiển (400) & giới hạn thành viên 2..=10 (400)
 *   2) User A tạo Group DM [User A, User B] -> User B nhận WS dm_group_created & thấy trong GET /api/v1/dms
 *   3) Đổi tên nhóm -> WS dm_group_updated, chặn đổi tên DM 1-1 (400) & chặn thêm trùng thành viên (409)
 *   4) Gửi tin -> WS dm_message_created, ghim tin (POST /pins), tìm kiếm DM & lấy token LiveKit gọi nhóm
 *   5) Chặn thành viên thường đuổi trưởng nhóm (403); trưởng nhóm rời (@me) tự chuyển owner_id sang User B;
 *      thành viên cuối rời -> nhóm tự xóa sạch (truy cập lại nhận 403/404, không để lại rác DB)
 */
export async function runSuite11GroupDms({
  userA,
  userB,
  reporter,
  cleanupCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 11";

  const friendsRes = await userA.api("GET", "/api/v1/friends");
  assertStatus(friendsRes, 200, "User A GET /api/v1/friends (Suite 11)");

  const isBlocked = friendsRes.data?.blocked_users?.some(
    (b) => b.user?.id === userB.user.id
  );
  const isFriend = friendsRes.data?.friends?.some(
    (f) => f.peer?.id === userB.user.id
  );
  if (isBlocked || !isFriend) {
    reporter.warnSkip(
      SUITE,
      "Nhóm chat riêng tư (Group DMs)",
      "User A và User B chưa kết bạn (accepted) hoặc đang có quan hệ chặn — bỏ qua Suite 11 để không làm lệch trạng thái tài khoản."
    );
    return;
  }

  let groupDmId = null;

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 1. VALIDATION TÊN NHÓM & GIỚI HẠN THÀNH VIÊN (2..=10)
    // ─────────────────────────────────────────────────────────────────────────
    const valStep = await reporter.step(
      SUITE,
      "Validation Group DM: chặn tên > 64 ký tự UTF-8 (400), ký tự điều khiển (400), nhóm < 2 người (400) và > 10 người (400)",
      async () => {
        const tooLongNameRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: [userB.user.id],
          name: "Đ".repeat(65),
        });
        assertStatus(
          tooLongNameRes,
          400,
          "Tên nhóm 65 ký tự tiếng Việt phải trả HTTP 400"
        );

        const ctrlNameRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: [userB.user.id],
          name: "Nhóm\nChiến Thuật",
        });
        assertStatus(
          ctrlNameRes,
          400,
          "Tên nhóm chứa ký tự điều khiển phải trả HTTP 400"
        );

        const emptyMembersRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: [],
          name: "Nhóm Rỗng",
        });
        assertStatus(
          emptyMembersRes,
          400,
          "Tạo nhóm không có thành viên khác phải trả HTTP 400"
        );

        const onlySelfRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: [userA.user.id],
          name: "Nhóm Chỉ Mình Tôi",
        });
        assertStatus(
          onlySelfRes,
          400,
          "Tạo nhóm chỉ truyền chính mình phải trả HTTP 400"
        );

        const tenOthers = Array.from({ length: 10 }, () => crypto.randomUUID());
        const overMaxRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: tenOthers,
          name: "Nhóm Quá 10 Người",
        });
        assertStatus(
          overMaxRes,
          400,
          "Tạo nhóm > 10 thành viên (11 người) phải trả HTTP 400"
        );
      }
    );
    if (!valStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. TẠO GROUP DM & ĐỒNG BỘ WS dm_group_created + GET /api/v1/dms
    // ─────────────────────────────────────────────────────────────────────────
    const createStep = await reporter.step(
      SUITE,
      "User A tạo Group DM [User A, User B] (201) -> User B nhận WS dm_group_created & thấy nhóm trong GET /api/v1/dms",
      async () => {
        const markB = userB.mark();
        const createRes = await userA.api("POST", "/api/v1/dms/groups", {
          member_ids: [userB.user.id, userA.user.id, userB.user.id],
          name: "  Nhóm Chiến Thuật E2E 🦊  ",
        });
        assertStatus(createRes, 201, "User A POST /api/v1/dms/groups");

        const grp = createRes.data;
        assert(
          grp?.id &&
            grp.is_group === true &&
            grp.name === "Nhóm Chiến Thuật E2E 🦊" &&
            grp.owner_id === userA.user.id &&
            grp.peer === null &&
            Array.isArray(grp.members) &&
            grp.members.length === 2,
          "Phản hồi POST /api/v1/dms/groups sai hợp đồng Group DM",
          { responseBody: grp }
        );

        groupDmId = grp.id;
        cleanupCtx.groupDmIds.add(groupDmId);

        const wsCreatedB = await userB.waitForEvent(
          "dm_group_created",
          (ev) => ev.channel?.id === groupDmId,
          8000,
          markB
        );
        assert(
          wsCreatedB.channel?.is_group === true &&
            wsCreatedB.channel?.owner_id === userA.user.id &&
            wsCreatedB.channel?.name === "Nhóm Chiến Thuật E2E 🦊" &&
            Array.isArray(wsCreatedB.channel?.members) &&
            wsCreatedB.channel.members.length === 2,
          "WS dm_group_created của User B không khớp thông tin nhóm",
          { wsPayload: wsCreatedB }
        );

        const listB = await userB.api("GET", "/api/v1/dms");
        assertStatus(listB, 200, "User B GET /api/v1/dms");
        const foundGroup = listB.data?.find((c) => c.id === groupDmId);
        assert(
          foundGroup &&
            foundGroup.is_group === true &&
            foundGroup.owner_id === userA.user.id &&
            foundGroup.peer === null &&
            Array.isArray(foundGroup.members) &&
            foundGroup.members.some((m) => m.id === userA.user.id) &&
            foundGroup.members.some((m) => m.id === userB.user.id),
          "GET /api/v1/dms của User B không trả đầy đủ Group DM và danh sách members",
          { responseBody: foundGroup }
        );

        if (dmChannelId) {
          const foundDirect = listB.data?.find((c) => c.id === dmChannelId);
          assert(
            foundDirect &&
              foundDirect.is_group === false &&
              foundDirect.peer?.id === userA.user.id,
            "GET /api/v1/dms làm lệch hợp đồng tương thích ngược của kênh DM 1-1",
            { responseBody: foundDirect }
          );
        }
      }
    );
    if (!createStep.ok || !groupDmId) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. ĐỔI TÊN NHÓM -> WS dm_group_updated & EDGE CASES TRÊN DM 1-1 / TRÙNG MEMBER
    // ─────────────────────────────────────────────────────────────────────────
    const renameStep = await reporter.step(
      SUITE,
      "User A đổi tên Group DM -> User B nhận WS dm_group_updated; chặn đổi tên DM 1-1 (400) và thêm trùng thành viên (409)",
      async () => {
        if (dmChannelId) {
          const renameDirectRes = await userA.api(
            "PATCH",
            `/api/v1/dms/${dmChannelId}/group`,
            { name: "Thử đổi tên DM 1-1" }
          );
          assertStatus(
            renameDirectRes,
            400,
            "PATCH /dms/{id}/group trên kênh DM 1-1 phải trả 400"
          );
        }

        const dupMemberRes = await userA.api(
          "POST",
          `/api/v1/dms/${groupDmId}/members`,
          { user_id: userB.user.id }
        );
        assertStatus(
          dupMemberRes,
          409,
          "Thêm thành viên đã có trong nhóm phải trả HTTP 409"
        );

        const markB = userB.mark();
        const renameRes = await userA.api(
          "PATCH",
          `/api/v1/dms/${groupDmId}/group`,
          { name: "  Biệt Đội Săn Boss E2E  " }
        );
        assertStatus(renameRes, 200, "User A PATCH /api/v1/dms/{id}/group");
        assert(
          renameRes.data?.name === "Biệt Đội Săn Boss E2E",
          "PATCH /group chưa trả tên nhóm đã trim",
          { responseBody: renameRes.data }
        );

        const wsUpdB = await userB.waitForEvent(
          "dm_group_updated",
          (ev) =>
            ev.channel?.id === groupDmId &&
            ev.channel?.name === "Biệt Đội Săn Boss E2E",
          8000,
          markB
        );
        assert(
          wsUpdB.channel?.name === "Biệt Đội Săn Boss E2E",
          "WS dm_group_updated không khớp tên mới",
          { wsPayload: wsUpdB }
        );
      }
    );
    if (!renameStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 4. NHẮN TIN, GHIM TIN, TÌM KIẾM & GỌI THOẠI NHÓM LIVEKIT
    // ─────────────────────────────────────────────────────────────────────────
    const chatStep = await reporter.step(
      SUITE,
      "Group DM: gửi tin -> WS dm_message_created, ghim tin (POST /pins), tìm kiếm tin nhắn & cấp LiveKit token phòng thoại chung",
      async () => {
        const uniqueToken = `E2EGRP${Date.now()}`;
        const markMsgB = userB.mark();
        const sendRes = await userA.api(
          "POST",
          `/api/v1/dms/${groupDmId}/messages`,
          { content: `[Suite 11] Tin nhắn nhóm riêng tư ${uniqueToken}` }
        );
        assertStatus(sendRes, 201, "User A gửi tin trong Group DM");
        const msgId = sendRes.data?.id;
        assert(msgId, "Gửi tin Group DM thiếu id", { responseBody: sendRes.data });

        const wsMsgB = await userB.waitForEvent(
          "dm_message_created",
          (ev) => ev.dm_channel_id === groupDmId && ev.message?.id === msgId,
          8000,
          markMsgB
        );
        assert(
          wsMsgB.message?.content.includes(uniqueToken),
          "WS dm_message_created trong Group DM sai nội dung",
          { wsPayload: wsMsgB }
        );

        // Ghim tin nhắn trong Group DM
        const markPinB = userB.mark();
        const pinRes = await userA.api(
          "POST",
          `/api/v1/dms/${groupDmId}/pins/${msgId}`
        );
        assertStatus(pinRes, 200, "POST /api/v1/dms/{group_id}/pins/{msg_id}");
        assert(pinRes.data?.pinned_at, "Phản hồi ghim tin Group DM thiếu pinned_at", {
          responseBody: pinRes.data,
        });

        await userB.waitForEvent(
          "dm_message_pin_update",
          (ev) =>
            ev.dm_channel_id === groupDmId &&
            ev.message_id === msgId &&
            ev.is_pinned === true,
          8000,
          markPinB
        );

        const pinsListRes = await userB.api(
          "GET",
          `/api/v1/dms/${groupDmId}/pins`
        );
        assertStatus(pinsListRes, 200, "User B GET /dms/{group_id}/pins");
        assert(
          Array.isArray(pinsListRes.data) &&
            pinsListRes.data.some((m) => m.id === msgId),
          "GET /pins trong Group DM không chứa tin nhắn vừa ghim",
          { responseBody: pinsListRes.data }
        );

        // Tìm kiếm tin nhắn trong Group DM
        const searchRes = await userB.api(
          "GET",
          `/api/v1/dms/${groupDmId}/messages/search?q=${encodeURIComponent(
            uniqueToken
          )}`
        );
        assertStatus(
          searchRes,
          200,
          "User B GET /dms/{group_id}/messages/search?q="
        );
        assert(
          searchRes.data?.total >= 1 &&
            Array.isArray(searchRes.data?.items) &&
            searchRes.data.items.some((it) => it.id === msgId),
          "Tìm kiếm DM trong Group DM không tìm thấy tin vừa gửi",
          { responseBody: searchRes.data }
        );

        // Cấp LiveKit token cho cả 2 thành viên vào chung phòng thoại nhóm
        const [tokA, tokB] = await Promise.all([
          userA.api("POST", `/api/v1/dms/${groupDmId}/call/token`, {}),
          userB.api("POST", `/api/v1/dms/${groupDmId}/call/token`, {}),
        ]);
        assertStatus(tokA, 200, "User A POST /dms/{group_id}/call/token");
        assertStatus(tokB, 200, "User B POST /dms/{group_id}/call/token");
        assert(
          typeof tokA.data?.token === "string" &&
            tokA.data.token.length > 20 &&
            typeof tokB.data?.token === "string" &&
            tokA.data?.room === `dm_${groupDmId}` &&
            tokB.data?.room === tokA.data.room,
          "Token gọi thoại nhóm LiveKit không hợp lệ hoặc lệch tên phòng chung",
          { responseBody: { tokA: tokA.data, tokB: tokB.data } }
        );
      }
    );
    if (!chatStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 5. PHÂN QUYỀN KICK (403), TỰ CHUYỂN OWNER KHI RỜI & XÓA SẠCH KHI RỜI HẾT
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "User B không thể đuổi chủ nhóm User A (403); User A rời (@me) tự chuyển owner_id sang User B; User B rời cuối -> nhóm tự xóa sạch (403/404)",
      async () => {
        const kickOwnerRes = await userB.api(
          "DELETE",
          `/api/v1/dms/${groupDmId}/members/${userA.user.id}`
        );
        assertStatus(
          kickOwnerRes,
          403,
          "Thành viên thường đuổi trưởng nhóm phải bị chặn HTTP 403"
        );

        // User A rời nhóm qua @me -> owner_id tự động chuyển sang User B
        const markLeaveAOnB = userB.mark();
        const leaveARes = await userA.api(
          "DELETE",
          `/api/v1/dms/${groupDmId}/members/@me`
        );
        assertStatus(leaveARes, 200, "User A DELETE /dms/{group_id}/members/@me");
        assert(
          leaveARes.data?.user_id === userA.user.id &&
            leaveARes.data?.new_owner_id === userB.user.id &&
            leaveARes.data?.channel_deleted === false,
          "User A rời nhóm chưa tự động chuyển owner_id sang User B",
          { responseBody: leaveARes.data }
        );

        const wsRemovedOnB = await userB.waitForEvent(
          "dm_group_member_removed",
          (ev) =>
            ev.dm_channel_id === groupDmId && ev.user_id === userA.user.id,
          8000,
          markLeaveAOnB
        );
        assert(
          wsRemovedOnB.new_owner_id === userB.user.id &&
            wsRemovedOnB.removed_by === userA.user.id,
          "WS dm_group_member_removed không mang đúng new_owner_id của User B",
          { wsPayload: wsRemovedOnB }
        );

        // User A đã rời nhóm -> không thể đọc tin nhắn nhóm nữa (403)
        const exMemberReadRes = await userA.api(
          "GET",
          `/api/v1/dms/${groupDmId}/messages`
        );
        assertStatus(
          exMemberReadRes,
          403,
          "Người đã rời nhóm đọc lại tin nhắn nhóm phải bị chặn 403"
        );

        // Xác nhận trên GET /api/v1/dms của User B: owner_id đã là User B
        const listBAfter = await userB.api("GET", "/api/v1/dms");
        assertStatus(listBAfter, 200, "User B GET /api/v1/dms (sau khi A rời)");
        const grpForB = listBAfter.data?.find((c) => c.id === groupDmId);
        assert(
          grpForB?.owner_id === userB.user.id &&
            Array.isArray(grpForB?.members) &&
            grpForB.members.length === 1 &&
            grpForB.members[0]?.id === userB.user.id,
          "GET /api/v1/dms chưa cập nhật owner_id và members sau khi User A rời",
          { responseBody: grpForB }
        );

        // User B (thành viên cuối cùng) rời nhóm -> nhóm tự động xóa sạch khỏi DB
        const leaveBRes = await userB.api(
          "DELETE",
          `/api/v1/dms/${groupDmId}/members/@me`
        );
        assertStatus(
          leaveBRes,
          200,
          "User B (cuối cùng) DELETE /dms/{group_id}/members/@me"
        );
        assert(
          leaveBRes.data?.channel_deleted === true &&
            leaveBRes.data?.new_owner_id === null,
          "Thành viên cuối rời nhóm phải trả channel_deleted: true",
          { responseBody: leaveBRes.data }
        );
        cleanupCtx.groupDmIds.delete(groupDmId);

        const afterDeleteMsgs = await userB.api(
          "GET",
          `/api/v1/dms/${groupDmId}/messages`
        );
        assertStatus(
          afterDeleteMsgs,
          [403, 404],
          "Truy cập lại Group DM sau khi thành viên cuối rời phải trả 403/404"
        );

        const afterDeleteTok = await userB.api(
          "POST",
          `/api/v1/dms/${groupDmId}/call/token`,
          {}
        );
        assertStatus(
          afterDeleteTok,
          [403, 404],
          "Lấy token thoại trên Group DM đã xóa phải trả 403/404"
        );

        groupDmId = null;
      }
    );
  } finally {
    if (groupDmId) {
      for (const session of [userA, userB]) {
        if (session?.token) {
          try {
            await session.api(
              "DELETE",
              `/api/v1/dms/${groupDmId}/members/@me`
            );
          } catch {}
        }
      }
      cleanupCtx.groupDmIds.delete(groupDmId);
    }
  }
}
