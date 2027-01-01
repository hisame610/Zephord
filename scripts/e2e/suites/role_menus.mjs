import crypto from "node:crypto";
import { assert, assertStatus } from "../lib/client.mjs";

const PERM_MANAGE_MESSAGES = 1 << 7;

/**
 * Suite 15 — Vai trò tự chọn (Self-Assign Role Menus):
 *   1) Tạo 3 vai trò trang trí an toàn (Alpha, Beta, Gamma) + 1 vai trò điều hành (ModRole có MANAGE_MESSAGES);
 *      chặn đưa ModRole / @everyone vào bảng (400), chặn title rỗng / items rỗng / trùng role_id / selection_mode sai (400),
 *      chặn cross-server role_id (404) & chặn User B tạo bảng (403).
 *   2) User A tạo bảng chế độ single gồm Alpha & Beta (201) -> User B nhận WS role_menu_created,
 *      GET /role-menus thấy đủ 2 mục, User B bị chặn PATCH / DELETE (403).
 *   3) User B toggle Alpha -> assigned: true, member_role_ids chứa Alpha + nhận WS member_roles_updated;
 *      toggle tiếp Beta -> assigned: true, removed_role_ids chứa Alpha (chứng minh chế độ single nguyên tử);
 *      toggle lại Beta -> assigned: false, gỡ sạch Beta.
 *   4) Chống leo thang đặc quyền động: User A tạo bảng multiple chứa Gamma (ban đầu an toàn -> 201),
 *      sau đó nâng quyền Gamma thêm MANAGE_MESSAGES qua PATCH /roles -> GET /role-menus báo is_assignable: false
 *      và User B gọi POST /toggle với Gamma bị chặn cứng 403.
 *   5) User A PATCH đổi tiêu đề bảng -> User B nhận WS role_menu_updated; User A DELETE xóa bảng ->
 *      User B nhận WS role_menu_deleted; Audit Logs ghi đủ role_menu.create/update/delete dưới ?category=role
 *      & ?action_prefix=role_menu (không lẫn vào ?category=server).
 */
export async function runSuite15RoleMenus({ userA, userB, reporter }) {
  const SUITE = "Suite 15";

  let tempServerId = null;
  let tempServerName = null;
  let everyoneRoleId = null;
  let alphaRole = null;
  let betaRole = null;
  let gammaRole = null;
  let modRole = null;
  let singleMenu = null;
  let multiMenu = null;

  try {
    const setupStep = await reporter.step(
      SUITE,
      "Tạo server test tạm riêng cho Suite 15, mời User B và khởi tạo các vai trò Alpha, Beta, Gamma & ModRole",
      async () => {
        tempServerName = `E2E-RoleMenus-${Date.now().toString(36)}`;
        const srvRes = await userA.api("POST", "/api/v1/servers", {
          name: tempServerName,
        });
        assertStatus(srvRes, 201, "POST /api/v1/servers (Suite 15)");
        tempServerId = srvRes.data?.id;
        tempServerName = srvRes.data?.name || tempServerName;
        assert(tempServerId, "Server test tạm Suite 15 thiếu id", {
          responseBody: srvRes.data,
        });

        const invRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/invites`,
          {}
        );
        assertStatus(invRes, [200, 201], "POST /invites (Suite 15)");
        const joinRes = await userB.api(
          "POST",
          `/api/v1/invites/${invRes.data?.code}/join`,
          {}
        );
        assertStatus(joinRes, 200, "User B tham gia server test Suite 15");

        const rolesListRes = await userA.api(
          "GET",
          `/api/v1/servers/${tempServerId}/roles`
        );
        assertStatus(rolesListRes, 200, "GET /roles (Suite 15)");
        everyoneRoleId =
          rolesListRes.data?.find((r) => r.is_default === true)?.id ?? null;

        const [rAlpha, rBeta, rGamma, rMod] = await Promise.all([
          userA.api("POST", `/api/v1/servers/${tempServerId}/roles`, {
            name: "Alpha",
            color: "#A855F7",
            permissions: 0,
            position: 1,
          }),
          userA.api("POST", `/api/v1/servers/${tempServerId}/roles`, {
            name: "Beta",
            color: "#EC4899",
            permissions: 0,
            position: 2,
          }),
          userA.api("POST", `/api/v1/servers/${tempServerId}/roles`, {
            name: "Gamma",
            color: "#38BDF8",
            permissions: 0,
            position: 3,
          }),
          userA.api("POST", `/api/v1/servers/${tempServerId}/roles`, {
            name: "ModRole",
            color: "#EF4444",
            permissions: PERM_MANAGE_MESSAGES,
            position: 4,
          }),
        ]);
        assertStatus(rAlpha, 201, "Tạo vai trò Alpha");
        assertStatus(rBeta, 201, "Tạo vai trò Beta");
        assertStatus(rGamma, 201, "Tạo vai trò Gamma");
        assertStatus(rMod, 201, "Tạo vai trò ModRole (MANAGE_MESSAGES)");

        alphaRole = rAlpha.data;
        betaRole = rBeta.data;
        gammaRole = rGamma.data;
        modRole = rMod.data;
      }
    );
    if (!setupStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 1. VALIDATION ĐẦU VÀO, CHẶN VAI TRÒ QUẢN TRỊ & RBAC CHẶN USER B
    // ─────────────────────────────────────────────────────────────────────────
    const validationStep = await reporter.step(
      SUITE,
      "Chặn đưa ModRole / @everyone vào bảng (400), chặn title rỗng / items rỗng / trùng role_id (400), cross-server role_id (404) & chặn User B tạo bảng (403)",
      async () => {
        const modInMenuRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Bảng chứa vai trò điều hành",
            selection_mode: "multiple",
            items: [{ role_id: modRole.id, label: "Nhận quyền Mod" }],
          }
        );
        assertStatus(
          modInMenuRes,
          400,
          "Đưa ModRole có MANAGE_MESSAGES vào bảng tự chọn phải trả 400"
        );

        if (everyoneRoleId) {
          const everyoneInMenuRes = await userA.api(
            "POST",
            `/api/v1/servers/${tempServerId}/role-menus`,
            {
              title: "Bảng chứa @everyone",
              selection_mode: "multiple",
              items: [{ role_id: everyoneRoleId }],
            }
          );
          assertStatus(
            everyoneInMenuRes,
            400,
            "Đưa @everyone vào bảng tự chọn phải trả 400"
          );
        }

        const emptyTitleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "   ",
            items: [{ role_id: alphaRole.id }],
          }
        );
        assertStatus(emptyTitleRes, 400, "Tiêu đề rỗng phải trả 400");

        const emptyItemsRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Bảng rỗng mục",
            items: [],
          }
        );
        assertStatus(emptyItemsRes, 400, "Danh sách items rỗng phải trả 400");

        const dupRoleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Bảng trùng vai trò",
            items: [{ role_id: alphaRole.id }, { role_id: alphaRole.id }],
          }
        );
        assertStatus(dupRoleRes, 400, "Trùng role_id trong items phải trả 400");

        const badModeRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Bảng sai chế độ",
            selection_mode: "invalid_mode",
            items: [{ role_id: alphaRole.id }],
          }
        );
        assertStatus(
          badModeRes,
          400,
          "selection_mode ngoài single/multiple phải trả 400"
        );

        const foreignRoleRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Cross-server role IDOR",
            items: [{ role_id: crypto.randomUUID() }],
          }
        );
        assertStatus(
          foreignRoleRes,
          404,
          "role_id không thuộc máy chủ phải trả 404"
        );

        const userBCreateRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "User B cố tạo bảng trái phép",
            items: [{ role_id: alphaRole.id }],
          }
        );
        assertStatus(
          userBCreateRes,
          403,
          "User B không có MANAGE_ROLES phải bị chặn 403 khi tạo bảng"
        );
      }
    );
    if (!validationStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 2. USER A TẠO BẢNG SINGLE (201), WS role_menu_created & GET /role-menus
    // ─────────────────────────────────────────────────────────────────────────
    const createSingleStep = await reporter.step(
      SUITE,
      "User A tạo bảng chế độ single gồm Alpha & Beta (201), User B nhận WS role_menu_created, GET /role-menus thấy đủ 2 mục & bị chặn PATCH/DELETE (403)",
      async () => {
        const markB = userB.mark();
        const createRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "  Chọn Màu Tên Yêu Thích 🎨  ",
            description: "  Chỉ được giữ tối đa 1 màu tên trong bảng này.  ",
            selection_mode: "single",
            position: 0,
            items: [
              {
                role_id: alphaRole.id,
                label: "Tím Huyền Bí",
                emoji: "🟣",
                description: "Màu tím đặc trưng Zephord",
              },
              {
                role_id: betaRole.id,
                label: "Hồng Ánh Sao",
                emoji: "🌸",
                description: "Màu hồng nổi bật",
              },
            ],
          }
        );
        assertStatus(createRes, 201, "User A POST /role-menus (single)");
        singleMenu = createRes.data;
        assert(
          singleMenu?.id &&
            singleMenu.server_id === tempServerId &&
            singleMenu.title === "Chọn Màu Tên Yêu Thích 🎨" &&
            singleMenu.selection_mode === "single" &&
            Array.isArray(singleMenu.items) &&
            singleMenu.items.length === 2 &&
            singleMenu.items[0].role_id === alphaRole.id &&
            singleMenu.items[0].is_assignable === true &&
            singleMenu.items[1].role_id === betaRole.id &&
            singleMenu.items[1].is_assignable === true,
          "Phản hồi RoleMenuResponse khi tạo bảng single lệch hợp đồng",
          { responseBody: singleMenu }
        );

        const wsCreated = await userB.waitForEvent(
          "role_menu_created",
          (ev) =>
            ev.server_id === tempServerId && ev.menu?.id === singleMenu.id,
          8000,
          markB
        );
        assert(
          wsCreated.menu?.items?.length === 2 &&
            wsCreated.menu.items.every((i) => i.assigned === false),
          "WS role_menu_created không chứa đủ 2 mục với assigned: false",
          { wsPayload: wsCreated }
        );

        const listRes = await userB.api(
          "GET",
          `/api/v1/servers/${tempServerId}/role-menus`
        );
        assertStatus(listRes, 200, "User B GET /role-menus");
        const fetched = listRes.data?.find((m) => m.id === singleMenu.id);
        assert(
          fetched &&
            fetched.items?.length === 2 &&
            fetched.items.some((i) => i.role_id === alphaRole.id) &&
            fetched.items.some((i) => i.role_id === betaRole.id),
          "User B GET /role-menus không thấy đủ 2 mục Alpha & Beta",
          { responseBody: listRes.data }
        );

        const [bPatchRes, bDelRes] = await Promise.all([
          userB.api(
            "PATCH",
            `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}`,
            { title: "User B sửa trộm bảng" }
          ),
          userB.api(
            "DELETE",
            `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}`
          ),
        ]);
        assertStatus(bPatchRes, 403, "User B PATCH bảng phải bị chặn 403");
        assertStatus(bDelRes, 403, "User B DELETE bảng phải bị chặn 403");
      }
    );
    if (!createSingleStep.ok || !singleMenu?.id) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 3. USER B TOGGLE CHẾ ĐỘ SINGLE NGUYÊN TỬ + ĐỒNG BỘ WS member_roles_updated
    // ─────────────────────────────────────────────────────────────────────────
    const toggleSingleStep = await reporter.step(
      SUITE,
      "User B toggle Alpha (assigned: true), toggle Beta (gỡ Alpha nguyên tử trong removed_role_ids) & toggle lại Beta (gỡ sạch Beta) kèm WS member_roles_updated",
      async () => {
        // 3.1 Toggle Alpha -> assigned: true
        const markAlphaA = userA.mark();
        const toggleAlphaRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}/toggle`,
          { role_id: alphaRole.id }
        );
        assertStatus(toggleAlphaRes, 200, "User B toggle Alpha lần 1");
        assert(
          toggleAlphaRes.data?.menu_id === singleMenu.id &&
            toggleAlphaRes.data?.role_id === alphaRole.id &&
            toggleAlphaRes.data?.assigned === true &&
            Array.isArray(toggleAlphaRes.data?.removed_role_ids) &&
            toggleAlphaRes.data.removed_role_ids.length === 0 &&
            toggleAlphaRes.data?.member_role_ids?.includes(alphaRole.id),
          "Toggle Alpha chưa gán đúng Alpha cho User B",
          { responseBody: toggleAlphaRes.data }
        );

        const wsRolesAlpha = await userA.waitForEvent(
          "member_roles_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.user_id === userB.user.id &&
            Array.isArray(ev.role_ids) &&
            ev.role_ids.includes(alphaRole.id),
          8000,
          markAlphaA
        );
        assert(
          wsRolesAlpha.role_color === "#A855F7",
          "WS member_roles_updated sau khi nhận Alpha chưa cập nhật role_color",
          { wsPayload: wsRolesAlpha }
        );

        // 3.2 Toggle Beta trong bảng single -> gỡ Alpha nguyên tử, gán Beta
        const markBetaA = userA.mark();
        const toggleBetaRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}/toggle`,
          { role_id: betaRole.id }
        );
        assertStatus(toggleBetaRes, 200, "User B toggle Beta (chuyển single)");
        assert(
          toggleBetaRes.data?.assigned === true &&
            toggleBetaRes.data?.removed_role_ids?.includes(alphaRole.id) &&
            toggleBetaRes.data?.member_role_ids?.includes(betaRole.id) &&
            !toggleBetaRes.data?.member_role_ids?.includes(alphaRole.id),
          "Chế độ single không gỡ nguyên tử Alpha khi User B chọn Beta",
          { responseBody: toggleBetaRes.data }
        );

        await userA.waitForEvent(
          "member_roles_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.user_id === userB.user.id &&
            ev.role_ids?.includes(betaRole.id) &&
            !ev.role_ids?.includes(alphaRole.id),
          8000,
          markBetaA
        );

        // Kiểm tra cờ assigned trên GET /role-menus của User B
        const listAfterBeta = await userB.api(
          "GET",
          `/api/v1/servers/${tempServerId}/role-menus`
        );
        assertStatus(listAfterBeta, 200, "User B GET /role-menus sau khi chọn Beta");
        const menuForB = listAfterBeta.data?.find((m) => m.id === singleMenu.id);
        const alphaItemB = menuForB?.items?.find((i) => i.role_id === alphaRole.id);
        const betaItemB = menuForB?.items?.find((i) => i.role_id === betaRole.id);
        assert(
          alphaItemB?.assigned === false && betaItemB?.assigned === true,
          "Cờ assigned của Alpha/Beta trên GET /role-menus không khớp trạng thái thực",
          { responseBody: menuForB }
        );

        // 3.3 Toggle lại Beta -> assigned: false, gỡ sạch Beta
        const toggleRemoveBetaRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}/toggle`,
          { role_id: betaRole.id }
        );
        assertStatus(toggleRemoveBetaRes, 200, "User B toggle bỏ chọn Beta");
        assert(
          toggleRemoveBetaRes.data?.assigned === false &&
            toggleRemoveBetaRes.data?.removed_role_ids?.includes(betaRole.id) &&
            !toggleRemoveBetaRes.data?.member_role_ids?.includes(betaRole.id),
          "Toggle lại Beta chưa gỡ sạch Beta khỏi member_role_ids",
          { responseBody: toggleRemoveBetaRes.data }
        );
      }
    );
    if (!toggleSingleStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 4. KIỂM CHỨNG CHỐNG LEO THANG ĐẶC QUYỀN ĐỘNG (LỚP BẢO VỆ THỨ 2)
    // ─────────────────────────────────────────────────────────────────────────
    const escalationStep = await reporter.step(
      SUITE,
      "Chống leo thang đặc quyền động: bảng multiple chứa Gamma ban đầu an toàn -> nâng quyền Gamma thêm MANAGE_MESSAGES -> GET báo is_assignable: false & POST /toggle chặn cứng 403",
      async () => {
        const createMultiRes = await userA.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus`,
          {
            title: "Bảng Sở Thích Đa Lựa Chọn",
            selection_mode: "multiple",
            position: 1,
            items: [
              {
                role_id: gammaRole.id,
                label: "Gamma An Toàn",
                emoji: "💎",
              },
            ],
          }
        );
        assertStatus(
          createMultiRes,
          201,
          "User A tạo bảng multiple chứa Gamma khi Gamma chưa có quyền điều hành"
        );
        multiMenu = createMultiRes.data;
        assert(
          multiMenu?.id && multiMenu.items?.[0]?.is_assignable === true,
          "Gamma ban đầu phải có is_assignable === true",
          { responseBody: multiMenu }
        );

        // Admin nâng quyền vai trò Gamma thêm MANAGE_MESSAGES sau khi bảng đã tồn tại
        const escalateRoleRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/roles/${gammaRole.id}`,
          { permissions: PERM_MANAGE_MESSAGES }
        );
        assertStatus(
          escalateRoleRes,
          200,
          "User A PATCH nâng quyền Gamma thêm MANAGE_MESSAGES"
        );

        // GET /role-menus phải tự tính động is_assignable: false
        const listAfterEscalate = await userB.api(
          "GET",
          `/api/v1/servers/${tempServerId}/role-menus`
        );
        assertStatus(
          listAfterEscalate,
          200,
          "User B GET /role-menus sau khi Gamma được nâng quyền"
        );
        const fetchedMulti = listAfterEscalate.data?.find(
          (m) => m.id === multiMenu.id
        );
        const gammaItem = fetchedMulti?.items?.find(
          (i) => i.role_id === gammaRole.id
        );
        assert(
          gammaItem?.is_assignable === false,
          "LỖ HỔNG: GET /role-menus vẫn báo is_assignable: true cho vai trò đã nâng quyền điều hành!",
          { responseBody: fetchedMulti }
        );

        // User B cố bấm toggle Gamma -> bị chặn cứng 403
        const blockedToggleRes = await userB.api(
          "POST",
          `/api/v1/servers/${tempServerId}/role-menus/${multiMenu.id}/toggle`,
          { role_id: gammaRole.id }
        );
        assertStatus(
          blockedToggleRes,
          403,
          "LỖ HỔNG LEO THANG ĐẶC QUYỀN: User B tự nhận vai trò đã nâng quyền MANAGE_MESSAGES phải bị chặn 403!"
        );
      }
    );
    if (!escalationStep.ok) return;

    // ─────────────────────────────────────────────────────────────────────────
    // 5. PATCH / DELETE BẢNG, WS role_menu_updated / role_menu_deleted & AUDIT LOGS
    // ─────────────────────────────────────────────────────────────────────────
    await reporter.step(
      SUITE,
      "User A PATCH đổi tiêu đề bảng (WS role_menu_updated), DELETE xóa bảng (WS role_menu_deleted) & xác minh Audit Logs role_menu.*",
      async () => {
        const markUpdateB = userB.mark();
        const patchRes = await userA.api(
          "PATCH",
          `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}`,
          {
            title: "Bảng Màu Tên Chính Thức ✨",
            description: null,
          }
        );
        assertStatus(patchRes, 200, "User A PATCH /role-menus/{id}");
        assert(
          patchRes.data?.title === "Bảng Màu Tên Chính Thức ✨" &&
            patchRes.data?.description === null,
          "PATCH /role-menus chưa cập nhật đúng title và xóa description",
          { responseBody: patchRes.data }
        );

        const wsUpdated = await userB.waitForEvent(
          "role_menu_updated",
          (ev) =>
            ev.server_id === tempServerId &&
            ev.menu?.id === singleMenu.id &&
            ev.menu?.title === "Bảng Màu Tên Chính Thức ✨",
          8000,
          markUpdateB
        );
        assert(
          wsUpdated.menu?.description === null,
          "WS role_menu_updated chưa phản ánh description = null",
          { wsPayload: wsUpdated }
        );

        const markDeleteB = userB.mark();
        const delRes = await userA.api(
          "DELETE",
          `/api/v1/servers/${tempServerId}/role-menus/${singleMenu.id}`
        );
        assertStatus(delRes, 200, "User A DELETE /role-menus/{id}");
        assert(
          delRes.data?.deleted === true && delRes.data?.id === singleMenu.id,
          "Phản hồi DELETE /role-menus không đúng hợp đồng { deleted: true, id }",
          { responseBody: delRes.data }
        );

        await userB.waitForEvent(
          "role_menu_deleted",
          (ev) =>
            ev.server_id === tempServerId && ev.menu_id === singleMenu.id,
          8000,
          markDeleteB
        );

        const [roleAuditRes, prefixAuditRes, serverAuditRes] =
          await Promise.all([
            userA.api(
              "GET",
              `/api/v1/servers/${tempServerId}/audit-logs?category=role&limit=30`
            ),
            userA.api(
              "GET",
              `/api/v1/servers/${tempServerId}/audit-logs?action_prefix=role_menu&limit=30`
            ),
            userA.api(
              "GET",
              `/api/v1/servers/${tempServerId}/audit-logs?category=server&limit=30`
            ),
          ]);
        assertStatus(roleAuditRes, 200, "GET /audit-logs?category=role");
        assertStatus(
          prefixAuditRes,
          200,
          "GET /audit-logs?action_prefix=role_menu"
        );
        assertStatus(serverAuditRes, 200, "GET /audit-logs?category=server");

        const roleLogs = roleAuditRes.data?.logs ?? [];
        const prefixLogs = prefixAuditRes.data?.logs ?? [];
        const serverLogs = serverAuditRes.data?.logs ?? [];

        assert(
          roleLogs.some(
            (l) =>
              l.action_type === "role_menu.create" &&
              l.target_id === singleMenu.id
          ) &&
            roleLogs.some(
              (l) =>
                l.action_type === "role_menu.update" &&
                l.target_id === singleMenu.id
            ) &&
            roleLogs.some(
              (l) =>
                l.action_type === "role_menu.delete" &&
                l.target_id === singleMenu.id
            ),
          "Audit Logs (?category=role) thiếu bản ghi role_menu.create / update / delete",
          { responseBody: roleLogs }
        );
        assert(
          prefixLogs.length >= 3 &&
            prefixLogs.every((l) => l.action_type?.startsWith("role_menu.")),
          "Audit Logs (?action_prefix=role_menu) lọc sai action_type",
          { responseBody: prefixLogs }
        );
        assert(
          !serverLogs.some((l) => l.action_type?.startsWith("role_menu.")),
          "Audit Logs (?category=server) bị trộn nhầm bản ghi role_menu.*",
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
