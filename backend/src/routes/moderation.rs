use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{role::ServerBanResponse, server::ServerMemberResponse},
    permissions::{
        build_member_response, has_permission, load_channel_perm_context, load_member_perm_context,
        perm,
    },
    routes::{
        friends::check_block_relationship,
        permissions::{get_channel_viewer_ids, get_server_member_ids},
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

#[derive(Debug, Deserialize, Default)]
pub struct ModerationReasonRequest {
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TimeoutRequest {
    pub duration_seconds: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct VoiceModerationRequest {
    pub server_muted: Option<bool>,
    pub server_deafened: Option<bool>,
    pub move_to_channel_id: Option<Uuid>,
}

const MAX_TIMEOUT_SECONDS: i64 = 28 * 24 * 3600;

pub async fn kick_member(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
    payload: Option<Json<ModerationReasonRequest>>,
) -> AppResult<Json<serde_json::Value>> {
    let (actor, target) = tokio::try_join!(
        load_member_perm_context(&state.pool, server_id, auth_user.user_id),
        load_member_perm_context(&state.pool, server_id, target_user_id),
    )?;

    actor.ensure_not_timed_out()?;
    actor.ensure_base_perm(
        perm::KICK_MEMBERS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;
    actor.can_moderate_target(&target)?;

    let reason = payload
        .and_then(|Json(p)| p.reason)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let removed_voice = state
        .ws_hub
        .remove_voice_state_if_server(target_user_id, server_id);
    let member_ids = get_server_member_ids(&state.pool, server_id).await?;

    if let Some(prev_voice) = removed_voice {
        let voice_viewers =
            get_channel_viewer_ids(&state.pool, server_id, prev_voice.channel_id)
                .await
                .unwrap_or_default();
        state.ws_hub.broadcast_to_users(
            &voice_viewers,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: None,
                user_id: target_user_id,
                state: None,
            },
        );
    }

    let reason_for_log = reason.clone();
    let event = ServerWsEvent::MemberRemoved {
        server_id,
        user_id: target_user_id,
        action: "kick".to_string(),
        reason,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &event);
    state.ws_hub.send_to_user(target_user_id, &event);

    let target_name = sqlx::query_scalar::<_, String>(
        "SELECT COALESCE(NULLIF(BTRIM(display_name), ''), username) FROM users WHERE id = $1",
    )
    .bind(target_user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "member.kick",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name,
            reason: reason_for_log,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "kicked": true,
        "user_id": target_user_id,
    })))
}

pub async fn list_bans(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ServerBanResponse>>> {
    let actor = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    actor.ensure_base_perm(
        perm::BAN_MEMBERS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let bans = sqlx::query_as::<_, ServerBanResponse>(
        r#"
        SELECT
            b.server_id,
            b.user_id,
            u.username,
            u.display_name,
            u.avatar_url,
            b.banned_by,
            b.reason,
            b.created_at
        FROM server_bans b
        INNER JOIN users u ON u.id = b.user_id
        WHERE b.server_id = $1
        ORDER BY b.created_at DESC
        LIMIT 500
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(bans))
}

pub async fn ban_member(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
    payload: Option<Json<ModerationReasonRequest>>,
) -> AppResult<Json<serde_json::Value>> {
    let actor = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    actor.ensure_not_timed_out()?;
    actor.ensure_base_perm(
        perm::BAN_MEMBERS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    if target_user_id == actor.user_id {
        return Err(AppError::BadRequest("Bạn không thể tự cấm chính mình.".to_string()));
    }
    if target_user_id == actor.owner_id {
        return Err(AppError::Forbidden(
            "Bạn không thể cấm chủ sở hữu server.".to_string(),
        ));
    }

    match load_member_perm_context(&state.pool, server_id, target_user_id).await {
        Ok(target) => {
            actor.can_moderate_target(&target)?;
        }
        Err(AppError::Forbidden(_)) => {
            // Target is not currently a member; verify user exists before banning
            let user_exists = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)",
            )
            .bind(target_user_id)
            .fetch_one(&state.pool)
            .await?;
            if !user_exists {
                return Err(AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()));
            }
        }
        Err(other) => return Err(other),
    }

    let reason = payload
        .and_then(|Json(p)| p.reason)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut tx = state.pool.begin().await?;

    sqlx::query(
        r#"
        INSERT INTO server_bans (server_id, user_id, banned_by, reason)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (server_id, user_id)
        DO UPDATE SET banned_by = EXCLUDED.banned_by, reason = EXCLUDED.reason, created_at = NOW()
        "#,
    )
    .bind(server_id)
    .bind(target_user_id)
    .bind(auth_user.user_id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    let removed_voice = state
        .ws_hub
        .remove_voice_state_if_server(target_user_id, server_id);
    let member_ids = get_server_member_ids(&state.pool, server_id).await?;

    if let Some(prev_voice) = removed_voice {
        let voice_viewers =
            get_channel_viewer_ids(&state.pool, server_id, prev_voice.channel_id)
                .await
                .unwrap_or_default();
        state.ws_hub.broadcast_to_users(
            &voice_viewers,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: None,
                user_id: target_user_id,
                state: None,
            },
        );
    }

    let reason_for_log = reason.clone();
    let event = ServerWsEvent::MemberRemoved {
        server_id,
        user_id: target_user_id,
        action: "ban".to_string(),
        reason,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &event);
    state.ws_hub.send_to_user(target_user_id, &event);

    let target_name = sqlx::query_scalar::<_, String>(
        "SELECT COALESCE(NULLIF(BTRIM(display_name), ''), username) FROM users WHERE id = $1",
    )
    .bind(target_user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "member.ban",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name,
            reason: reason_for_log,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "banned": true,
        "user_id": target_user_id,
    })))
}

pub async fn unban_member(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let actor = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    actor.ensure_not_timed_out()?;
    actor.ensure_base_perm(
        perm::BAN_MEMBERS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;

    let deleted = sqlx::query_scalar::<_, Uuid>(
        "DELETE FROM server_bans WHERE server_id = $1 AND user_id = $2 RETURNING user_id",
    )
    .bind(server_id)
    .bind(target_user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Người dùng này không có trong danh sách cấm.".to_string()))?;

    let target_name = sqlx::query_scalar::<_, String>(
        "SELECT COALESCE(NULLIF(BTRIM(display_name), ''), username) FROM users WHERE id = $1",
    )
    .bind(target_user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "member.unban",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name,
            reason: None,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "unbanned": true,
        "user_id": deleted,
    })))
}

pub async fn timeout_member(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<TimeoutRequest>,
) -> AppResult<Json<ServerMemberResponse>> {
    let (actor, target) = tokio::try_join!(
        load_member_perm_context(&state.pool, server_id, auth_user.user_id),
        load_member_perm_context(&state.pool, server_id, target_user_id),
    )?;

    actor.ensure_not_timed_out()?;
    actor.ensure_base_perm(
        perm::TIMEOUT_MEMBERS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;
    actor.can_moderate_target(&target)?;

    let timeout_until = match payload.duration_seconds {
        None => None,
        Some(secs) if secs <= 0 => None,
        Some(secs) => {
            if secs > MAX_TIMEOUT_SECONDS {
                return Err(AppError::BadRequest(
                    "Thời gian tạm khóa tối đa là 28 ngày.".to_string(),
                ));
            }
            Some(Utc::now() + Duration::seconds(secs))
        }
    };

    sqlx::query(
        "UPDATE server_members SET timeout_until = $3 WHERE server_id = $1 AND user_id = $2",
    )
    .bind(server_id)
    .bind(target_user_id)
    .bind(timeout_until)
    .execute(&state.pool)
    .await?;

    let (mut member, member_ids) = tokio::try_join!(
        build_member_response(&state.pool, &state.ws_hub, server_id, target_user_id),
        get_server_member_ids(&state.pool, server_id),
    )?;

    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::MemberUpdated {
            server_id,
            user_id: target_user_id,
            role_ids: member.role_ids.clone(),
            role_color: member.role_color.clone(),
            timeout_until: member.timeout_until,
            server_muted: member.server_muted,
            server_deafened: member.server_deafened,
        },
    );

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
            action_type: "member.timeout",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name: Some(target_label),
            reason: None,
            metadata: serde_json::json!({
                "duration_seconds": payload.duration_seconds,
                "cleared": timeout_until.is_none(),
            }),
        },
    )
    .await;

    if member.activity.is_some() {
        let (blocked_by_me, blocked_by_peer) =
            check_block_relationship(&state.pool, auth_user.user_id, target_user_id).await?;
        if blocked_by_me || blocked_by_peer {
            member.activity = None;
        }
    }

    Ok(Json(member))
}

pub async fn voice_moderation(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, target_user_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<VoiceModerationRequest>,
) -> AppResult<Json<ServerMemberResponse>> {
    let (actor, target) = tokio::try_join!(
        load_member_perm_context(&state.pool, server_id, auth_user.user_id),
        load_member_perm_context(&state.pool, server_id, target_user_id),
    )?;

    actor.ensure_not_timed_out()?;
    actor.can_moderate_target(&target)?;

    let target_current_voice_channel = state
        .ws_hub
        .get_user_voice_state(target_user_id)
        .filter(|vs| vs.server_id == server_id)
        .map(|vs| vs.channel_id);

    let actor_effective_voice_perms = if let Some(current_ch_id) = target_current_voice_channel {
        let (_ch, _ctx, ch_perms) =
            load_channel_perm_context(&state.pool, current_ch_id, auth_user.user_id).await?;
        if !actor.is_owner()
            && !has_permission(actor.base_permissions, perm::ADMINISTRATOR)
            && !has_permission(ch_perms, perm::VIEW_CHANNEL)
        {
            return Err(AppError::Forbidden(
                "Bạn không có quyền truy cập phòng thoại hiện tại của thành viên này.".to_string(),
            ));
        }
        ch_perms
    } else {
        actor.base_permissions
    };

    if payload.server_muted.is_some()
        && !has_permission(actor_effective_voice_perms, perm::MUTE_MEMBERS)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền tắt mic thành viên trong kênh này.".to_string(),
        ));
    }

    if payload.server_deafened.is_some()
        && !has_permission(actor_effective_voice_perms, perm::DEAFEN_MEMBERS)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền tắt loa thành viên trong kênh này.".to_string(),
        ));
    }

    if let Some(target_channel_id) = payload.move_to_channel_id {
        if !has_permission(actor_effective_voice_perms, perm::MOVE_MEMBERS) {
            return Err(AppError::Forbidden(
                "Bạn không có quyền di chuyển thành viên khỏi phòng thoại hiện tại.".to_string(),
            ));
        }

        let ((dest_channel, _actor_dest_ctx, actor_dest_perms), (_dest_ch2, _target_dest_ctx, target_dest_perms)) =
            tokio::try_join!(
                load_channel_perm_context(&state.pool, target_channel_id, auth_user.user_id),
                load_channel_perm_context(&state.pool, target_channel_id, target_user_id),
            )?;

        if dest_channel.server_id != server_id {
            return Err(AppError::NotFound(
                "Không tìm thấy dữ liệu yêu cầu.".to_string(),
            ));
        }

        if dest_channel.kind != "voice" {
            return Err(AppError::BadRequest(
                "Kênh đích phải là kênh thoại (Voice).".to_string(),
            ));
        }

        if !has_permission(actor_dest_perms, perm::VIEW_CHANNEL)
            || !has_permission(actor_dest_perms, perm::CONNECT_VOICE)
        {
            return Err(AppError::Forbidden(
                "Bạn không có quyền xem hoặc kết nối vào phòng thoại đích.".to_string(),
            ));
        }

        if !has_permission(target_dest_perms, perm::VIEW_CHANNEL)
            || !has_permission(target_dest_perms, perm::CONNECT_VOICE)
        {
            return Err(AppError::Forbidden(
                "Thành viên này không có quyền xem hoặc kết nối vào phòng thoại đích."
                    .to_string(),
            ));
        }
    }

    let old_server_muted = target.server_muted;
    let old_server_deafened = target.server_deafened;
    let next_server_muted = payload.server_muted.unwrap_or(target.server_muted);
    let next_server_deafened = payload.server_deafened.unwrap_or(target.server_deafened);

    sqlx::query(
        r#"
        UPDATE server_members
        SET server_muted = $3, server_deafened = $4
        WHERE server_id = $1 AND user_id = $2
        "#,
    )
    .bind(server_id)
    .bind(target_user_id)
    .bind(next_server_muted)
    .bind(next_server_deafened)
    .execute(&state.pool)
    .await?;

    let updated_voice = state.ws_hub.apply_voice_moderation(
        server_id,
        target_user_id,
        next_server_muted,
        next_server_deafened,
        payload.move_to_channel_id,
    );

    let (mut member, member_ids) = tokio::try_join!(
        build_member_response(&state.pool, &state.ws_hub, server_id, target_user_id),
        get_server_member_ids(&state.pool, server_id),
    )?;

    let mut mod_action_recipients: Vec<Uuid> = vec![target_user_id];
    if let Some(voice_state) = updated_voice {
        let new_viewers =
            get_channel_viewer_ids(&state.pool, server_id, voice_state.channel_id).await?;

        if let Some(old_ch_id) = target_current_voice_channel {
            if old_ch_id != voice_state.channel_id {
                let old_viewers =
                    get_channel_viewer_ids(&state.pool, server_id, old_ch_id).await?;
                let new_set: std::collections::HashSet<Uuid> =
                    new_viewers.iter().copied().collect();
                let prev_only: Vec<Uuid> = old_viewers
                    .into_iter()
                    .filter(|uid| !new_set.contains(uid))
                    .collect();
                if !prev_only.is_empty() {
                    state.ws_hub.broadcast_to_users(
                        &prev_only,
                        &ServerWsEvent::VoiceStateUpdate {
                            server_id,
                            channel_id: None,
                            user_id: target_user_id,
                            state: None,
                        },
                    );
                }
            }
        }

        state.ws_hub.broadcast_to_users(
            &new_viewers,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: Some(voice_state.channel_id),
                user_id: target_user_id,
                state: Some(voice_state),
            },
        );

        for uid in new_viewers {
            if !mod_action_recipients.contains(&uid) {
                mod_action_recipients.push(uid);
            }
        }
    }

    let mod_action = ServerWsEvent::VoiceModerationAction {
        server_id,
        user_id: target_user_id,
        server_muted: next_server_muted,
        server_deafened: next_server_deafened,
        move_to_channel_id: payload.move_to_channel_id,
    };
    state
        .ws_hub
        .broadcast_to_users(&mod_action_recipients, &mod_action);

    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::MemberUpdated {
            server_id,
            user_id: target_user_id,
            role_ids: member.role_ids.clone(),
            role_color: member.role_color.clone(),
            timeout_until: member.timeout_until,
            server_muted: member.server_muted,
            server_deafened: member.server_deafened,
        },
    );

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
            action_type: "member.voice_moderation",
            target_type: "member",
            target_id: Some(target_user_id.to_string()),
            target_name: Some(target_label),
            reason: None,
            metadata: serde_json::json!({
                "old_server_muted": old_server_muted,
                "new_server_muted": next_server_muted,
                "old_server_deafened": old_server_deafened,
                "new_server_deafened": next_server_deafened,
                "from_channel_id": target_current_voice_channel,
                "move_to_channel_id": payload.move_to_channel_id,
            }),
        },
    )
    .await;

    if member.activity.is_some() {
        let (blocked_by_me, blocked_by_peer) =
            check_block_relationship(&state.pool, auth_user.user_id, target_user_id).await?;
        if blocked_by_me || blocked_by_peer {
            member.activity = None;
        }
    }

    Ok(Json(member))
}
