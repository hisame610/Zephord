import crypto from "node:crypto";
import { assert, assertStatus } from "../lib/client.mjs";

/**
 * Suite 14 — Sự kiện Máy chủ theo lịch (Scheduled Server Events):
 *   1) Validation đầu vào UTF-8 (title rỗng / >100 ký tự / ký tự điều khiển / thiếu cả channel_id & location /
 *      ends_at <= starts_at / starts_at quá khứ / category_id -> 400; cross-server channel_id -> 404)
 *      & User B không có quyền quản trị bị chặn tạo/sửa/xóa (403)
 *   2) User A tạo sự kiện hợp lệ (201) -> User B nhận WS server_event_created & GET /events thấy sự kiện
 *   3) User B bấm RSVP (PUT /rsvp) -> rsvp_count = 1, user_rsvped = true, WS server_event_rsvp_updated,
 *      GET /rsvps có User B; bấm lặp PUT /rsvp idempotent rsvp_count = 1; DELETE /rsvp -> rsvp_count = 0
 *   4) User A chuyển trạng thái scheduled -> active -> completed (PATCH + WS server_event_updated),
 *      chặn RSVP trên sự kiện completed (400) & chặn khôi phục ngược completed -> active (400)
 *   5) Cách ly kênh riêng tư: sự kiện gắn kênh thoại riêng tư chỉ User A xem được -> User B không nhận WS
 *      server_event_created, không thấy trong GET /servers/{id}/events, bị chặn 403/404 ở PUT /rsvp & GET /rsvps,
 *      và khi User A xóa kênh riêng tư đó thì sự kiện mật bị xóa theo (không rò rỉ sang User B qua ON DELETE SET NULL)
 *   6) User A xóa sự kiện công khai -> User B nhận WS server_event_deleted, GET /events?status=all không còn sự kiện,
 *      Audit Logs ghi đủ event.create / event.update / event.delete dưới ?category=event
 */
export async function runSuite14ServerEvents({ userA, userB, reporter }) {
  const SUITE = "Suite 14";

  let tempServerId = null;
  let tempServerName = null;
  let voiceChannelId = null;
  let categoryId = null;
  let privateVoiceChannelId = null;
  let publicEvent = null;

  try {
    const setupStep = await reporter.step(
      SUITE,
      "Tạo server test tạm riêng cho Suite 14, chuẩn bị kênh thoại + danh mục và mời User B tham gia",
      async () => {
        tempServerName = `E2E-Events-${Date.now().toString(36)}`;
        const srvRes = await userA.api("POST", "/api/v1/servers", {
          name: tempServerName,
        });
        assertStatus(srvRes, 201, "POST /api/v1/servers (Suite 14)");
        tempServerId = srvRes.data?.id;
        tempServerName = srvRes.data?.name || tempServerName;
        voiceChannelId =
          srvRes.data?.channels?.find((c) => c.kind === "voice")?.id ?? null;

        assert(
          tempServerId,
          "Server test tạm Suite 14 thiếu id",
          { responseBody: srvRes.data }
        );

        if (!voiceChannelId) {
          const vRes = await userA.api(
            "POST",
            `/api/v1/servers/${tempServerId}/channels`,
            {
              name: "san-khau-su-kien",
              kind: "voice",
              is_private: false,
            }
          );
          assertStatus(vRes, 201, "Tạo kênh thoại công khai cho Suite 14");
          voiceChannelId = vRes.data?.id;
        }

        const catRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/categories`,
          { name: "Danh mục Sự kiện" }
        );
        assertStatus(catRes, 201, "Tạo danh mục kênh để kiểm thử chặn category");
        categoryId = catRes.data?.id;

        const invRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/invites`,
          {}
        );
        assertStatus(invRes, [200, 201], "POST /invites (Suite 14)");
        const joinRes = await userB.api(
          "POST",
          `/api/v1/invites/${invRes.data?.code}/join`,
          {}
        );
        assertStatus(joinRes, 200, "User B tham gia server test Suite 14");
      }
    );
    if (!setupStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 1. VALIDATION ĐẦU VÀO & RBAC CHẶN USER B TẠO SỰ KIỆN
    // ─────────────────────────────────────────────────────────────────────────
    const validationStep = await reporter.step(
      SUITE,
      "Validation title UTF-8/control chars, thiếu channel_id+location, ends_at <= starts_at, starts_at quá khứ (400), cross-server channel (404) & chặn User B tạo sự kiện (403)",
      async () => {
        const futureStart = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const pastStart = new Date(Date.now() - 30 * 60 * 1000).toISOString();

        const emptyTitleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "    ",
            channel_id: voiceChannelId,
            starts_at: futureStart,
          }
        );
        assertStatus(emptyTitleRes, 400, "Tiêu đề sự kiện rỗng phải trả 400");

        const longTitleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Đ".repeat(101),
            channel_id: voiceChannelId,
            starts_at: futureStart,
          }
        );
        assertStatus(longTitleRes, 400, "Tiêu đề sự kiện > 100 ký tự UTF-8 phải trả 400");

        const ctrlTitleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Sự kiện\ncó ký tự xuống dòng",
            channel_id: voiceChannelId,
            starts_at: futureStart,
          }
        );
        assertStatus(ctrlTitleRes, 400, "Tiêu đề chứa ký tự điều khiển phải trả 400");

        const noDestRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Sự kiện không có kênh lẫn địa điểm",
            location: "   ",
            starts_at: futureStart,
          }
        );
        assertStatus(
          noDestRes,
          400,
          "Thiếu cả channel_id lẫn location phải trả 400"
        );

        const badEndTimeRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Sự kiện giờ kết thúc không hợp lệ",
            channel_id: voiceChannelId,
            starts_at: futureStart,
            ends_at: futureStart,
          }
        );
        assertStatus(badEndTimeRes, 400, "ends_at <= starts_at phải trả 400");

        const pastStartRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Sự kiện trong quá khứ",
            channel_id: voiceChannelId,
            starts_at: pastStart,
          }
        );
        assertStatus(pastStartRes, 400, "starts_at quá khứ (> 5 phút) phải trả 400");

        if (categoryId) {
          const categoryTargetRes = await userA.api(
            "POST",
            `/api/v1/servers/${tempServerId}/events`,
            {
              title: "Gắn nhầm category làm channel_id",
              channel_id: categoryId,
              starts_at: futureStart,
            }
          );
          assertStatus(
            categoryTargetRes,
            400,
            "Gắn sự kiện vào category phải trả 400"
          );
        }

        const foreignChannelRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Cross-server channel IDOR",
            channel_id: crypto.randomUUID(),
            starts_at: futureStart,
          }
        );
        assertStatus(
          foreignChannelRes,
          404,
          "channel_id không thuộc máy chủ phải trả 404"
        );

        const userBCreateRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "User B cố tạo sự kiện trái phép",
            channel_id: voiceChannelId,
            starts_at: futureStart,
          }
        );
        assertStatus(
          userBCreateRes,
          403,
          "User B không có quyền quản trị tạo sự kiện phải bị chặn 403"
        );
      }
    );
    if (!validationStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. USER A TẠO SỰ KIỆN HỢP LỆ (201), WS server_event_created & CHẶN USER B SỬA/XÓA
    // ─────────────────────────────────────────────────────────────────────────
    const createStep = await reporter.step(
      SUITE,
      "User A tạo sự kiện hợp lệ (201), User B nhận WS server_event_created, GET /events thấy sự kiện & User B bị chặn sửa/xóa (403)",
      async () => {
        const startsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        const endsAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

        const markB = userB.mark();
        const createRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "  Giải đấu Zephord Mùa Đông 🏆  ",
            description: "  Tập trung đầy đủ tại kênh thoại trước 15 phút.\nCó bình luận trực tiếp!  ",
            channel_id: voiceChannelId,
            location: "  Sảnh chờ Discord/Zephord  ",
            starts_at: startsAt,
            ends_at: endsAt,
          }
        );
        assertStatus(createRes, 201, "User A POST /servers/{id}/events");
        publicEvent = createRes.data;
        assert(
          publicEvent?.id &&
            publicEvent.server_id === tempServerId &&
            publicEvent.channel_id === voiceChannelId &&
            publicEvent.channel_kind === "voice" &&
            publicEvent.creator_id === userA.user.id &&
            publicEvent.title === "Giải đấu Zephord Mùa Đông 🏆" &&
            publicEvent.status === "scheduled" &&
            publicEvent.rsvp_count === 0 &&
            publicEvent.user_rsvped === false,
          "Payload ServerEventResponse khi tạo sự kiện không đúng hợp đồng",
          { responseBody: publicEvent }
        );

        const wsCreated = await userB.waitForEvent(
          "server_event_created",
          (ev) =>
            ev.server_id === tempServerId && ev.event?.id === publicEvent.id,
          8000,
          markB
        );
        assert(
          wsCreated.event?.title === "Giải đấu Zephord Mùa Đông 🏆" &&
            wsCreated.event?.user_rsvped === false &&
            wsCreated.event?.rsvp_count === 0,
          "WS server_event_created gửi tới User B sai dữ liệu",
          { wsPayload: wsCreated }
        );

        const listRes = await userB.api(
          "GET",
          `/api/v1/servers/${tempServerId}/events`
        );
        assertStatus(listRes, 200, "User B GET /servers/{id}/events");
        assert(
          Array.isArray(listRes.data) &&
            listRes.data.some((e) => e.id === publicEvent.id),
          "User B không thấy sự kiện công khai trong GET /events",
          { responseBody: listRes.data }
        );

        const [bPatchRes, bDeleteRes] = await Promise.all([
          userB.api(
            "PATCH",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
            { title: "User B sửa trộm tiêu đề" }
          ),
          userB.api(
            "DELETE",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`
          ),
        ]);
        assertStatus(bPatchRes, 403, "User B PATCH sự kiện phải bị chặn 403");
        assertStatus(bDeleteRes, 403, "User B DELETE sự kiện phải bị chặn 403");
      }
    );
    if (!createStep.ok || !publicEvent?.id) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. RSVP IDEMPOTENT, WS server_event_rsvp_updated, GET /rsvps & HỦY RSVP
    // ─────────────────────────────────────────────────────────────────────────
    const rsvpStep = await reporter.step(
      SUITE,
      "User B bấm RSVP (rsvp_count = 1, user_rsvped = true, WS server_event_rsvp_updated), GET /rsvps có User B, bấm lặp idempotent & DELETE /rsvp về 0",
      async () => {
        const nickRes = await userB.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/members/@me/nickname`,
          { nickname: "Tuyển Thủ B" }
        );
        assertStatus(nickRes, 200, "User B đặt biệt danh máy chủ");

        const markA = userA.mark();
        const markB = userB.mark();
        const rsvpRes = await userB.api(
          "PUT",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvp`
        );
        assertStatus(rsvpRes, 200, "User B PUT /rsvp lần 1");
        assert(
          rsvpRes.data?.event_id === publicEvent.id &&
            rsvpRes.data?.rsvp_count === 1 &&
            rsvpRes.data?.user_rsvped === true,
          "Phản hồi PUT /rsvp lần 1 lệch hợp đồng",
          { responseBody: rsvpRes.data }
        );

        const [wsA, wsB] = await Promise.all([
          userA.waitForEvent(
            "server_event_rsvp_updated",
            (ev) =>
              ev.server_id === tempServerId &&
              ev.event_id === publicEvent.id &&
              ev.user_id === userB.user.id &&
              ev.rsvped === true,
            8000,
            markA
          ),
          userB.waitForEvent(
            "server_event_rsvp_updated",
            (ev) =>
              ev.server_id === tempServerId &&
              ev.event_id === publicEvent.id &&
              ev.user_id === userB.user.id &&
              ev.rsvped === true,
            8000,
            markB
          ),
        ]);
        assert(
          wsA.rsvp_count === 1 && wsB.rsvp_count === 1,
          "WS server_event_rsvp_updated không báo rsvp_count = 1",
          { wsPayload: { wsA, wsB } }
        );

        // Kiểm tra danh sách người đăng ký GET /rsvps
        const rsvpsListRes = await userA.api(
          "GET",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvps?limit=50`
        );
        assertStatus(rsvpsListRes, 200, "GET /events/{id}/rsvps");
        assert(
          Array.isArray(rsvpsListRes.data) &&
            rsvpsListRes.data.length === 1 &&
            rsvpsListRes.data[0].user_id === userB.user.id &&
            rsvpsListRes.data[0].username === userB.user.username &&
            rsvpsListRes.data[0].nickname === "Tuyển Thủ B",
          "GET /rsvps không trả đúng User B kèm nickname",
          { responseBody: rsvpsListRes.data }
        );

        // Bấm lặp PUT /rsvp lần 2 -> idempotent rsvp_count = 1
        const rsvpDupRes = await userB.api(
          "PUT",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvp`
        );
        assertStatus(rsvpDupRes, 200, "User B PUT /rsvp lặp lần 2 (idempotent)");
        assert(
          rsvpDupRes.data?.rsvp_count === 1 &&
            rsvpDupRes.data?.user_rsvped === true,
          "PUT /rsvp lần 2 không giữ idempotent rsvp_count = 1",
          { responseBody: rsvpDupRes.data }
        );

        // Xác nhận user_rsvped theo từng người gọi trên GET /events
        const [eventsForA, eventsForB] = await Promise.all([
          userA.api("GET", `/api/v1/servers/${tempServerId}/events`),
          userB.api("GET", `/api/v1/servers/${tempServerId}/events`),
        ]);
        const evA = eventsForA.data?.find((e) => e.id === publicEvent.id);
        const evB = eventsForB.data?.find((e) => e.id === publicEvent.id);
        assert(
          evA?.rsvp_count === 1 &&
            evA?.user_rsvped === false &&
            evB?.rsvp_count === 1 &&
            evB?.user_rsvped === true,
          "Trường user_rsvped / rsvp_count trên GET /events không khớp từng user",
          { responseBody: { evA, evB } }
        );

        // Hủy RSVP (DELETE /rsvp) -> rsvp_count = 0
        const markUnrsvpA = userA.mark();
        const unrsvpRes = await userB.api(
          "DELETE",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvp`
        );
        assertStatus(unrsvpRes, 200, "User B DELETE /rsvp");
        assert(
          unrsvpRes.data?.rsvp_count === 0 &&
            unrsvpRes.data?.user_rsvped === false,
          "DELETE /rsvp chưa giảm rsvp_count về 0",
          { responseBody: unrsvpRes.data }
        );

        const wsUnrsvp = await userA.waitForEvent(
          "server_event_rsvp_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.event_id === publicEvent.id &&
            ev.user_id === userB.user.id &&
            ev.rsvped === false,
          8000,
          markUnrsvpA
        );
        assert(
          wsUnrsvp.rsvp_count === 0,
          "WS server_event_rsvp_updated khi hủy RSVP sai rsvp_count",
          { wsPayload: wsUnrsvp }
        );
      }
    );
    if (!rsvpStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 4. VÒNG ĐỜI TRẠNG THÁI scheduled -> active -> completed, CHẶN RSVP & KHÔI PHỤC NGƯỢC
    // ─────────────────────────────────────────────────────────────────────────
    const lifecycleStep = await reporter.step(
      SUITE,
      "User A chuyển trạng thái scheduled -> active -> completed (PATCH + WS), chặn RSVP trên sự kiện completed (400) & chặn khôi phục ngược completed -> active (400)",
      async () => {
        // Nhảy cóc scheduled -> completed phải bị từ chối 400
        const skipToCompletedRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
          { status: "completed" }
        );
        assertStatus(
          skipToCompletedRes,
          400,
          "Chuyển thẳng scheduled -> completed phải trả 400"
        );

        // scheduled -> active
        const markActiveB = userB.mark();
        const activeRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
          {
            status: "active",
            location: null,
          }
        );
        assertStatus(activeRes, 200, "PATCH chuyển sự kiện sang active & xóa location");
        assert(
          activeRes.data?.status === "active" &&
            activeRes.data?.location === null &&
            activeRes.data?.channel_id === voiceChannelId,
          "PATCH sang active hoặc xóa location=null chưa phản ánh đúng",
          { responseBody: activeRes.data }
        );

        await userB.waitForEvent(
          "server_event_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.event?.id === publicEvent.id &&
            ev.event?.status === "active",
          8000,
          markActiveB
        );

        // active -> completed
        const markCompletedB = userB.mark();
        const completedRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
          { status: "completed" }
        );
        assertStatus(completedRes, 200, "PATCH chuyển sự kiện sang completed");
        assert(
          completedRes.data?.status === "completed",
          "status chưa chuyển sang completed",
          { responseBody: completedRes.data }
        );

        await userB.waitForEvent(
          "server_event_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.event?.id === publicEvent.id &&
            ev.event?.status === "completed",
          8000,
          markCompletedB
        );

        // Kiểm tra bộ lọc ?status=upcoming và ?status=past
        const [upcomingList, pastList] = await Promise.all([
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=upcoming`),
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=past`),
        ]);
        assertStatus(upcomingList, 200, "GET /events?status=upcoming");
        assertStatus(pastList, 200, "GET /events?status=past");
        assert(
          !upcomingList.data?.some((e) => e.id === publicEvent.id) &&
            pastList.data?.some((e) => e.id === publicEvent.id),
          "Bộ lọc status=upcoming/past không phân loại đúng sự kiện completed",
          { responseBody: { upcoming: upcomingList.data, past: pastList.data } }
        );

        // RSVP trên sự kiện completed phải bị từ chối 400
        const [rsvpCompletedRes, unrsvpCompletedRes] = await Promise.all([
          userB.api(
            "PUT",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvp`
          ),
          userB.api(
            "DELETE",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}/rsvp`
          ),
        ]);
        assertStatus(
          rsvpCompletedRes,
          400,
          "PUT /rsvp trên sự kiện completed phải trả 400"
        );
        assertStatus(
          unrsvpCompletedRes,
          400,
          "DELETE /rsvp trên sự kiện completed phải trả 400"
        );

        // Khôi phục ngược completed -> active / scheduled phải bị từ chối 400
        const [revertActiveRes, revertScheduledRes] = await Promise.all([
          userA.api(
            "PATCH",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
            { status: "active" }
          ),
          userA.api(
            "PATCH",
            `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`,
            { status: "scheduled" }
          ),
        ]);
        assertStatus(
          revertActiveRes,
          400,
          "Khôi phục ngược completed -> active phải trả 400"
        );
        assertStatus(
          revertScheduledRes,
          400,
          "Khôi phục ngược completed -> scheduled phải trả 400"
        );
      }
    );
    if (!lifecycleStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 5. CÁCH LY TUYỆT ĐỐI SỰ KIỆN GẮN KÊNH THOẠI RIÊNG TƯ
    // ─────────────────────────────────────────────────────────────────────────
    const privacyStep = await reporter.step(
      SUITE,
      "Cách ly kênh riêng tư: sự kiện gắn kênh thoại riêng tư chỉ User A xem được -> User B không nhận WS, không thấy trong GET /events và bị chặn 403/404 ở PUT /rsvp & GET /rsvps",
      async () => {
        const privVoiceRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/channels`,
          {
            name: "hop-noi-bo-admin",
            kind: "voice",
            is_private: true,
          }
        );
        assertStatus(privVoiceRes, 201, "Tạo kênh thoại riêng tư chỉ User A xem được");
        privateVoiceChannelId = privVoiceRes.data?.id;
        assert(
          privateVoiceChannelId && privVoiceRes.data?.is_private === true,
          "Kênh thoại riêng tư chưa bật is_private=true",
          { responseBody: privVoiceRes.data }
        );

        const privStart = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
        const privMarkB = userB.mark();
        const privEventRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/events`,
          {
            title: "Họp chiến lược bí mật Admin",
            description: "Nội dung tuyệt mật không được rò rỉ sang User B",
            channel_id: privateVoiceChannelId,
            starts_at: privStart,
          }
        );
        assertStatus(privEventRes, 201, "User A tạo sự kiện gắn kênh thoại riêng tư");
        const privEventId = privEventRes.data?.id;
        assert(privEventId, "Thiếu id sự kiện riêng tư");

        // User B tuyệt đối không nhận WS server_event_created cho kênh riêng tư
        await userB.assertNoEvent(
          "*",
          (ev) =>
            ev.type?.startsWith("server_event_") &&
            (ev.event?.id === privEventId ||
              ev.event_id === privEventId ||
              ev.event?.channel_id === privateVoiceChannelId),
          650,
          privMarkB
        );

        // User A thấy sự kiện riêng tư, nhưng User B tuyệt đối không thấy ở cả upcoming lẫn all
        const [aEvents, bUpcoming, bAll] = await Promise.all([
          userA.api("GET", `/api/v1/servers/${tempServerId}/events?status=upcoming`),
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=upcoming`),
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=all`),
        ]);
        assertStatus(aEvents, 200, "User A GET /events?status=upcoming");
        assertStatus(bUpcoming, 200, "User B GET /events?status=upcoming");
        assertStatus(bAll, 200, "User B GET /events?status=all");
        assert(
          aEvents.data?.some((e) => e.id === privEventId),
          "User A phải thấy sự kiện riêng tư của mình",
          { responseBody: aEvents.data }
        );
        assert(
          !bUpcoming.data?.some((e) => e.id === privEventId) &&
            !bAll.data?.some((e) => e.id === privEventId),
          "RÒ RỈ DỮ LIỆU: User B thấy sự kiện gắn kênh thoại riêng tư trong GET /events!",
          { responseBody: { upcoming: bUpcoming.data, all: bAll.data } }
        );

        // User B gọi trực tiếp PUT /rsvp, DELETE /rsvp, GET /rsvps -> 403/404
        const [bRsvpPriv, bUnrsvpPriv, bListRsvpsPriv] = await Promise.all([
          userB.api(
            "PUT",
            `/api/v1/servers/${tempServerId}/events/${privEventId}/rsvp`
          ),
          userB.api(
            "DELETE",
            `/api/v1/servers/${tempServerId}/events/${privEventId}/rsvp`
          ),
          userB.api(
            "GET",
            `/api/v1/servers/${tempServerId}/events/${privEventId}/rsvps`
          ),
        ]);
        assertStatus(
          bRsvpPriv,
          [403, 404],
          "User B PUT /rsvp trên sự kiện kênh riêng tư phải bị chặn 403/404"
        );
        assertStatus(
          bUnrsvpPriv,
          [403, 404],
          "User B DELETE /rsvp trên sự kiện kênh riêng tư phải bị chặn 403/404"
        );
        assertStatus(
          bListRsvpsPriv,
          [403, 404],
          "User B GET /rsvps trên sự kiện kênh riêng tư phải bị chặn 403/404"
        );

        // User A xóa kênh thoại riêng tư -> sự kiện mật phải bị xóa sạch trong cùng transaction,
        // phát WS server_event_deleted cho User A và tuyệt đối không lộ sang User B
        const delPrivMarkA = userA.mark();
        const delPrivMarkB = userB.mark();
        const delPrivChRes = await userA.api(
          "DELETE",
          `/api/v1/channels/${privateVoiceChannelId}`
        );
        assertStatus(delPrivChRes, 200, "User A xóa kênh thoại riêng tư gắn sự kiện mật");

        await userA.waitForEvent(
          "server_event_deleted",
          (ev) =>
            ev.server_id === tempServerId && ev.event_id === privEventId,
          8000,
          delPrivMarkA
        );

        await userB.assertNoEvent(
          "*",
          (ev) =>
            ev.type?.startsWith("server_event_") &&
            (ev.event?.id === privEventId || ev.event_id === privEventId),
          650,
          delPrivMarkB
        );

        const [aAllAfterPrivChDel, bAllAfterPrivChDel] = await Promise.all([
          userA.api("GET", `/api/v1/servers/${tempServerId}/events?status=all`),
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=all`),
        ]);
        assertStatus(
          aAllAfterPrivChDel,
          200,
          "User A GET /events?status=all sau khi xóa kênh riêng tư"
        );
        assertStatus(
          bAllAfterPrivChDel,
          200,
          "User B GET /events?status=all sau khi xóa kênh riêng tư"
        );
        assert(
          !bAllAfterPrivChDel.data?.some((e) => e.id === privEventId),
          "RÒ RỈ DỮ LIỆU: Xóa kênh riêng tư làm lộ sự kiện mật sang User B!",
          { responseBody: bAllAfterPrivChDel.data }
        );
        assert(
          !aAllAfterPrivChDel.data?.some((e) => e.id === privEventId),
          "Sự kiện gắn kênh riêng tư chưa được dọn sạch sau khi xóa kênh",
          { responseBody: aAllAfterPrivChDel.data }
        );
      }
    );
    if (!privacyStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 6. XÓA SỰ KIỆN CÔNG KHAI, WS server_event_deleted & AUDIT LOGS event.*
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "User A xóa sự kiện công khai (200) -> User B nhận WS server_event_deleted, GET /events?status=all không còn sự kiện & Audit Logs lọc đúng category=event",
      async () => {
        const markDelB = userB.mark();
        const delRes = await userA.api(
          "DELETE",
          `/api/v1/servers/${tempServerId}/events/${publicEvent.id}`
        );
        assertStatus(delRes, 200, "User A DELETE /servers/{id}/events/{event_id}");
        assert(
          delRes.data?.deleted === true && delRes.data?.id === publicEvent.id,
          "Phản hồi DELETE sự kiện không đúng hợp đồng { deleted: true, id }",
          { responseBody: delRes.data }
        );

        await userB.waitForEvent(
          "server_event_deleted",
          (ev) =>
            ev.server_id === tempServerId && ev.event_id === publicEvent.id,
          8000,
          markDelB
        );

        const [bAllAfterDel, aAllAfterDel] = await Promise.all([
          userB.api("GET", `/api/v1/servers/${tempServerId}/events?status=all`),
          userA.api("GET", `/api/v1/servers/${tempServerId}/events?status=all`),
        ]);
        assertStatus(bAllAfterDel, 200, "User B GET /events?status=all sau khi xóa");
        assertStatus(aAllAfterDel, 200, "User A GET /events?status=all sau khi xóa");
        assert(
          !bAllAfterDel.data?.some((e) => e.id === publicEvent.id) &&
            !aAllAfterDel.data?.some((e) => e.id === publicEvent.id),
          "Sự kiện công khai đã xóa vẫn còn xuất hiện trong GET /events?status=all",
          { responseBody: { userB: bAllAfterDel.data, userA: aAllAfterDel.data } }
        );

        // Kiểm tra Audit Logs lọc ?category=event và không lẫn vào ?category=server
        const [eventAuditRes, serverAuditRes] = await Promise.all([
          userA.api(
            "GET",
            `/api/v1/servers/${tempServerId}/audit-logs?category=event&limit=30`
          ),
          userA.api(
            "GET",
            `/api/v1/servers/${tempServerId}/audit-logs?category=server&limit=30`
          ),
        ]);
        assertStatus(eventAuditRes, 200, "GET /audit-logs?category=event");
        assertStatus(serverAuditRes, 200, "GET /audit-logs?category=server");

        const eventLogs = eventAuditRes.data?.logs ?? [];
        const serverLogs = serverAuditRes.data?.logs ?? [];
        assert(
          eventLogs.some(
            (l) => l.action_type === "event.create" && l.target_id === publicEvent.id
          ) &&
            eventLogs.some(
              (l) => l.action_type === "event.update" && l.target_id === publicEvent.id
            ) &&
            eventLogs.some(
              (l) => l.action_type === "event.delete" && l.target_id === publicEvent.id
            ),
          "Audit Logs (?category=event) thiếu bản ghi event.create / event.update / event.delete",
          { responseBody: eventLogs }
        );
        assert(
          !serverLogs.some((l) => l.action_type?.startsWith("event.")),
          "Audit Logs (?category=server) bị trộn nhầm bản ghi event.*",
          { responseBody: serverLogs }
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
