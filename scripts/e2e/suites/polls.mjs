import { assert, assertStatus } from "../lib/client.mjs";

function assertPollUpdatedPrivacy(wsEv, label) {
  assert(
    !("my_option_ids" in wsEv) &&
      !("user_id" in wsEv) &&
      !("user_ids" in wsEv),
    `${label}: WS poll_updated bị rò rỉ my_option_ids hoặc user_id`,
    { wsPayload: wsEv }
  );
  assert(Array.isArray(wsEv.options), `${label}: WS poll_updated thiếu mảng options`, {
    wsPayload: wsEv,
  });
  for (const opt of wsEv.options) {
    assert(
      !("user_id" in opt) && !("user_ids" in opt),
      `${label}: options trong WS poll_updated bị rò rỉ danh sách người bầu`,
      { wsPayload: wsEv }
    );
  }
}

/**
 * Suite 9 — Bình chọn kênh máy chủ (Polls: Validation, Single/Multi-choice, WS poll_updated không lộ phiếu cá nhân, Chống chéo poll, Private channel RBAC, Đóng sớm & Batch hydration)
 */
export async function runSuite9Polls({ userA, userB, reporter, serverCtx }) {
  const SUITE = "Suite 9";
  if (!serverCtx?.serverId || !serverCtx?.publicChannelId || !serverCtx?.privateChannelId) {
    reporter.warnSkip(
      SUITE,
      "Bình chọn kênh máy chủ (Polls)",
      "Bỏ qua do Suite 1 chưa khởi tạo đủ server/kênh công khai/kênh riêng tư."
    );
    return;
  }

  const { serverId, publicChannelId, privateChannelId } = serverCtx;
  let singlePoll = null;
  let multiPoll = null;
  let privatePoll = null;

  const valStep = await reporter.step(
    SUITE,
    "Validation tạo bình chọn: chặn 1 lựa chọn, trùng nhãn, câu hỏi rỗng/>200 ký tự & duration_hours: 9999 (HTTP 400)",
    async () => {
      const oneOptRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "Bình chọn thiếu lựa chọn?",
          options: ["Chỉ 1 lựa chọn"],
          allow_multiple: false,
        }
      );
      assertStatus(oneOptRes, 400, "POST /polls với 1 option phải trả 400");

      const dupOptRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "Trưa nay ăn gì?",
          options: ["Phở bò", "  phở bò  "],
          allow_multiple: false,
        }
      );
      assertStatus(dupOptRes, 400, "POST /polls trùng nhãn option phải trả 400");

      const badDurRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "Thời hạn vượt biên?",
          options: ["A", "B"],
          duration_hours: 9999,
        }
      );
      assertStatus(badDurRes, 400, "POST /polls duration_hours=9999 phải trả 400");

      const emptyQRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "   ",
          options: ["A", "B"],
        }
      );
      assertStatus(emptyQRes, 400, "POST /polls câu hỏi rỗng phải trả 400");
    }
  );
  if (!valStep.ok) return;

  const createStep = await reporter.step(
    SUITE,
    "Tạo poll single-choice & multi-choice đồng bộ WS message_created kèm poll + chặn sửa nội dung tin nhắn poll",
    async () => {
      const markB1 = userB.mark();
      const singleRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "  Tối nay chiến game nào anh em?  ",
          options: ["  Liên Minh  ", "Valorant", "CS2"],
          allow_multiple: false,
          duration_hours: 24,
        }
      );
      assertStatus(singleRes, 201, "POST /channels/{id}/polls (single-choice)");
      singlePoll = singleRes.data?.poll;
      assert(
        singlePoll?.id &&
          singlePoll.message_id === singleRes.data.id &&
          singlePoll.question === "Tối nay chiến game nào anh em?" &&
          singlePoll.allow_multiple === false &&
          typeof singlePoll.expires_at === "string" &&
          singlePoll.is_closed === false &&
          singlePoll.total_votes === 0 &&
          Array.isArray(singlePoll.options) &&
          singlePoll.options.length === 3 &&
          singlePoll.options[0].label === "Liên Minh",
        "Payload tạo poll single-choice không đúng hợp đồng",
        { responseBody: singleRes.data }
      );

      const wsSingleEv = await userB.waitForEvent(
        "message_created",
        (ev) => ev.server_id === serverId && ev.message?.id === singleRes.data.id,
        8000,
        markB1
      );
      assert(
        wsSingleEv.message?.poll?.id === singlePoll.id &&
          wsSingleEv.message.poll.options?.length === 3,
        "User B không nhận được poll đầy đủ trong WS message_created",
        { wsPayload: wsSingleEv }
      );

      // Chặn sửa nội dung tin nhắn poll qua WS edit_message
      const editMarkA = userA.mark();
      userA.sendWs({
        type: "edit_message",
        message_id: singleRes.data.id,
        content: "Cố tình sửa câu hỏi poll",
      });
      const editErr = await userA.waitForEvent(
        "error",
        (ev) => typeof ev.message === "string" && ev.message.includes("bình chọn"),
        8000,
        editMarkA
      );
      assert(editErr.message.length > 0, "Thiếu thông báo lỗi tiếng Việt khi sửa tin poll");

      // Tạo poll multi-choice (không thời hạn)
      const markB2 = userB.mark();
      const multiRes = await userA.api(
        "POST",
        `/api/v1/channels/${publicChannelId}/polls`,
        {
          question: "Chọn các khung giờ rảnh cuối tuần",
          options: ["Thứ 7 tối", "Chủ nhật chiều", "Chủ nhật tối"],
          allow_multiple: true,
          duration_hours: null,
        }
      );
      assertStatus(multiRes, 201, "POST /channels/{id}/polls (multi-choice)");
      multiPoll = multiRes.data?.poll;
      assert(
        multiPoll?.id &&
          multiPoll.allow_multiple === true &&
          multiPoll.expires_at === null &&
          multiPoll.options?.length === 3,
        "Payload tạo poll multi-choice không đúng hợp đồng",
        { responseBody: multiRes.data }
      );

      await userB.waitForEvent(
        "message_created",
        (ev) => ev.server_id === serverId && ev.message?.id === multiRes.data.id,
        8000,
        markB2
      );
    }
  );
  if (!createStep.ok) return;

  const voteStep = await reporter.step(
    SUITE,
    "Single-choice (vote -> đổi phiếu total_votes vẫn = 1 -> bấm lại hủy về 0), Multi-choice & WS poll_updated không lộ my_option_ids",
    async () => {
      const [opt1, opt2] = singlePoll.options;

      // 1) User A vote opt1 -> total_votes = 1
      const markB1 = userB.mark();
      const v1Res = await userA.api("POST", `/api/v1/polls/${singlePoll.id}/votes`, {
        option_id: opt1.id,
      });
      assertStatus(v1Res, 200, "User A vote opt1 trên single-choice poll");
      assert(
        v1Res.data?.total_votes === 1 &&
          Array.isArray(v1Res.data?.my_option_ids) &&
          v1Res.data.my_option_ids.length === 1 &&
          v1Res.data.my_option_ids[0] === opt1.id,
        "Kết quả vote opt1 của User A không khớp",
        { responseBody: v1Res.data }
      );

      const wsV1 = await userB.waitForEvent(
        "poll_updated",
        (ev) => ev.poll_id === singlePoll.id && ev.total_votes === 1,
        8000,
        markB1
      );
      assertPollUpdatedPrivacy(wsV1, "Vote opt1");
      assert(
        wsV1.options.find((o) => o.id === opt1.id)?.vote_count === 1 &&
          wsV1.options.find((o) => o.id === opt2.id)?.vote_count === 0,
        "Số phiếu từng option trên WS sau lần vote 1 bị sai",
        { wsPayload: wsV1 }
      );

      // 2) User A đổi sang opt2 -> total_votes vẫn là 1, opt1 = 0, opt2 = 1
      const markB2 = userB.mark();
      const v2Res = await userA.api("POST", `/api/v1/polls/${singlePoll.id}/votes`, {
        option_id: opt2.id,
      });
      assertStatus(v2Res, 200, "User A đổi phiếu sang opt2");
      assert(
        v2Res.data?.total_votes === 1 &&
          v2Res.data?.my_option_ids?.length === 1 &&
          v2Res.data.my_option_ids[0] === opt2.id &&
          v2Res.data.options.find((o) => o.id === opt1.id)?.vote_count === 0 &&
          v2Res.data.options.find((o) => o.id === opt2.id)?.vote_count === 1,
        "Đổi phiếu single-choice không rút phiếu cũ hoặc làm lệch total_votes",
        { responseBody: v2Res.data }
      );

      const wsV2 = await userB.waitForEvent(
        "poll_updated",
        (ev) =>
          ev.poll_id === singlePoll.id &&
          ev.options?.find((o) => o.id === opt2.id)?.vote_count === 1,
        8000,
        markB2
      );
      assertPollUpdatedPrivacy(wsV2, "Đổi sang opt2");
      assert(wsV2.total_votes === 1, "WS total_votes khi đổi phiếu phải giữ nguyên 1", {
        wsPayload: wsV2,
      });

      // 3) User A bấm lại opt2 -> hủy phiếu (total_votes = 0)
      const markB3 = userB.mark();
      const v3Res = await userA.api("POST", `/api/v1/polls/${singlePoll.id}/votes`, {
        option_id: opt2.id,
      });
      assertStatus(v3Res, 200, "User A bấm lại opt2 để hủy phiếu");
      assert(
        v3Res.data?.total_votes === 0 && v3Res.data?.my_option_ids?.length === 0,
        "Hủy phiếu single-choice chưa đưa total_votes và my_option_ids về 0",
        { responseBody: v3Res.data }
      );

      const wsV3 = await userB.waitForEvent(
        "poll_updated",
        (ev) => ev.poll_id === singlePoll.id && ev.total_votes === 0,
        8000,
        markB3
      );
      assertPollUpdatedPrivacy(wsV3, "Hủy phiếu opt2");

      // 4) User B bỏ phiếu opt1 trên singlePoll (giữ lại phiếu này để kiểm tra batch hydration tách biệt my_option_ids)
      const bVoteRes = await userB.api("POST", `/api/v1/polls/${singlePoll.id}/votes`, {
        option_id: opt1.id,
      });
      assertStatus(bVoteRes, 200, "User B vote opt1 trên singlePoll");
      assert(bVoteRes.data?.total_votes === 1, "User B vote opt1 phải có total_votes = 1");

      // 5) Multi-choice: User B chọn 2 lựa chọn cùng lúc
      const [mOpt1, mOpt2] = multiPoll.options;
      const m1Res = await userB.api("POST", `/api/v1/polls/${multiPoll.id}/votes`, {
        option_id: mOpt1.id,
      });
      assertStatus(m1Res, 200, "Multi-choice chọn mOpt1");
      const m2Res = await userB.api("POST", `/api/v1/polls/${multiPoll.id}/votes`, {
        option_id: mOpt2.id,
      });
      assertStatus(m2Res, 200, "Multi-choice chọn thêm mOpt2");
      assert(
        m2Res.data?.total_votes === 2 &&
          m2Res.data?.my_option_ids?.includes(mOpt1.id) &&
          m2Res.data?.my_option_ids?.includes(mOpt2.id),
        "Multi-choice không lưu đồng thời 2 lựa chọn cho cùng 1 user",
        { responseBody: m2Res.data }
      );
    }
  );
  if (!voteStep.ok) return;

  const rbacStep = await reporter.step(
    SUITE,
    "Bảo mật & RBAC: chống chèn phiếu chéo poll (400/404), chống rò rỉ kênh riêng tư (403/404) & đóng sớm bình chọn chặn vote tiếp (400/409)",
    async () => {
      // 1) Chống chèn phiếu chéo poll: gửi option của multiPoll vào singlePoll
      const crossRes = await userA.api("POST", `/api/v1/polls/${singlePoll.id}/votes`, {
        option_id: multiPoll.options[0].id,
      });
      assertStatus(crossRes, [400, 404], "Chèn option_id của poll B vào poll A");

      // 2) Kênh riêng tư: User A tạo poll trong privateChannelId -> User B không nhận WS và bị chặn vote/close (403/404)
      const privMarkB = userB.mark();
      const privPollRes = await userA.api(
        "POST",
        `/api/v1/channels/${privateChannelId}/polls`,
        {
          question: "Bình chọn nội bộ quản trị viên",
          options: ["Đồng ý", "Phản đối"],
        }
      );
      assertStatus(privPollRes, 201, "User A tạo poll trong kênh riêng tư");
      privatePoll = privPollRes.data?.poll;
      assert(privatePoll?.id, "Thiếu privatePoll.id");

      await userB.assertNoEvent(
        "message_created",
        (ev) =>
          ev.message?.channel_id === privateChannelId ||
          ev.message?.id === privPollRes.data.id,
        650,
        privMarkB
      );

      const privVoteB = await userB.api(
        "POST",
        `/api/v1/polls/${privatePoll.id}/votes`,
        { option_id: privatePoll.options[0].id }
      );
      assertStatus(
        privVoteB,
        [403, 404],
        "User B không có VIEW_CHANNEL vote vào poll kênh riêng tư"
      );

      const privCloseB = await userB.api(
        "POST",
        `/api/v1/polls/${privatePoll.id}/close`
      );
      assertStatus(
        privCloseB,
        [403, 404],
        "User B không có VIEW_CHANNEL close poll kênh riêng tư"
      );

      // 3) Trên kênh công khai: User B không phải creator & không có MANAGE_MESSAGES -> bị chặn close (403)
      const unauthCloseB = await userB.api(
        "POST",
        `/api/v1/polls/${singlePoll.id}/close`
      );
      assertStatus(unauthCloseB, 403, "Thành viên thường đóng poll của người khác");

      // 4) Người tạo (User A) đóng sớm singlePoll -> đồng bộ WS poll_updated & chặn vote tiếp (400/409)
      const closeMarkB = userB.mark();
      const closeRes = await userA.api("POST", `/api/v1/polls/${singlePoll.id}/close`);
      assertStatus(closeRes, 200, "User A đóng sớm singlePoll");
      assert(
        closeRes.data?.is_closed === true && typeof closeRes.data?.closed_at === "string",
        "Đóng sớm poll chưa đặt is_closed=true và closed_at",
        { responseBody: closeRes.data }
      );

      const wsClosed = await userB.waitForEvent(
        "poll_updated",
        (ev) => ev.poll_id === singlePoll.id && ev.is_closed === true,
        8000,
        closeMarkB
      );
      assertPollUpdatedPrivacy(wsClosed, "Đóng sớm poll");

      // Gọi đóng lại lần 2 phải idempotent (giữ nguyên closed_at)
      const closeAgainRes = await userA.api(
        "POST",
        `/api/v1/polls/${singlePoll.id}/close`
      );
      assertStatus(closeAgainRes, 200, "Đóng sớm poll lần 2 (idempotent)");
      assert(
        closeAgainRes.data?.closed_at === closeRes.data.closed_at,
        "Đóng poll idempotent làm thay đổi closed_at cũ",
        { responseBody: closeAgainRes.data }
      );

      // Bỏ phiếu sau khi đóng phải bị chặn 400 hoặc 409
      const afterCloseVote = await userA.api(
        "POST",
        `/api/v1/polls/${singlePoll.id}/votes`,
        { option_id: singlePoll.options[1].id }
      );
      assertStatus(
        afterCloseVote,
        [400, 409],
        "Bỏ phiếu vào bình chọn đã đóng phải trả 400/409"
      );
    }
  );
  if (!rbacStep.ok) return;

  await reporter.step(
    SUITE,
    "Batch hydration: GET /channels/{id}/messages nạp đầy đủ poll, tách biệt my_option_ids theo người gọi & ẩn khóa poll ở tin thường",
    async () => {
      const [histA, histB] = await Promise.all([
        userA.api("GET", `/api/v1/channels/${publicChannelId}/messages?limit=30`),
        userB.api("GET", `/api/v1/channels/${publicChannelId}/messages?limit=30`),
      ]);
      assertStatus(histA, 200, "User A GET /channels/{id}/messages");
      assertStatus(histB, 200, "User B GET /channels/{id}/messages");

      const normalMsgA = histA.data?.find((m) => m.id !== singlePoll.message_id && m.id !== multiPoll.message_id);
      if (normalMsgA) {
        assert(
          !("poll" in normalMsgA),
          "Tin nhắn văn bản thường không được serialize trường poll thừa",
          { responseBody: normalMsgA }
        );
      }

      const pollMsgA = histA.data?.find((m) => m.id === singlePoll.message_id);
      const pollMsgB = histB.data?.find((m) => m.id === singlePoll.message_id);
      assert(pollMsgA?.poll && pollMsgB?.poll, "Thiếu trường poll sau khi tải lại lịch sử kênh", {
        responseBody: { pollMsgA, pollMsgB },
      });

      assert(
        pollMsgA.poll.is_closed === true &&
          pollMsgA.poll.total_votes === 1 &&
          Array.isArray(pollMsgA.poll.my_option_ids) &&
          pollMsgA.poll.my_option_ids.length === 0,
        "Trạng thái poll hydrate cho User A bị sai",
        { responseBody: pollMsgA.poll }
      );

      assert(
        pollMsgB.poll.is_closed === true &&
          pollMsgB.poll.total_votes === 1 &&
          Array.isArray(pollMsgB.poll.my_option_ids) &&
          pollMsgB.poll.my_option_ids.length === 1 &&
          pollMsgB.poll.my_option_ids[0] === singlePoll.options[0].id,
        "Trạng thái my_option_ids hydrate cho User B bị sai",
        { responseBody: pollMsgB.poll }
      );
    }
  );
}
