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
    permissions::{build_member_response, load_member_perm_context, perm},
    routes::permissions::get_server_member_ids,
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

    if removed_voice.is_some() {
        state.ws_hub.broadcast_to_users(
            &member_ids,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: None,
                user_id: target_user_id,
                state: None,
            },
        );
    }

    let event = ServerWsEvent::MemberRemoved {
        server_id,
        user_id: target_user_id,
        action: "kick".to_string(),
        reason,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &event);
    state.ws_hub.send_to_user(target_user_id, &event);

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

    if removed_voice.is_some() {
        state.ws_hub.broadcast_to_users(
            &member_ids,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: None,
                user_id: target_user_id,
                state: None,
            },
        );
    }

    let event = ServerWsEvent::MemberRemoved {
        server_id,
        user_id: target_user_id,
        action: "ban".to_string(),
        reason,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &event);
    state.ws_hub.send_to_user(target_user_id, &event);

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

    let (member, member_ids) = tokio::try_join!(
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

    actor.can_moderate_target(&target)?;

    if payload.server_muted.is_some() {
        actor.ensure_base_perm(
            perm::MUTE_MEMBERS,
            "Bạn không có quyền tắt mic thành viên.",
        )?;
    }

    if payload.server_deafened.is_some() {
        actor.ensure_base_perm(
            perm::DEAFEN_MEMBERS,
            "Bạn không có quyền tắt loa thành viên.",
        )?;
    }

    if let Some(target_channel_id) = payload.move_to_channel_id {
        actor.ensure_base_perm(
            perm::MOVE_MEMBERS,
            "Bạn không có quyền thực hiện thao tác này.",
        )?;

        let channel_kind = sqlx::query_scalar::<_, String>(
            "SELECT kind FROM channels WHERE id = $1 AND server_id = $2",
        )
        .bind(target_channel_id)
        .bind(server_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

        if channel_kind != "voice" {
            return Err(AppError::BadRequest(
                "Kênh đích phải là kênh thoại (Voice).".to_string(),
            ));
        }
    }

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

    let (member, member_ids) = tokio::try_join!(
        build_member_response(&state.pool, &state.ws_hub, server_id, target_user_id),
        get_server_member_ids(&state.pool, server_id),
    )?;

    if let Some(voice_state) = updated_voice {
        state.ws_hub.broadcast_to_users(
            &member_ids,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: Some(voice_state.channel_id),
                user_id: target_user_id,
                state: Some(voice_state),
            },
        );
    }

    let mod_action = ServerWsEvent::VoiceModerationAction {
        server_id,
        user_id: target_user_id,
        server_muted: next_server_muted,
        server_deafened: next_server_deafened,
        move_to_channel_id: payload.move_to_channel_id,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &mod_action);
    state.ws_hub.send_to_user(target_user_id, &mod_action);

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

    Ok(Json(member))
}
