use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use std::collections::HashSet;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        role::{ChannelPermissionOverwrite, Role},
        server::ServerMemberResponse,
        user::resolve_effective_custom_status,
    },
    permissions::{
        has_permission, highest_role_color, load_channel_perm_context, load_member_perm_context,
        perm,
    },
    routes::permissions::{get_viewable_channel_ids_for_user, spawn_server_broadcast},
    state::AppState,
    ws::protocol::ServerWsEvent,
};

#[derive(Debug, sqlx::FromRow)]
struct TargetMemberProfileRow {
    user_id: Uuid,
    username: String,
    display_name: Option<String>,
    nickname: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    banner_color: String,
    bio: String,
    pronouns: String,
    role: String,
    status: String,
    custom_status_text: String,
    custom_status_emoji: String,
    custom_status_expires_at: Option<chrono::DateTime<chrono::Utc>>,
    profile_accent_color: String,
    created_at: chrono::DateTime<chrono::Utc>,
    timeout_until: Option<chrono::DateTime<chrono::Utc>>,
    server_muted: bool,
    server_deafened: bool,
    is_blocked: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateRoleRequest {
    pub name: String,
    pub color: Option<String>,
    pub permissions: Option<i64>,
    pub position: Option<i32>,
    pub hoist: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRoleRequest {
    pub name: Option<String>,
    pub color: Option<String>,
    pub clear_color: Option<bool>,
    pub permissions: Option<i64>,
    pub position: Option<i32>,
    pub hoist: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ReorderRolesRequest {
    pub role_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct SetMemberRolesRequest {
    pub role_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertOverwriteRequest {
    pub allow_bits: i64,
    pub deny_bits: i64,
}

fn validate_role_color(raw: Option<String>) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(val) => {
            let trimmed = val.trim().to_string();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > 16 {
                return Err(AppError::BadRequest(
                    "Mã màu vai trò không được vượt quá 16 ký tự.".to_string(),
                ));
            }
            Ok(Some(trimmed))
        }
    }
}

pub async fn list_roles(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<Role>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let roles = sqlx::query_as::<_, Role>(
        r#"
        SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
        FROM roles
        WHERE server_id = $1
        ORDER BY position DESC, created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(roles))
}

pub async fn create_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<CreateRoleRequest>,
) -> AppResult<(StatusCode, Json<Role>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_ROLES,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let name = payload.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::BadRequest(
            "Tên vai trò phải từ 1 đến 64 ký tự.".to_string(),
        ));
    }
    if name.eq_ignore_ascii_case("@everyone") {
        return Err(AppError::BadRequest(
            "Không thể tạo thêm vai trò @everyone.".to_string(),
        ));
    }

    let color = match payload.color {
        None => Some("#99AAB5".to_string()),
        some_val => validate_role_color(some_val)?,
    };
    let hoist = payload.hoist.unwrap_or(false);
    let permissions = payload.permissions.unwrap_or(0) & perm::ALL;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::ADMINISTRATOR) {
        let disallowed = permissions & !ctx.base_permissions;
        if disallowed != 0 {
            return Err(AppError::Forbidden(
                "Bạn không thể cấp quyền mà chính bạn không có.".to_string(),
            ));
        }
    }

    let position = payload.position.unwrap_or(1);
    if position <= 0 {
        return Err(AppError::BadRequest(
            "Thứ bậc vai trò tùy chỉnh phải lớn hơn 0.".to_string(),
        ));
    }
    if !ctx.can_manage_position(position) && !ctx.is_owner() {
        return Err(AppError::Forbidden(
            "Không thể tạo vai trò ngang hoặc cao hơn vai trò cao nhất của bạn.".to_string(),
        ));
    }

    let role = sqlx::query_as::<_, Role>(
        r#"
        INSERT INTO roles (server_id, name, color, permissions, position, is_default, hoist)
        VALUES ($1, $2, $3, $4, $5, FALSE, $6)
        RETURNING id, server_id, name, color, permissions, position, is_default, hoist, created_at
        "#,
    )
    .bind(server_id)
    .bind(&name)
    .bind(&color)
    .bind(permissions)
    .bind(position)
    .bind(hoist)
    .fetch_one(&state.pool)
    .await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RolesUpdated { server_id },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "role.create",
            target_type: "role",
            target_id: Some(role.id.to_string()),
            target_name: Some(role.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "color": role.color,
                "hoist": role.hoist,
            }),
        },
    )
    .await;

    Ok((StatusCode::CREATED, Json(role)))
}

pub async fn update_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, role_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateRoleRequest>,
) -> AppResult<Json<Role>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_ROLES,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let existing = ctx
        .server_roles
        .iter()
        .find(|r| r.id == role_id)
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    if !existing.is_default && !ctx.can_manage_position(existing.position) {
        return Err(AppError::Forbidden(
            "Bạn không thể chỉnh sửa vai trò ngang hoặc cao hơn vai trò của mình.".to_string(),
        ));
    }

    let next_name = if existing.is_default {
        existing.name.clone()
    } else if let Some(raw_name) = payload.name {
        let trimmed = raw_name.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 64 {
            return Err(AppError::BadRequest(
                "Tên vai trò phải từ 1 đến 64 ký tự.".to_string(),
            ));
        }
        if trimmed.eq_ignore_ascii_case("@everyone") {
            return Err(AppError::BadRequest(
                "Không thể đổi tên vai trò thành @everyone.".to_string(),
            ));
        }
        trimmed
    } else {
        existing.name.clone()
    };

    let next_color = if existing.is_default || payload.clear_color == Some(true) {
        None
    } else if payload.color.is_some() {
        validate_role_color(payload.color)?
    } else {
        existing.color.clone()
    };

    let next_permissions = if let Some(perms) = payload.permissions {
        let masked = perms & perm::ALL;
        if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::ADMINISTRATOR) {
            let added = masked & !existing.permissions;
            if (added & !ctx.base_permissions) != 0 {
                return Err(AppError::Forbidden(
                    "Bạn không thể cấp quyền mà chính bạn không có.".to_string(),
                ));
            }
        }
        masked
    } else {
        existing.permissions
    };

    let next_position = if existing.is_default {
        0
    } else if let Some(pos) = payload.position {
        if pos <= 0 {
            return Err(AppError::BadRequest(
                "Thứ bậc vai trò tùy chỉnh phải lớn hơn 0.".to_string(),
            ));
        }
        if !ctx.can_manage_position(pos) {
            return Err(AppError::Forbidden(
                "Không thể chuyển vai trò ngang hoặc cao hơn vai trò của bạn.".to_string(),
            ));
        }
        pos
    } else {
        existing.position
    };

    let next_hoist = if existing.is_default {
        false
    } else {
        payload.hoist.unwrap_or(existing.hoist)
    };

    let old_role_name = existing.name.clone();
    let old_role_permissions = existing.permissions;
    let old_role_color = existing.color.clone();

    let updated = sqlx::query_as::<_, Role>(
        r#"
        UPDATE roles
        SET name = $1,
            color = $2,
            permissions = $3,
            position = $4,
            hoist = $5
        WHERE id = $6 AND server_id = $7
        RETURNING id, server_id, name, color, permissions, position, is_default, hoist, created_at
        "#,
    )
    .bind(&next_name)
    .bind(&next_color)
    .bind(next_permissions)
    .bind(next_position)
    .bind(next_hoist)
    .bind(role_id)
    .bind(server_id)
    .fetch_one(&state.pool)
    .await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RolesUpdated { server_id },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "role.update",
            target_type: "role",
            target_id: Some(updated.id.to_string()),
            target_name: Some(updated.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "old_name": old_role_name,
                "new_name": updated.name,
                "permissions_changed": old_role_permissions != updated.permissions,
                "color_changed": old_role_color != updated.color,
            }),
        },
    )
    .await;

    Ok(Json(updated))
}

pub async fn reorder_roles(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<ReorderRolesRequest>,
) -> AppResult<Json<Vec<Role>>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_ROLES,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let mut server_roles = ctx.server_roles.clone();
    server_roles.sort_by(|a, b| b.position.cmp(&a.position).then_with(|| a.created_at.cmp(&b.created_at)));

    let mut seen = HashSet::new();
    for rid in &payload.role_ids {
        if !seen.insert(*rid) {
            return Err(AppError::BadRequest(
                "Danh sách sắp xếp vai trò chứa mục bị trùng lặp.".to_string(),
            ));
        }
    }

    let role_map: std::collections::HashMap<Uuid, &Role> =
        server_roles.iter().map(|r| (r.id, r)).collect();

    let mut ordered_custom_ids: Vec<Uuid> = Vec::new();
    for rid in &payload.role_ids {
        let Some(role) = role_map.get(rid) else {
            return Err(AppError::BadRequest(
                "Một hoặc nhiều vai trò không thuộc máy chủ này.".to_string(),
            ));
        };
        if !role.is_default {
            ordered_custom_ids.push(*rid);
        }
    }

    for role in &server_roles {
        if !role.is_default && !ordered_custom_ids.contains(&role.id) {
            ordered_custom_ids.push(role.id);
        }
    }

    let custom_count = ordered_custom_ids.len() as i32;
    let mut update_ids: Vec<Uuid> = Vec::with_capacity(server_roles.len());
    let mut update_positions: Vec<i32> = Vec::with_capacity(server_roles.len());

    for (idx, rid) in ordered_custom_ids.iter().enumerate() {
        let new_pos = custom_count - (idx as i32);
        let old_pos = role_map[rid].position;
        if old_pos != new_pos
            && (!ctx.can_manage_position(old_pos) || !ctx.can_manage_position(new_pos))
        {
            return Err(AppError::Forbidden(
                "Bạn không thể thay đổi vị trí của vai trò ngang hoặc cao hơn vai trò của bạn."
                    .to_string(),
            ));
        }
        update_ids.push(*rid);
        update_positions.push(new_pos);
    }

    if let Some(everyone) = server_roles.iter().find(|r| r.is_default) {
        update_ids.push(everyone.id);
        update_positions.push(0);
    }

    let mut updated_roles = if !update_ids.is_empty() {
        let mut roles = sqlx::query_as::<_, Role>(
            r#"
            UPDATE roles AS r
            SET position = v.pos
            FROM UNNEST($1::uuid[], $2::int4[]) AS v(id, pos)
            WHERE r.id = v.id AND r.server_id = $3
            RETURNING r.id, r.server_id, r.name, r.color, r.permissions, r.position, r.is_default, r.hoist, r.created_at
            "#,
        )
        .bind(&update_ids)
        .bind(&update_positions)
        .bind(server_id)
        .fetch_all(&state.pool)
        .await?;
        roles.sort_by(|a, b| b.position.cmp(&a.position).then_with(|| a.created_at.cmp(&b.created_at)));
        roles
    } else {
        server_roles
    };
    let _ = &mut updated_roles;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RolesUpdated { server_id },
    );

    Ok(Json(updated_roles))
}

pub async fn delete_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, role_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_ROLES,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let existing = ctx
        .server_roles
        .iter()
        .find(|r| r.id == role_id)
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    if existing.is_default {
        return Err(AppError::BadRequest(
            "Không thể xóa vai trò mặc định @everyone.".to_string(),
        ));
    }

    if !ctx.can_manage_position(existing.position) {
        return Err(AppError::Forbidden(
            "Bạn không thể xóa vai trò ngang hoặc cao hơn vai trò của bạn.".to_string(),
        ));
    }

    let deleted_role_name = existing.name.clone();

    sqlx::query("DELETE FROM roles WHERE id = $1 AND server_id = $2")
        .bind(role_id)
        .bind(server_id)
        .execute(&state.pool)
        .await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RolesUpdated { server_id },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "role.delete",
            target_type: "role",
            target_id: Some(role_id.to_string()),
            target_name: Some(deleted_role_name),
            reason: None,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": role_id,
    })))
}

pub async fn set_member_roles(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<SetMemberRolesRequest>,
) -> AppResult<Json<ServerMemberResponse>> {
    let (actor, target) = tokio::try_join!(
        load_member_perm_context(&state.pool, server_id, auth_user.user_id),
        load_member_perm_context(&state.pool, server_id, target_user_id),
    )?;
    let server_roles = &actor.server_roles;

    actor.ensure_not_timed_out()?;
    actor.ensure_base_perm(
        perm::MANAGE_ROLES,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    if actor.user_id != target.user_id {
        if target.is_owner() && !actor.is_owner() {
            return Err(AppError::Forbidden(
                "Bạn không thể chỉnh sửa vai trò của chủ sở hữu server.".to_string(),
            ));
        }
        if !actor.is_owner() && actor.highest_position <= target.highest_position {
            return Err(AppError::Forbidden(
                "Thành viên này có vai trò ngang hoặc cao hơn bạn.".to_string(),
            ));
        }
    }

    let is_admin_or_owner =
        actor.is_owner() || has_permission(actor.base_permissions, perm::ADMINISTRATOR);

    let mut unique_role_ids: Vec<Uuid> = Vec::new();
    for rid in payload.role_ids {
        if !unique_role_ids.contains(&rid) {
            unique_role_ids.push(rid);
        }
    }

    for rid in &unique_role_ids {
        let role = server_roles
            .iter()
            .find(|r| r.id == *rid)
            .ok_or_else(|| {
                AppError::BadRequest("Một hoặc nhiều vai trò không thuộc server này.".to_string())
            })?;
        if role.is_default {
            return Err(AppError::BadRequest(
                "Không thể gán thủ công vai trò @everyone.".to_string(),
            ));
        }
    }

    let prev_set: HashSet<Uuid> = target.member_role_ids.iter().copied().collect();
    let next_set: HashSet<Uuid> = unique_role_ids.iter().copied().collect();

    if !is_admin_or_owner {
        for added_id in next_set.difference(&prev_set) {
            if let Some(role) = server_roles.iter().find(|r| r.id == *added_id) {
                if !actor.can_manage_position(role.position) {
                    return Err(AppError::Forbidden(
                        "Bạn không thể gán vai trò ngang hoặc cao hơn vai trò của bạn.".to_string(),
                    ));
                }
                if (role.permissions & !actor.base_permissions) != 0 {
                    return Err(AppError::Forbidden(
                        "Bạn không thể gán vai trò chứa quyền hạn mà chính bạn không sở hữu."
                            .to_string(),
                    ));
                }
            }
        }

        for removed_id in prev_set.difference(&next_set) {
            if let Some(role) = server_roles.iter().find(|r| r.id == *removed_id) {
                if !actor.can_manage_position(role.position) {
                    return Err(AppError::Forbidden(
                        "Bạn không thể gỡ vai trò ngang hoặc cao hơn vai trò của bạn.".to_string(),
                    ));
                }
                if (role.permissions & !actor.base_permissions) != 0 {
                    return Err(AppError::Forbidden(
                        "Bạn không thể gỡ vai trò chứa quyền hạn mà chính bạn không sở hữu."
                            .to_string(),
                    ));
                }
            }
        }
    }

    let update_roles_fut = sqlx::query(
        r#"
        WITH deleted AS (
            DELETE FROM member_roles
            WHERE server_id = $1
              AND user_id = $2
              AND NOT (role_id = ANY($3::uuid[]))
        )
        INSERT INTO member_roles (server_id, user_id, role_id)
        SELECT $1, $2, UNNEST($3::uuid[])
        ON CONFLICT (server_id, user_id, role_id) DO NOTHING
        "#,
    )
    .bind(server_id)
    .bind(target_user_id)
    .bind(&unique_role_ids)
    .execute(&state.pool);

    let profile_fut = sqlx::query_as::<_, TargetMemberProfileRow>(
        r#"
        SELECT
            u.id AS user_id,
            u.username,
            u.display_name,
            sm.nickname,
            u.avatar_url,
            u.banner_url,
            u.banner_color,
            u.bio,
            u.pronouns,
            sm.role,
            u.status,
            u.custom_status_text,
            u.custom_status_emoji,
            u.custom_status_expires_at,
            u.profile_accent_color,
            u.created_at,
            sm.timeout_until,
            sm.server_muted,
            sm.server_deafened,
            EXISTS(
                SELECT 1 FROM user_blocks ub
                WHERE (ub.blocker_id = u.id AND ub.blocked_id = $3)
                   OR (ub.blocker_id = $3 AND ub.blocked_id = u.id)
            ) AS is_blocked
        FROM server_members sm
        INNER JOIN users u ON u.id = sm.user_id
        WHERE sm.server_id = $1 AND sm.user_id = $2
        "#,
    )
    .bind(server_id)
    .bind(target_user_id)
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool);

    let (_, profile_opt) = tokio::try_join!(update_roles_fut, profile_fut)?;
    let row = profile_opt
        .ok_or_else(|| AppError::NotFound("Không tìm thấy thành viên trong server.".to_string()))?;

    let role_color = highest_role_color(server_roles, &unique_role_ids);
    let status = if state.ws_hub.is_user_online(row.user_id) && row.status != "offline" {
        row.status
    } else {
        "offline".to_string()
    };
    let activity = if row.is_blocked {
        None
    } else {
        state.ws_hub.get_visible_activity(row.user_id, &status)
    };

    let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
        resolve_effective_custom_status(
            row.custom_status_text,
            row.custom_status_emoji,
            row.custom_status_expires_at,
        );

    let member = ServerMemberResponse {
        user_id: row.user_id,
        username: row.username,
        display_name: row.display_name,
        nickname: row.nickname,
        avatar_url: row.avatar_url,
        banner_url: row.banner_url,
        banner_color: row.banner_color,
        bio: row.bio,
        pronouns: row.pronouns,
        role: row.role,
        status,
        custom_status_text,
        custom_status_emoji,
        custom_status_expires_at,
        profile_accent_color: row.profile_accent_color,
        activity,
        created_at: row.created_at,
        role_ids: unique_role_ids,
        role_color,
        timeout_until: row.timeout_until,
        server_muted: row.server_muted,
        server_deafened: row.server_deafened,
    };

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::MemberRolesUpdated {
            server_id,
            user_id: target_user_id,
            role_ids: member.role_ids.clone(),
            role_color: member.role_color.clone(),
        },
    );

    let added_roles: Vec<String> = next_set
        .difference(&prev_set)
        .filter_map(|rid| server_roles.iter().find(|r| r.id == *rid).map(|r| r.name.clone()))
        .collect();
    let removed_roles: Vec<String> = prev_set
        .difference(&next_set)
        .filter_map(|rid| server_roles.iter().find(|r| r.id == *rid).map(|r| r.name.clone()))
        .collect();
    let target_label = member
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&member.username)
        .to_string();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "member.role_update",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name: Some(target_label),
            reason: None,
            metadata: serde_json::json!({
                "added_roles": added_roles,
                "removed_roles": removed_roles,
            }),
        },
    )
    .await;

    Ok(Json(member))
}

pub async fn list_server_overwrites(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ChannelPermissionOverwrite>>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if !ctx.is_owner()
        && !has_permission(ctx.base_permissions, perm::MANAGE_ROLES)
        && !has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }

    let viewable_ids: Vec<Uuid> =
        get_viewable_channel_ids_for_user(&state.pool, auth_user.user_id, Some(server_id))
            .await?
            .into_iter()
            .collect();

    if viewable_ids.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let overwrites = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        SELECT cpo.channel_id, cpo.role_id, cpo.allow_bits, cpo.deny_bits
        FROM channel_permission_overwrites cpo
        INNER JOIN channels c ON c.id = cpo.channel_id
        WHERE c.server_id = $1
          AND cpo.channel_id = ANY($2)
        "#,
    )
    .bind(server_id)
    .bind(&viewable_ids)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(overwrites))
}

pub async fn list_overwrites(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<Vec<ChannelPermissionOverwrite>>> {
    let (_channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }

    let overwrites = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        SELECT channel_id, role_id, allow_bits, deny_bits
        FROM channel_permission_overwrites
        WHERE channel_id = $1
        "#,
    )
    .bind(channel_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(overwrites))
}

pub async fn upsert_overwrite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((channel_id, role_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpsertOverwriteRequest>,
) -> AppResult<Json<ChannelPermissionOverwrite>> {
    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;

    let is_admin_or_owner =
        ctx.is_owner() || has_permission(ctx.base_permissions, perm::ADMINISTRATOR);

    if !is_admin_or_owner && !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền truy cập kênh này.".to_string(),
        ));
    }

    if !is_admin_or_owner && !has_permission(ctx.base_permissions, perm::MANAGE_ROLES) {
        return Err(AppError::Forbidden(
            "Bạn cần quyền Quản lý vai trò để chỉnh sửa quyền ghi đè của vai trò trên kênh."
                .to_string(),
        ));
    }

    let target_role = ctx
        .server_roles
        .iter()
        .find(|r| r.id == role_id)
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let allow_bits = payload.allow_bits & perm::ALL;
    let deny_bits = (payload.deny_bits & perm::ALL) & !allow_bits;

    if !is_admin_or_owner {
        if !target_role.is_default && !ctx.can_manage_position(target_role.position) {
            return Err(AppError::Forbidden(
                "Bạn không thể chỉnh sửa quyền cho vai trò có thứ bậc cao hơn hoặc bằng bạn."
                    .to_string(),
            ));
        }

        let existing_ow = sqlx::query_as::<_, ChannelPermissionOverwrite>(
            r#"
            SELECT channel_id, role_id, allow_bits, deny_bits
            FROM channel_permission_overwrites
            WHERE channel_id = $1 AND role_id = $2
            "#,
        )
        .bind(channel_id)
        .bind(role_id)
        .fetch_optional(&state.pool)
        .await?;

        let old_allow = existing_ow.as_ref().map_or(0, |ow| ow.allow_bits & perm::ALL);
        let old_deny = existing_ow.as_ref().map_or(0, |ow| ow.deny_bits & perm::ALL);

        if target_role.is_default
            && (old_deny & perm::VIEW_CHANNEL) != 0
            && (deny_bits & perm::VIEW_CHANNEL) == 0
        {
            let can_manage_channels = has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
                || has_permission(ch_perms, perm::MANAGE_CHANNELS);
            if !has_permission(ctx.base_permissions, perm::MANAGE_ROLES) || !can_manage_channels {
                return Err(AppError::Forbidden(
                    "Bạn cần đồng thời có quyền Quản lý vai trò và Quản lý kênh để gỡ hạn chế xem kênh riêng tư."
                        .to_string(),
                ));
            }
        }

        let server_level_mask = perm::ADMINISTRATOR
            | perm::MANAGE_SERVER
            | perm::MANAGE_ROLES
            | perm::KICK_MEMBERS
            | perm::BAN_MEMBERS
            | perm::TIMEOUT_MEMBERS;
        let caller_owned_perms = ((ch_perms & !server_level_mask)
            | (ch_perms & ctx.base_permissions & server_level_mask))
            & !perm::ADMINISTRATOR;

        let changed_bits = (allow_bits ^ old_allow) | (deny_bits ^ old_deny);
        if (changed_bits & !caller_owned_perms) != 0 {
            return Err(AppError::Forbidden(
                "Bạn không thể thay đổi quyền kênh mà chính bạn không sở hữu.".to_string(),
            ));
        }
    }

    let overwrite = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        INSERT INTO channel_permission_overwrites (channel_id, role_id, allow_bits, deny_bits)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (channel_id, role_id)
        DO UPDATE SET allow_bits = EXCLUDED.allow_bits, deny_bits = EXCLUDED.deny_bits
        RETURNING channel_id, role_id, allow_bits, deny_bits
        "#,
    )
    .bind(channel_id)
    .bind(role_id)
    .bind(allow_bits)
    .bind(deny_bits)
    .fetch_one(&state.pool)
    .await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        channel.server_id,
        ServerWsEvent::ChannelPermissionsUpdated {
            server_id: channel.server_id,
            channel_id,
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id: channel.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "channel.overwrite_update",
            target_type: "channel",
            target_id: Some(channel_id.to_string()),
            target_name: Some(channel.name),
            reason: None,
            metadata: serde_json::json!({
                "role_id": role_id,
                "role_name": target_role.name,
                "allow_bits": allow_bits,
                "deny_bits": deny_bits,
            }),
        },
    )
    .await;

    Ok(Json(overwrite))
}
