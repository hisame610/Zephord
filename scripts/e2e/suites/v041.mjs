import { assert, assertStatus, E2eError, sleep } from "../lib/client.mjs";

/**
 * Suite 6 — DM Call Active Lifecycle & Quyền chấp nhận/từ chối
 */
export async function runSuite6DmCallActiveLifecycle({
  userA,
  userB,
  reporter,
  cleanupCtx,
  dmChannelId,
}) {
  const SUITE = "Suite 6";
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
