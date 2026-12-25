import { loadE2eConfig } from "./lib/env.mjs";
import { ClientSession, TestReporter } from "./lib/client.mjs";
import {
  resolveSharedDmChannel,
  runSuite1CategoriesAndPrivacy,
  runSuite2DeepHistory,
  runSuite3DmPins,
  runSuite4DmCallHistory,
  runSuite5QuickStatus,
} from "./suites/v040.mjs";
import {
  runSuite6DmCallActiveLifecycle,
  runSuite7UploadSecurity,
} from "./suites/v041.mjs";

async function cleanupResources({ userA, userB, cleanupCtx }) {
  console.log("\n[DỌN DẸP] Đang dọn tài nguyên test trong khối finally...");

  if (cleanupCtx.hasPendingDmCall && cleanupCtx.dmChannelId && userA?.token) {
    try {
      await userA.api("POST", `/api/v1/dms/${cleanupCtx.dmChannelId}/call/end`);
      cleanupCtx.hasPendingDmCall = false;
      console.log("  - Đã kết thúc cuộc gọi DM test đang treo.");
    } catch (err) {
      console.warn(`  - Không thể kết thúc cuộc gọi DM treo: ${err?.message}`);
    }

    try {
      const recentRes = await userA.api(
        "GET",
        `/api/v1/dms/${cleanupCtx.dmChannelId}/messages?limit=5`
      );
      if (recentRes.ok && Array.isArray(recentRes.data)) {
        const minCreatedMs = (cleanupCtx.runStartedAt || 0) - 5000;
        for (const msg of recentRes.data) {
          const createdMs = Date.parse(msg?.created_at);
          if (
            msg?.id &&
            msg?.message_type === "call" &&
            msg?.sender_id === userA.user?.id &&
            !Number.isNaN(createdMs) &&
            createdMs >= minCreatedMs
          ) {
            cleanupCtx.userADmMessageIds.add(msg.id);
          }
        }
      }
    } catch (err) {
      console.warn(`  - Không thể quét thẻ cuộc gọi DM mồ côi: ${err?.message}`);
    }
  }

  if (cleanupCtx.dmChannelId && cleanupCtx.userADmMessageIds.size > 0 && userA?.token) {
    let deletedCount = 0;
    for (const msgId of [...cleanupCtx.userADmMessageIds]) {
      try {
        const res = await userA.api(
          "DELETE",
          `/api/v1/dms/${cleanupCtx.dmChannelId}/messages/${msgId}`
        );
        if (res.status === 204 || res.status === 404) {
          cleanupCtx.userADmMessageIds.delete(msgId);
          deletedCount++;
        }
      } catch (err) {
        console.warn(`  - Lỗi xóa tin nhắn DM test (${msgId}): ${err?.message}`);
      }
    }
    console.log(`  - Đã xóa sạch ${deletedCount} tin nhắn/thẻ cuộc gọi test trong DM.`);
  }

  if (cleanupCtx.needRestoreUserAStatus && cleanupCtx.originalUserAStatus && userA?.token) {
    try {
      const res = await userA.api("PATCH", "/api/v1/users/me", cleanupCtx.originalUserAStatus);
      if (res.ok) {
        cleanupCtx.needRestoreUserAStatus = false;
        console.log("  - Đã khôi phục trạng thái gốc cho User A.");
      }
    } catch (err) {
      console.warn(`  - Lỗi khôi phục trạng thái gốc của User A: ${err?.message}`);
    }
  }

  if (cleanupCtx.tempServer && userA?.token) {
    try {
      const res = await userA.api("DELETE", `/api/v1/servers/${cleanupCtx.tempServer.id}`, {
        confirm_name: cleanupCtx.tempServer.name,
      });
      if (res.ok || res.status === 404) {
        console.log(`  - Đã xóa sạch server test tạm "${cleanupCtx.tempServer.name}".`);
        cleanupCtx.tempServer = null;
      } else {
        console.warn(
          `  - Xóa server test tạm trả HTTP ${res.status}: ${JSON.stringify(res.data)}`
        );
      }
    } catch (err) {
      console.warn(`  - Lỗi xóa server test tạm: ${err?.message}`);
    }
  }

  await Promise.allSettled([userA?.close(), userB?.close()]);
  console.log("  - Đã đóng sạch kết nối WebSocket của User A & User B.");
}

async function main() {
  const config = loadE2eConfig();
  const reporter = new TestReporter();

  const userA = new ClientSession({
    label: "User A",
    apiBase: config.apiBase,
    wsBase: config.wsBase,
    identifier: config.userA.identifier,
    password: config.userA.password,
  });

  const userB = new ClientSession({
    label: "User B",
    apiBase: config.apiBase,
    wsBase: config.wsBase,
    identifier: config.userB.identifier,
    password: config.userB.password,
  });

  const cleanupCtx = {
    runStartedAt: Date.now(),
    tempServer: null,
    dmChannelId: null,
    hasPendingDmCall: false,
    userADmMessageIds: new Set(),
    originalUserAStatus: null,
    needRestoreUserAStatus: false,
  };

  console.log("====================================================================");
  console.log(`ZEPHORD E2E RUNNER v0.4.0 (Node ${process.version} — 0 dependencies)`);
  console.log(`Target API : ${config.apiBase}`);
  console.log(`Target WS  : ${config.wsBase}/ws`);
  console.log("====================================================================\n");

  let fatalSetupFailure = false;

  try {
    const authStep = await reporter.step(
      "Setup",
      "Đăng nhập đồng thời User A & User B và mở 2 kết nối WebSocket song song",
      async () => {
        await Promise.all([userA.login(), userB.login()]);
        if (userA.user.id === userB.user.id) {
          throw new Error("USER_A và USER_B đang trỏ tới cùng một UUID tài khoản!");
        }
        await Promise.all([userA.connectWs(), userB.connectWs()]);
      }
    );

    if (!authStep.ok) {
      fatalSetupFailure = true;
      return;
    }

    const serverCtx = await runSuite1CategoriesAndPrivacy({
      userA,
      userB,
      reporter,
      cleanupCtx,
    });

    await runSuite2DeepHistory({
      userA,
      userB,
      reporter,
      serverCtx,
    });

    const dmChannelId = await resolveSharedDmChannel({
      userA,
      userB,
      reporter,
      cleanupCtx,
    });

    await runSuite3DmPins({
      userA,
      userB,
      reporter,
      cleanupCtx,
      dmChannelId,
    });

    await runSuite4DmCallHistory({
      userA,
      userB,
      reporter,
      cleanupCtx,
      dmChannelId,
    });

    await runSuite6DmCallActiveLifecycle({
      userA,
      userB,
      reporter,
      cleanupCtx,
      dmChannelId,
    });

    await runSuite7UploadSecurity({
      userA,
      reporter,
    });

    // Chạy Suite 5 trước khi finally xóa tempServer để User A & User B chắc chắn có server chung nhận WS user_profile_updated
    await runSuite5QuickStatus({
      userA,
      userB,
      reporter,
      cleanupCtx,
    });
  } finally {
    await cleanupResources({ userA, userB, cleanupCtx });
  }

  reporter.printSummary();

  if (fatalSetupFailure || reporter.hasFailures) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(`\n[LỖI NGHIÊM TRỌNG] ${err?.message || err}`);
  process.exit(1);
});
