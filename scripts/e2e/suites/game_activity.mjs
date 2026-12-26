import { assert, assertStatus, sleep } from "../lib/client.mjs";

/**
 * Suite 8 — Game Activity (Trạng thái đang chơi game trên RAM WsHub, ẩn khi offline/block & dọn sạch khi thoát WS)
 */
export async function runSuite8GameActivity({
  userA,
  userB,
  reporter,
  cleanupCtx,
  serverCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 8";
  if (!serverCtx?.serverId) {
    reporter.warnSkip(
      SUITE,
      "Game Activity (WS + HTTP hydration + Privacy)",
      "Bỏ qua do Suite 1 chưa tạo được server chung giữa User A và User B."
    );
    return;
  }

  const { serverId } = serverCtx;
  let firstStartedAt = null;

  const prepStep = await reporter.step(
    SUITE,
    "Chuẩn bị trạng thái online cho User A & chặn tên game vượt quá 64 ký tự UTF-8",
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
      cleanupCtx.needClearUserAActivity = true;

      if (meRes.data.status === "offline") {
        const markB = userB.mark();
        const onRes = await userA.api("PATCH", "/api/v1/users/me", {
          status: "online",
        });
        assertStatus(onRes, 200, "PATCH /api/v1/users/me (online)");
        await userB.waitForEvent(
          "user_profile_updated",
          (ev) => ev.user_id === userA.user.id && ev.status === "online",
          8000,
          markB
        );
      }

      const errMarkA = userA.mark();
      const errMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "Đ".repeat(65),
      });

      const errEv = await userA.waitForEvent(
        "error",
        (ev) => typeof ev.message === "string" && ev.message.includes("64 ký tự"),
        8000,
        errMarkA
      );
      assert(
        errEv.message === "Tên trò chơi không được vượt quá 64 ký tự.",
        `Thông báo lỗi giới hạn 64 ký tự không khớp: ${errEv.message}`,
        { wsPayload: errEv }
      );

      await userB.assertNoEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id,
        450,
        errMarkB
      );
    }
  );
  if (!prepStep.ok) return;

  const setAndDedupStep = await reporter.step(
    SUITE,
    "Gửi update_activity (lọc ký tự điều khiển), hydrate qua Profile/Members/DMs, giữ nguyên started_at khi gửi trùng & đổi mới khi đổi game",
    async () => {
      const markA = userA.mark();
      const markB = userB.mark();

      userA.sendWs({
        type: "update_activity",
        name: "  Liên Minh\u0007 Huyền Thoại\n  ",
      });

      const [evA, evB] = await Promise.all([
        userA.waitForEvent(
          "user_activity_updated",
          (ev) => ev.user_id === userA.user.id,
          8000,
          markA
        ),
        userB.waitForEvent(
          "user_activity_updated",
          (ev) => ev.user_id === userA.user.id,
          8000,
          markB
        ),
      ]);

      assert(
        evB.activity?.name === "Liên Minh Huyền Thoại" &&
          typeof evB.activity?.started_at === "string" &&
          !Number.isNaN(Date.parse(evB.activity.started_at)) &&
          evA.activity?.started_at === evB.activity?.started_at,
        "WS user_activity_updated không làm sạch tên hoặc thiếu started_at hợp lệ",
        { wsPayload: { evA, evB } }
      );
      firstStartedAt = evB.activity.started_at;

      const [profileRes, membersRes] = await Promise.all([
        userB.api("GET", `/api/v1/users/${userA.user.id}/profile`),
        userB.api("GET", `/api/v1/servers/${serverId}/members`),
      ]);
      assertStatus(profileRes, 200, "User B GET /api/v1/users/{userA}/profile");
      assertStatus(membersRes, 200, "User B GET /api/v1/servers/{id}/members");

      assert(
        profileRes.data?.activity?.name === "Liên Minh Huyền Thoại" &&
          profileRes.data?.activity?.started_at === firstStartedAt,
        "GET /users/{id}/profile chưa hydrate đúng activity",
        { responseBody: profileRes.data }
      );

      const memberA = membersRes.data?.find((m) => m.user_id === userA.user.id);
      assert(
        memberA?.activity?.name === "Liên Minh Huyền Thoại" &&
          memberA?.activity?.started_at === firstStartedAt,
        "GET /servers/{id}/members chưa hydrate đúng activity cho User A",
        { responseBody: memberA }
      );

      if (dmChannelId) {
        const dmsRes = await userB.api("GET", "/api/v1/dms");
        assertStatus(dmsRes, 200, "User B GET /api/v1/dms");
        const dmItem = dmsRes.data?.find((d) => d.id === dmChannelId);
        assert(
          dmItem?.peer?.activity?.name === "Liên Minh Huyền Thoại",
          "GET /api/v1/dms chưa hydrate đúng peer.activity",
          { responseBody: dmItem }
        );
      }

      // Gửi lặp cùng tên game -> không broadcast thừa và giữ nguyên started_at
      const dupMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "Liên Minh Huyền Thoại",
      });
      await userB.assertNoEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id,
        650,
        dupMarkB
      );

      const dupProfile = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(dupProfile, 200, "GET /profile sau khi gửi trùng tên game");
      assert(
        dupProfile.data?.activity?.started_at === firstStartedAt,
        "started_at bị thay đổi khi gửi lặp cùng tên game",
        { responseBody: dupProfile.data }
      );

      // Đổi sang game khác -> broadcast tên mới + started_at mới
      const switchMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "Valorant",
      });
      const switchEv = await userB.waitForEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id && ev.activity?.name === "Valorant",
        8000,
        switchMarkB
      );
      assert(
        Date.parse(switchEv.activity.started_at) >= Date.parse(firstStartedAt) &&
          switchEv.activity.started_at !== firstStartedAt,
        "Đổi game mới nhưng started_at không được cập nhật",
        { wsPayload: switchEv }
      );
    }
  );
  if (!setAndDedupStep.ok) return;

  const invisibleStep = await reporter.step(
    SUITE,
    "Chế độ Ẩn (offline): thu hồi hiển thị activity với người khác, không rò rỉ khi đổi game lúc ẩn & đồng bộ lại khi hiện online",
    async () => {
      // Đảm bảo qua cửa sổ cooldown 1.5s trước các lần cập nhật kế tiếp
      await sleep(1550);

      const hideMarkB = userB.mark();
      const hideRes = await userA.api("PATCH", "/api/v1/users/me", {
        status: "offline",
      });
      assertStatus(hideRes, 200, "PATCH /api/v1/users/me (offline)");

      const hiddenEv = await userB.waitForEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id && ev.activity === null,
        8000,
        hideMarkB
      );
      assert(hiddenEv.activity === null, "Chuyển sang offline phải phát activity=null", {
        wsPayload: hiddenEv,
      });

      const [invProfile, invMembers] = await Promise.all([
        userB.api("GET", `/api/v1/users/${userA.user.id}/profile`),
        userB.api("GET", `/api/v1/servers/${serverId}/members`),
      ]);
      assertStatus(invProfile, 200, "User B GET /profile khi User A offline");
      assertStatus(invMembers, 200, "User B GET /members khi User A offline");
      assert(
        invProfile.data?.status === "offline" && invProfile.data?.activity === null,
        "Profile của User A khi offline vẫn lộ activity",
        { responseBody: invProfile.data }
      );
      const memberA = invMembers.data?.find((m) => m.user_id === userA.user.id);
      assert(
        memberA?.status === "offline" && memberA?.activity === null,
        "Danh sách thành viên server khi User A offline vẫn lộ activity",
        { responseBody: memberA }
      );

      // Đổi game trong lúc đang ẩn -> chính User A nhận được, User B tuyệt đối không nhận
      const stealthMarkA = userA.mark();
      const stealthMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "Black Myth: Wukong",
      });

      const selfEv = await userA.waitForEvent(
        "user_activity_updated",
        (ev) =>
          ev.user_id === userA.user.id &&
          ev.activity?.name === "Black Myth: Wukong",
        8000,
        stealthMarkA
      );
      assert(selfEv.activity?.name === "Black Myth: Wukong", "User A không nhận self sync");

      await userB.assertNoEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id,
        650,
        stealthMarkB
      );

      // Chuyển lại sang online -> User B lập tức nhận activity hiện tại trên WsHub
      const showMarkB = userB.mark();
      const showRes = await userA.api("PATCH", "/api/v1/users/me", {
        status: "online",
      });
      assertStatus(showRes, 200, "PATCH /api/v1/users/me (online trở lại)");

      const shownEv = await userB.waitForEvent(
        "user_activity_updated",
        (ev) =>
          ev.user_id === userA.user.id &&
          ev.activity?.name === "Black Myth: Wukong",
        8000,
        showMarkB
      );
      assert(
        shownEv.activity?.name === "Black Myth: Wukong",
        "Khi User A hiện online trở lại, User B chưa nhận đúng game đang chơi",
        { wsPayload: shownEv }
      );
    }
  );
  if (!invisibleStep.ok) return;

  // Kiểm tra điều kiện quan hệ trước khi test block_user để bảo toàn nguyên trạng tài khoản test
  const [friendsA, friendsB] = await Promise.all([
    userA.api("GET", "/api/v1/friends"),
    userB.api("GET", "/api/v1/friends"),
  ]);
  assertStatus(friendsA, 200, "User A GET /api/v1/friends");
  assertStatus(friendsB, 200, "User B GET /api/v1/friends");

  const preBlockedByA = friendsA.data?.blocked_users?.some(
    (b) => b.user?.id === userB.user.id
  );
  const preBlockedByB = friendsB.data?.blocked_users?.some(
    (b) => b.user?.id === userA.user.id
  );
  const wasFriend = friendsA.data?.friends?.some(
    (f) => f.peer?.id === userB.user.id
  );
  const hasPendingReq =
    friendsA.data?.incoming_requests?.some((r) => r.peer?.id === userB.user.id) ||
    friendsA.data?.outgoing_requests?.some((r) => r.peer?.id === userB.user.id);

  if (preBlockedByA || preBlockedByB || hasPendingReq) {
    reporter.warnSkip(
      SUITE,
      "Chặn người dùng (user_blocks) ẩn hoàn toàn activity",
      "Giữa User A và User B đang có trạng thái chặn hoặc lời mời kết bạn treo sẵn — bỏ qua để không làm lệch dữ liệu tài khoản."
    );
  } else {
    await reporter.step(
      SUITE,
      "Chặn người dùng (user_blocks): thu hồi ngay activity qua WS, ẩn trên Profile/Members/DMs & khôi phục quan hệ bạn bè",
      async () => {
        await sleep(1550);
        const blockMarkB = userB.mark();
        cleanupCtx.needUnblockUserB = true;
        if (wasFriend) {
          cleanupCtx.needRestoreFriendshipWithB = true;
        }

        const blockRes = await userA.api(
          "POST",
          `/api/v1/users/${userB.user.id}/block`
        );
        assertStatus(blockRes, 200, "User A POST /api/v1/users/{userB}/block");

        await userB.waitForEvent(
          "user_activity_updated",
          (ev) => ev.user_id === userA.user.id && ev.activity === null,
          8000,
          blockMarkB
        );

        const [bProfile, bMembers] = await Promise.all([
          userB.api("GET", `/api/v1/users/${userA.user.id}/profile`),
          userB.api("GET", `/api/v1/servers/${serverId}/members`),
        ]);
        assertStatus(bProfile, 200, "Blocked User B GET /profile");
        assertStatus(bMembers, 200, "Blocked User B GET /servers/{id}/members");
        assert(
          bProfile.data?.activity === null,
          "Người bị chặn vẫn xem được activity qua GET /profile",
          { responseBody: bProfile.data }
        );
        const memberA = bMembers.data?.find((m) => m.user_id === userA.user.id);
        assert(
          memberA?.activity === null,
          "Người bị chặn cùng server vẫn xem được activity qua GET /servers/{id}/members",
          { responseBody: memberA }
        );

        if (dmChannelId) {
          const bDms = await userB.api("GET", "/api/v1/dms");
          assertStatus(bDms, 200, "Blocked User B GET /api/v1/dms");
          const dmItem = bDms.data?.find((d) => d.id === dmChannelId);
          assert(
            !dmItem || dmItem.peer?.activity === null,
            "Người bị chặn vẫn xem được activity qua GET /api/v1/dms",
            { responseBody: dmItem }
          );
        }

        // Cập nhật game mới khi đang chặn -> không phát WS sang người bị chặn
        const blockedUpdateMarkB = userB.mark();
        userA.sendWs({
          type: "update_activity",
          name: "Elden Ring",
        });
        await userB.assertNoEvent(
          "user_activity_updated",
          (ev) => ev.user_id === userA.user.id,
          650,
          blockedUpdateMarkB
        );

        // Gỡ chặn & khôi phục kết bạn như ban đầu
        const unblockRes = await userA.api(
          "DELETE",
          `/api/v1/users/${userB.user.id}/block`
        );
        assertStatus(unblockRes, 204, "User A DELETE /api/v1/users/{userB}/block");
        cleanupCtx.needUnblockUserB = false;

        if (wasFriend) {
          const reqRes = await userA.api("POST", "/api/v1/friends/requests", {
            target_user_id: userB.user.id,
          });
          assertStatus(reqRes, [200, 201], "User A gửi lại lời mời kết bạn khôi phục");
          if (reqRes.status === 201 && reqRes.data?.id) {
            const accRes = await userB.api(
              "POST",
              `/api/v1/friends/requests/${reqRes.data.id}/accept`
            );
            assertStatus(accRes, 200, "User B chấp nhận lại kết bạn khôi phục");
          }
          cleanupCtx.needRestoreFriendshipWithB = false;
        }
      }
    );
  }

  await reporter.step(
    SUITE,
    "Xóa activity bằng chuỗi rỗng, tự động dọn RAM khi đóng kết nối WS cuối cùng & khôi phục trạng thái gốc",
    async () => {
      await sleep(1550);
      const clearMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "   ",
      });

      await userB.waitForEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id && ev.activity === null,
        8000,
        clearMarkB
      );

      const clearedProfile = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(clearedProfile, 200, "GET /profile sau khi xóa activity");
      assert(
        clearedProfile.data?.activity === null,
        "activity chưa về null sau khi gửi tên rỗng",
        { responseBody: clearedProfile.data }
      );

      // Đặt lại 1 game rồi đóng kết nối WS cuối cùng của User A -> tự xóa khỏi WsHub
      const setMarkB = userB.mark();
      userA.sendWs({
        type: "update_activity",
        name: "Counter-Strike 2",
      });
      await userB.waitForEvent(
        "user_activity_updated",
        (ev) =>
          ev.user_id === userA.user.id &&
          ev.activity?.name === "Counter-Strike 2",
        8000,
        setMarkB
      );

      const discMarkB = userB.mark();
      await userA.close();

      await userB.waitForEvent(
        "user_activity_updated",
        (ev) => ev.user_id === userA.user.id && ev.activity === null,
        8000,
        discMarkB
      );

      const afterDiscProfile = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(afterDiscProfile, 200, "GET /profile sau khi User A đóng WS");
      assert(
        afterDiscProfile.data?.activity === null,
        "User A đã đóng WS cuối cùng nhưng activity vẫn còn trên RAM",
        { responseBody: afterDiscProfile.data }
      );

      await userA.connectWs();
      cleanupCtx.needClearUserAActivity = false;

      const afterReconnProfile = await userB.api(
        "GET",
        `/api/v1/users/${userA.user.id}/profile`
      );
      assertStatus(afterReconnProfile, 200, "GET /profile sau khi User A mở lại WS");
      assert(
        afterReconnProfile.data?.activity === null,
        "Sau khi kết nối lại WS mới, activity cũ không được phép tồn đọng",
        { responseBody: afterReconnProfile.data }
      );

      const orig = cleanupCtx.originalUserAStatus;
      if (orig) {
        const restoreRes = await userA.api("PATCH", "/api/v1/users/me", orig);
        assertStatus(restoreRes, 200, "Khôi phục trạng thái gốc của User A");
        cleanupCtx.needRestoreUserAStatus = false;
      }
    }
  );
}
