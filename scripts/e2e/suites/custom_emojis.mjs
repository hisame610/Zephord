import crypto from "node:crypto";
import { assert, assertStatus, E2eError } from "../lib/client.mjs";

// Ảnh PNG 1×1 trong suốt hợp lệ (68 bytes, tạo trực tiếp trong JS — 0 file ngoài)
const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

async function uploadServerEmojiMultipart(
  session,
  serverId,
  { name, filename = "emoji.png", mimeType = "image/png", bytes }
) {
  const form = new FormData();
  if (name !== undefined && name !== null) {
    form.append("name", name);
  }
  if (bytes !== undefined && bytes !== null) {
    form.append("file", new Blob([bytes], { type: mimeType }), filename);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`${session.apiBase}/api/v1/servers/${serverId}/emojis`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.token}`,
        Accept: "application/json",
      },
      body: form,
      signal: controller.signal,
    });
    const rawText = res.status === 204 ? "" : await res.text();
    let data = null;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }
    return { status: res.status, ok: res.ok, data, rawText };
  } catch (err) {
    const reason = err?.name === "AbortError" ? "quá thời gian 25000ms" : err?.message;
    throw new E2eError(
      `[${session.label}] Lỗi upload emoji POST /api/v1/servers/${serverId}/emojis: ${reason}`
    );
  } finally {
    clearTimeout(timer);
  }
}

async function sendWsChannelMessage(session, serverId, channelId, content) {
  const clientTempId = `e2e-s12-${crypto.randomUUID()}`;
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
 * Suite 12 — Emoji tùy chỉnh theo Máy chủ (Custom Server Emojis):
 *   1) Upload PNG 1×1 hợp lệ (201) + đồng bộ WS server_emoji_created + GET /emojis (không lộ storage_path)
 *   2) Validation tên, trùng tên khác hoa/thường (409), chặn giả mạo SVG/HTML/JPEG (400), chặn >512 KB (400) & RBAC User B (403)
 *   3) Đổi tên emoji PATCH (200) + đồng bộ WS server_emoji_updated
 *   4) Thả reaction ce:<emoji_id> trên kênh máy chủ (+ DM) & từ chối ce:<random-uuid-không-tồn-tại>
 *   5) Xóa emoji DELETE (200) + đồng bộ WS server_emoji_deleted + GET /emojis trống + Audit Logs
 */
export async function runSuite12CustomEmojis({
  userA,
  userB,
  reporter,
  cleanupCtx,
  serverCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 12";

  let targetServerId = serverCtx?.serverId ?? null;
  let targetServerName = cleanupCtx?.tempServer?.name ?? null;
  let targetChannelId = serverCtx?.publicChannelId ?? null;
  let createdLocalTempServer = false;
  let createdEmojiId = null;
  let tempDmMsgId = null;

  try {
    if (!targetServerId || !targetChannelId) {
      const setupStep = await reporter.step(
        SUITE,
        "Khởi tạo server test tạm riêng cho Suite 12 và mời User B tham gia",
        async () => {
          const srvName = `E2E-Emoji-${Date.now()}`;
          const createRes = await userA.api("POST", "/api/v1/servers", {
            name: srvName,
          });
          assertStatus(createRes, 201, "POST /api/v1/servers (Suite 12 fallback)");
          targetServerId = createRes.data?.id;
          targetServerName = createRes.data?.name || srvName;
          targetChannelId =
            createRes.data?.channels?.find((c) => c.kind === "text")?.id ?? null;
          assert(targetServerId && targetChannelId, "Thiếu serverId/channelId trên server tạm", {
            responseBody: createRes.data,
          });
          createdLocalTempServer = true;

          const invRes = await userA.api(
            "POST",
            `/api/v1/servers/${targetServerId}/invites`,
            {}
          );
          assertStatus(invRes, [200, 201], "POST /invites cho server tạm Suite 12");
          const joinRes = await userB.api(
            "POST",
            `/api/v1/invites/${invRes.data?.code}/join`
          );
          assertStatus(joinRes, 200, "User B POST /invites/{code}/join");
        }
      );
      if (!setupStep.ok) return;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1. TẢI LÊN EMOJI PNG 1×1 HỢP LỆ & ĐỒNG BỘ WS + GET
    // ─────────────────────────────────────────────────────────────────────────
    const createStep = await reporter.step(
      SUITE,
      "User A tải lên PNG 1×1 hợp lệ tên Zeph_Test (201), User B nhận WS server_emoji_created & GET /emojis khớp dữ liệu (ẩn storage_path)",
      async () => {
        const markB = userB.mark();
        const uploadRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "Zeph_Test",
          filename: "zeph_1x1.png",
          mimeType: "image/png",
          bytes: VALID_1X1_PNG,
        });
        assertStatus(uploadRes, 201, "User A POST /servers/{id}/emojis (Zeph_Test)");

        const emoji = uploadRes.data;
        assert(
          emoji?.id &&
            emoji.server_id === targetServerId &&
            emoji.name === "Zeph_Test" &&
            emoji.animated === false &&
            typeof emoji.image_url === "string" &&
            emoji.image_url.length > 0 &&
            !("storage_path" in emoji),
          "Payload phản hồi tạo emoji không đúng hợp đồng hoặc làm lộ storage_path",
          { responseBody: emoji }
        );
        createdEmojiId = emoji.id;

        const wsCreated = await userB.waitForEvent(
          "server_emoji_created",
          (ev) => ev.server_id === targetServerId && ev.emoji?.id === createdEmojiId,
          8000,
          markB
        );
        assert(
          wsCreated.emoji?.name === "Zeph_Test" &&
            wsCreated.emoji?.animated === false &&
            !("storage_path" in wsCreated.emoji),
          "WS server_emoji_created sai hợp đồng hoặc lộ storage_path",
          { wsPayload: wsCreated }
        );

        const listRes = await userB.api(
          "GET",
          `/api/v1/servers/${targetServerId}/emojis`
        );
        assertStatus(listRes, 200, "User B GET /servers/{id}/emojis");
        assert(
          Array.isArray(listRes.data) &&
            listRes.data.some(
              (e) =>
                e.id === createdEmojiId &&
                e.name === "Zeph_Test" &&
                e.animated === false &&
                !("storage_path" in e)
            ),
          "GET /servers/{id}/emojis không chứa Zeph_Test vừa tải lên",
          { responseBody: listRes.data }
        );
      }
    );
    if (!createStep.ok || !createdEmojiId) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. VALIDATION TÊN, TRÙNG HOA/THƯỜNG, MAGIC BYTES, GIỚI HẠN 512 KB & RBAC
    // ─────────────────────────────────────────────────────────────────────────
    const securityStep = await reporter.step(
      SUITE,
      "Validation & Bảo mật: chặn tên sai ('a', 'bad name!' -> 400), trùng hoa/thường ('zeph_test' -> 409), giả mạo SVG/HTML/JPEG (400), file >512 KB (400) & User B không quyền (403)",
      async () => {
        // Tên quá ngắn (< 2 ký tự) -> 400
        const shortNameRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "a",
          bytes: VALID_1X1_PNG,
        });
        assertStatus(shortNameRes, 400, "Tên emoji 'a' phải bị từ chối 400");

        // Tên chứa dấu cách / ký tự đặc biệt -> 400
        const badNameRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "bad name!",
          bytes: VALID_1X1_PNG,
        });
        assertStatus(badNameRes, 400, "Tên emoji 'bad name!' phải bị từ chối 400");

        // Trùng tên khác hoa/thường trong cùng server -> 409
        const dupNameRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "zeph_test",
          bytes: VALID_1X1_PNG,
        });
        assertStatus(dupNameRes, 409, "Trùng tên 'zeph_test' khác hoa/thường phải trả 409");

        // Giả mạo SVG với Content-Type: image/png -> 400
        const spoofSvgRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "Fake_Svg",
          filename: "fake.png",
          mimeType: "image/png",
          bytes: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            "utf8"
          ),
        });
        assertStatus(spoofSvgRes, 400, "File SVG giả mạo image/png phải trả 400");

        // Giả mạo HTML với Content-Type: image/png -> 400
        const spoofHtmlRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "Fake_Html",
          filename: "fake.png",
          mimeType: "image/png",
          bytes: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
        });
        assertStatus(spoofHtmlRes, 400, "File HTML giả mạo image/png phải trả 400");

        // Giả mạo JPEG với Content-Type: image/png -> 400 (chỉ cho phép PNG/WebP/GIF)
        const spoofJpegRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "Fake_Jpeg",
          filename: "fake.png",
          mimeType: "image/png",
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
        });
        assertStatus(spoofJpegRes, 400, "File JPEG không thuộc PNG/WebP/GIF phải trả 400");

        // Tệp vượt 512 KB -> 400
        const oversizedBytes = Buffer.alloc(530 * 1024, 0);
        VALID_1X1_PNG.copy(oversizedBytes, 0);
        const oversizedRes = await uploadServerEmojiMultipart(userA, targetServerId, {
          name: "Too_Big",
          filename: "huge.png",
          mimeType: "image/png",
          bytes: oversizedBytes,
        });
        assertStatus(oversizedRes, 400, "File emoji > 512 KB phải trả 400");

        // User B (thành viên thường, không có quyền quản trị) tạo / sửa / xóa -> 403
        const userBCreateRes = await uploadServerEmojiMultipart(userB, targetServerId, {
          name: "UserB_Emoji",
          bytes: VALID_1X1_PNG,
        });
        assertStatus(userBCreateRes, 403, "User B không quyền POST /emojis phải trả 403");

        const userBPatchRes = await userB.api(
          "PATCH",
          `/api/v1/servers/${targetServerId}/emojis/${createdEmojiId}`,
          { name: "Hacked_Name" }
        );
        assertStatus(userBPatchRes, 403, "User B không quyền PATCH /emojis/{id} phải trả 403");

        const userBDeleteRes = await userB.api(
          "DELETE",
          `/api/v1/servers/${targetServerId}/emojis/${createdEmojiId}`
        );
        assertStatus(userBDeleteRes, 403, "User B không quyền DELETE /emojis/{id} phải trả 403");
      }
    );
    if (!securityStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. ĐỔI TÊN EMOJI (PATCH) & ĐỒNG BỘ WS server_emoji_updated
    // ─────────────────────────────────────────────────────────────────────────
    const renameStep = await reporter.step(
      SUITE,
      "User A đổi tên emoji sang Zeph_Renamed (PATCH -> 200) & User B nhận WS server_emoji_updated",
      async () => {
        const markB = userB.mark();
        const patchRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${targetServerId}/emojis/${createdEmojiId}`,
          { name: "Zeph_Renamed" }
        );
        assertStatus(patchRes, 200, "User A PATCH /servers/{id}/emojis/{emoji_id}");
        assert(
          patchRes.data?.id === createdEmojiId &&
            patchRes.data?.name === "Zeph_Renamed" &&
            !("storage_path" in patchRes.data),
          "Phản hồi PATCH emoji sai hợp đồng",
          { responseBody: patchRes.data }
        );

        const wsUpdated = await userB.waitForEvent(
          "server_emoji_updated",
          (ev) => ev.server_id === targetServerId && ev.emoji?.id === createdEmojiId,
          8000,
          markB
        );
        assert(
          wsUpdated.emoji?.name === "Zeph_Renamed" &&
            !("storage_path" in wsUpdated.emoji),
          "WS server_emoji_updated không mang tên mới Zeph_Renamed",
          { wsPayload: wsUpdated }
        );
      }
    );
    if (!renameStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 4. REACTION BẰNG CUSTOM EMOJI (ce:<uuid>) & CHẶN UUID KHÔNG TỒN TẠI
    // ─────────────────────────────────────────────────────────────────────────
    const reactionStep = await reporter.step(
      SUITE,
      "User A thả reaction ce:<emoji_id> đồng bộ WS reaction_update (+ DM reaction) & từ chối ce:<random-uuid-không-tồn-tại>",
      async () => {
        const msg = await sendWsChannelMessage(
          userA,
          targetServerId,
          targetChannelId,
          "[E2E-S12] Tin nhắn kiểm thử thả cảm xúc custom emoji"
        );

        const expectedToken = `ce:${createdEmojiId}`;
        const markB = userB.mark();
        userA.sendWs({
          type: "toggle_reaction",
          channel_id: targetChannelId,
          message_id: msg.id,
          emoji: expectedToken,
        });

        const wsReaction = await userB.waitForEvent(
          "reaction_update",
          (ev) =>
            ev.server_id === targetServerId &&
            ev.channel_id === targetChannelId &&
            ev.message_id === msg.id,
          8000,
          markB
        );
        const matchedReaction = wsReaction.reactions?.find(
          (r) => r.emoji === expectedToken
        );
        assert(
          matchedReaction && matchedReaction.count === 1,
          `WS reaction_update thiếu token ${expectedToken} với count=1`,
          { wsPayload: wsReaction }
        );

        // Từ chối ce:<random-uuid-không-tồn-tại> trên kênh máy chủ -> WS error
        const bogusToken = `ce:${crypto.randomUUID()}`;
        const bogusTempId = `e2e-bogus-ce-${crypto.randomUUID()}`;
        const markErr = userA.mark();
        userA.sendWs({
          type: "toggle_reaction",
          channel_id: targetChannelId,
          message_id: msg.id,
          emoji: bogusToken,
          client_temp_id: bogusTempId,
        });
        await userA.waitForEvent(
          "error",
          (ev) => ev.client_temp_id === bogusTempId,
          8000,
          markErr
        );

        // Từ chối sai định dạng UUID ce:not-a-uuid -> WS error
        const malformedTempId = `e2e-malformed-ce-${crypto.randomUUID()}`;
        const markMalformed = userA.mark();
        userA.sendWs({
          type: "toggle_reaction",
          channel_id: targetChannelId,
          message_id: msg.id,
          emoji: "ce:not-a-uuid",
          client_temp_id: malformedTempId,
        });
        await userA.waitForEvent(
          "error",
          (ev) => ev.client_temp_id === malformedTempId,
          8000,
          markMalformed
        );

        // Kiểm tra thêm trên DM nếu có kênh DM chung giữa User A & User B
        if (dmChannelId) {
          const dmMsgRes = await userA.api(
            "POST",
            `/api/v1/dms/${dmChannelId}/messages`,
            { content: "[E2E-S12] Tin nhắn DM kiểm thử custom emoji reaction" }
          );
          assertStatus(dmMsgRes, 201, "POST tin nhắn DM test custom emoji reaction");
          tempDmMsgId = dmMsgRes.data?.id;
          cleanupCtx?.userADmMessageIds?.add(tempDmMsgId);

          const markDmB = userB.mark();
          const dmReactOk = await userA.api(
            "POST",
            `/api/v1/dms/${dmChannelId}/messages/${tempDmMsgId}/reactions`,
            { emoji: expectedToken }
          );
          assertStatus(dmReactOk, 200, "POST /dms/{id}/messages/{mid}/reactions (ce:<uuid>)");
          assert(
            Array.isArray(dmReactOk.data) &&
              dmReactOk.data.some((r) => r.emoji === expectedToken && r.count === 1),
            "Phản hồi DM reaction không giữ nguyên token ce:<uuid>",
            { responseBody: dmReactOk.data }
          );

          await userB.waitForEvent(
            "dm_reaction_updated",
            (ev) =>
              ev.dm_channel_id === dmChannelId &&
              ev.message_id === tempDmMsgId &&
              ev.reactions?.some((r) => r.emoji === expectedToken),
            8000,
            markDmB
          );

          const dmReactBogus = await userA.api(
            "POST",
            `/api/v1/dms/${dmChannelId}/messages/${tempDmMsgId}/reactions`,
            { emoji: bogusToken }
          );
          assertStatus(dmReactBogus, 400, "DM reaction với ce:<random-uuid> phải trả 400");

          const dmDel = await userA.api(
            "DELETE",
            `/api/v1/dms/${dmChannelId}/messages/${tempDmMsgId}`
          );
          assertStatus(dmDel, 204, "Xóa tin nhắn DM test custom emoji");
          cleanupCtx?.userADmMessageIds?.delete(tempDmMsgId);
          tempDmMsgId = null;
        }
      }
    );
    if (!reactionStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 5. XÓA EMOJI (DELETE), WS server_emoji_deleted, GET RỖNG & AUDIT LOGS
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "User A xóa emoji (DELETE -> 200), User B nhận WS server_emoji_deleted, GET /emojis trống & Audit Logs ghi đủ server.emoji_create/update/delete",
      async () => {
        const deletingId = createdEmojiId;
        const markB = userB.mark();
        const delRes = await userA.api(
          "DELETE",
          `/api/v1/servers/${targetServerId}/emojis/${deletingId}`
        );
        assertStatus(delRes, 200, "User A DELETE /servers/{id}/emojis/{emoji_id}");
        createdEmojiId = null;

        const wsDeleted = await userB.waitForEvent(
          "server_emoji_deleted",
          (ev) => ev.server_id === targetServerId && ev.emoji_id === deletingId,
          8000,
          markB
        );
        assert(
          wsDeleted.emoji_id === deletingId,
          "WS server_emoji_deleted lệch emoji_id",
          { wsPayload: wsDeleted }
        );

        const listAfterRes = await userA.api(
          "GET",
          `/api/v1/servers/${targetServerId}/emojis`
        );
        assertStatus(listAfterRes, 200, "GET /servers/{id}/emojis sau khi xóa");
        assert(
          Array.isArray(listAfterRes.data) && listAfterRes.data.length === 0,
          "GET /servers/{id}/emojis sau khi xóa phải trả danh sách trống",
          { responseBody: listAfterRes.data }
        );

        const auditRes = await userA.api(
          "GET",
          `/api/v1/servers/${targetServerId}/audit-logs?category=resource&limit=20`
        );
        assertStatus(auditRes, 200, "GET /servers/{id}/audit-logs?category=resource");
        const logs = auditRes.data?.logs ?? [];

        const createLog = logs.find(
          (l) => l.action_type === "server.emoji_create" && l.target_id === deletingId
        );
        const updateLog = logs.find(
          (l) => l.action_type === "server.emoji_update" && l.target_id === deletingId
        );
        const deleteLog = logs.find(
          (l) => l.action_type === "server.emoji_delete" && l.target_id === deletingId
        );

        assert(
          createLog?.metadata?.name === "Zeph_Test" &&
            createLog?.metadata?.animated === false &&
            updateLog?.metadata?.old_name === "Zeph_Test" &&
            updateLog?.metadata?.new_name === "Zeph_Renamed" &&
            deleteLog?.metadata?.name === "Zeph_Renamed",
          "Audit Logs thiếu hoặc sai metadata cho server.emoji_create / update / delete",
          { responseBody: logs }
        );
      }
    );
  } finally {
    if (tempDmMsgId && dmChannelId && userA?.token) {
      try {
        const res = await userA.api(
          "DELETE",
          `/api/v1/dms/${dmChannelId}/messages/${tempDmMsgId}`
        );
        if (res.status === 204 || res.status === 404) {
          cleanupCtx?.userADmMessageIds?.delete(tempDmMsgId);
        }
      } catch {}
    }

    if (createdEmojiId && targetServerId && userA?.token) {
      try {
        await userA.api(
          "DELETE",
          `/api/v1/servers/${targetServerId}/emojis/${createdEmojiId}`
        );
      } catch {}
    }

    if (createdLocalTempServer && targetServerId && targetServerName && userA?.token) {
      try {
        await userA.api("DELETE", `/api/v1/servers/${targetServerId}`, {
          confirm_name: targetServerName,
        });
      } catch {}
    }
  }
}
