use anyhow::Context;
use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        channel::{Channel, ChannelReadStateResponse},
        message::{MessageResponse, MessageRow},
    },
    permissions::{has_permission, load_channel_perm_context, perm},
    routes::permissions::{
        fetch_message_response, get_channel_viewer_ids, hydrate_messages,
        spawn_channel_viewers_broadcast, spawn_server_broadcast, MESSAGE_SELECT_SQL,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct UpdateChannelRequest {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub topic: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct MessagesQuery {
    pub limit: Option<i64>,
    pub before: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNotificationRequest {
    pub muted: bool,
}

#[derive(Debug, Serialize)]
pub struct VoiceTokenResponse {
    pub token: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct ScreenTokenRequest {
    pub channel_id: Uuid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveKitVideoGrant {
    room_join: bool,
    room: String,
    can_publish: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_publish_sources: Option<Vec<String>>,
    can_subscribe: bool,
    can_publish_data: bool,
}

#[derive(Debug, Serialize)]
struct LiveKitClaims {
    iss: String,
    sub: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<String>,
    nbf: i64,
    exp: i64,
    video: LiveKitVideoGrant,
}

#[derive(Debug, sqlx::FromRow)]
struct VoiceTokenAuthRow {
    channel_id: Uuid,
    channel_kind: String,
    owner_id: Uuid,
    is_member: bool,
    timeout_until: Option<DateTime<Utc>>,
    server_muted: bool,
    server_deafened: bool,
    everyone_perms: Option<i64>,
    member_roles_perms: i64,
    everyone_allow: i64,
    everyone_deny: i64,
    role_ow_allow: i64,
    role_ow_deny: i64,
    username: Option<String>,
    display_name: Option<String>,
}

pub async fn get_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Query(query): Query<MessagesQuery>,
) -> AppResult<Json<Vec<MessageResponse>>> {
    let (channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    if !has_permission(ch_perms, perm::READ_MESSAGE_HISTORY) {
        return Ok(Json(Vec::new()));
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let sql = format!(
        r#"
        {MESSAGE_SELECT_SQL}
        WHERE m.channel_id = $1
          AND ($2::timestamptz IS NULL OR m.created_at < $2)
        ORDER BY m.created_at DESC
        LIMIT $3
        "#
    );

    let mut rows = sqlx::query_as::<_, MessageRow>(&sql)
        .bind(channel_id)
        .bind(query.before)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;

    rows.reverse();

    let messages =
        hydrate_messages(&state.pool, channel.server_id, rows, Some(auth_user.user_id)).await?;
    Ok(Json(messages))
}

pub async fn list_pins(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<Vec<MessageResponse>>> {
    let (channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    if !has_permission(ch_perms, perm::READ_MESSAGE_HISTORY) {
        return Ok(Json(Vec::new()));
    }

    let sql = format!(
        r#"
        {MESSAGE_SELECT_SQL}
        WHERE m.channel_id = $1
          AND m.is_pinned = TRUE
        ORDER BY m.pinned_at DESC NULLS LAST, m.created_at DESC
        LIMIT 100
        "#
    );

    let rows = sqlx::query_as::<_, MessageRow>(&sql)
        .bind(channel_id)
        .fetch_all(&state.pool)
        .await?;

    let messages =
        hydrate_messages(&state.pool, channel.server_id, rows, Some(auth_user.user_id)).await?;
    Ok(Json(messages))
}

pub async fn pin_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((channel_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<MessageResponse>> {
    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;
    if !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền ghim tin nhắn trong kênh này.".to_string(),
        ));
    }

    let updated_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        UPDATE messages
        SET is_pinned = TRUE,
            pinned_at = NOW(),
            pinned_by = $1
        WHERE id = $2 AND channel_id = $3
        RETURNING id
        "#,
    )
    .bind(auth_user.user_id)
    .bind(message_id)
    .bind(channel_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let message = fetch_message_response(
        &state.pool,
        channel.server_id,
        updated_id,
        Some(auth_user.user_id),
    )
    .await?;
    let mut broadcast_message = message.clone();
    for reaction in &mut broadcast_message.reactions {
        reaction.me_reacted = false;
    }

    spawn_channel_viewers_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        channel.server_id,
        channel_id,
        ServerWsEvent::MessagePinUpdate {
            server_id: channel.server_id,
            channel_id,
            message_id: updated_id,
            is_pinned: true,
            pinned_at: broadcast_message.pinned_at,
            pinned_by: broadcast_message.pinned_by,
            message: Some(broadcast_message),
        },
    );

    Ok(Json(message))
}

pub async fn unpin_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((channel_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<MessageResponse>> {
    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;
    if !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền bỏ ghim tin nhắn trong kênh này.".to_string(),
        ));
    }

    let updated_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        UPDATE messages
        SET is_pinned = FALSE,
            pinned_at = NULL,
            pinned_by = NULL
        WHERE id = $1 AND channel_id = $2
        RETURNING id
        "#,
    )
    .bind(message_id)
    .bind(channel_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let message = fetch_message_response(
        &state.pool,
        channel.server_id,
        updated_id,
        Some(auth_user.user_id),
    )
    .await?;
    let mut broadcast_message = message.clone();
    for reaction in &mut broadcast_message.reactions {
        reaction.me_reacted = false;
    }

    spawn_channel_viewers_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        channel.server_id,
        channel_id,
        ServerWsEvent::MessagePinUpdate {
            server_id: channel.server_id,
            channel_id,
            message_id: updated_id,
            is_pinned: false,
            pinned_at: None,
            pinned_by: None,
            message: Some(broadcast_message),
        },
    );

    Ok(Json(message))
}

pub async fn mark_channel_read(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<ChannelReadStateResponse>> {
    let (_channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }

    let read_state = sqlx::query_as::<_, ChannelReadStateResponse>(
        r#"
        INSERT INTO channel_read_states (user_id, channel_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, channel_id)
        DO UPDATE SET last_read_at = NOW()
        RETURNING channel_id, last_read_at, muted
        "#,
    )
    .bind(auth_user.user_id)
    .bind(channel_id)
    .fetch_one(&state.pool)
    .await?;

    sqlx::query(
        r#"
        UPDATE notifications
        SET is_read = TRUE
        WHERE user_id = $1 AND channel_id = $2 AND is_read = FALSE
        "#,
    )
    .bind(auth_user.user_id)
    .bind(channel_id)
    .execute(&state.pool)
    .await?;

    Ok(Json(read_state))
}

pub async fn update_channel_notification(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Json(payload): Json<UpdateNotificationRequest>,
) -> AppResult<Json<ChannelReadStateResponse>> {
    let (_channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }

    let read_state = sqlx::query_as::<_, ChannelReadStateResponse>(
        r#"
        INSERT INTO channel_read_states (user_id, channel_id, muted)
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id, channel_id)
        DO UPDATE SET muted = EXCLUDED.muted
        RETURNING channel_id, last_read_at, muted
        "#,
    )
    .bind(auth_user.user_id)
    .bind(channel_id)
    .bind(payload.muted)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(read_state))
}

pub async fn update_channel(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Json(payload): Json<UpdateChannelRequest>,
) -> AppResult<Json<Channel>> {
    let (existing, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;

    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || (!has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
            && !has_permission(ch_perms, perm::MANAGE_CHANNELS))
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền chỉnh sửa kênh này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let old_name = existing.name.clone();
    let old_topic = existing.topic.clone();

    let next_name = match payload.name {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() || trimmed.chars().count() > 100 {
                return Err(AppError::BadRequest(
                    "Tên kênh phải từ 1 đến 100 ký tự.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_topic = match payload.topic {
        None => existing.topic,
        Some(None) => None,
        Some(Some(raw)) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 500 {
                return Err(AppError::BadRequest(
                    "Chủ đề kênh không được vượt quá 500 ký tự.".to_string(),
                ));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
    };

    let mut updated = sqlx::query_as::<_, Channel>(
        r#"
        UPDATE channels
        SET name = $2,
            topic = $3,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, server_id, name, kind, topic, position, created_at, updated_at
        "#,
    )
    .bind(channel_id)
    .bind(&next_name)
    .bind(&next_topic)
    .fetch_one(&state.pool)
    .await?;

    updated.is_private = existing.is_private;

    let event = ServerWsEvent::ChannelUpdated {
        server_id: updated.server_id,
        channel: updated.clone(),
    };
    if updated.is_private {
        spawn_channel_viewers_broadcast(
            state.pool.clone(),
            state.ws_hub.clone(),
            updated.server_id,
            updated.id,
            event,
        );
    } else {
        spawn_server_broadcast(
            state.pool.clone(),
            state.ws_hub.clone(),
            updated.server_id,
            event,
        );
    }

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id: updated.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "channel.update",
            target_type: "channel",
            target_id: Some(updated.id.to_string()),
            target_name: Some(updated.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "old_name": old_name,
                "new_name": updated.name,
                "old_topic": old_topic,
                "new_topic": updated.topic,
                "kind": updated.kind,
            }),
        },
    )
    .await;

    Ok(Json(updated))
}

pub async fn delete_channel(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (existing, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;

    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || (!has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
            && !has_permission(ch_perms, perm::MANAGE_CHANNELS))
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xóa kênh này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let viewer_ids_before_delete =
        get_channel_viewer_ids(&state.pool, existing.server_id, channel_id)
            .await
            .unwrap_or_default();

    let mut tx = state.pool.begin().await?;
    let deleted = sqlx::query("DELETE FROM channels WHERE id = $1")
        .bind(channel_id)
        .execute(&mut *tx)
        .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound("Không tìm thấy kênh cần xóa.".to_string()));
    }
    tx.commit().await?;

    let removed_voices = state
        .ws_hub
        .remove_channel_voice_states(existing.server_id, channel_id);

    if !removed_voices.is_empty() && !viewer_ids_before_delete.is_empty() {
        for vs in removed_voices {
            state.ws_hub.broadcast_to_users(
                &viewer_ids_before_delete,
                &ServerWsEvent::VoiceStateUpdate {
                    server_id: existing.server_id,
                    channel_id: None,
                    user_id: vs.user_id,
                    state: None,
                },
            );
        }
    }

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        existing.server_id,
        ServerWsEvent::ChannelDeleted {
            server_id: existing.server_id,
            channel_id,
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id: existing.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "channel.delete",
            target_type: "channel",
            target_id: Some(channel_id.to_string()),
            target_name: Some(existing.name),
            reason: None,
            metadata: serde_json::json!({
                "kind": existing.kind,
            }),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": channel_id,
    })))
}

async fn fetch_voice_token_auth(
    pool: &sqlx::PgPool,
    channel_id: Uuid,
    user_id: Uuid,
) -> AppResult<VoiceTokenAuthRow> {
    sqlx::query_as::<_, VoiceTokenAuthRow>(
        r#"
        WITH target_channel AS (
            SELECT c.id, c.server_id, c.kind, s.owner_id
            FROM channels c
            INNER JOIN servers s ON s.id = c.server_id
            WHERE c.id = $1
        ),
        membership AS (
            SELECT sm.user_id, sm.timeout_until, sm.server_muted, sm.server_deafened
            FROM server_members sm
            INNER JOIN target_channel tc ON tc.server_id = sm.server_id
            WHERE sm.user_id = $2
        ),
        everyone_role AS (
            SELECT r.id, r.permissions
            FROM roles r
            INNER JOIN target_channel tc ON tc.server_id = r.server_id
            WHERE r.is_default = TRUE
            LIMIT 1
        ),
        member_assigned_roles AS (
            SELECT COALESCE(BIT_OR(r.permissions), 0)::bigint AS roles_perms
            FROM member_roles mr
            INNER JOIN target_channel tc ON tc.server_id = mr.server_id
            INNER JOIN roles r ON r.id = mr.role_id
            WHERE mr.user_id = $2
        ),
        everyone_ow AS (
            SELECT
                COALESCE(cpo.allow_bits, 0)::bigint AS allow_bits,
                COALESCE(cpo.deny_bits, 0)::bigint AS deny_bits
            FROM channel_permission_overwrites cpo
            INNER JOIN everyone_role er ON er.id = cpo.role_id
            WHERE cpo.channel_id = $1
        ),
        role_ow AS (
            SELECT
                COALESCE(BIT_OR(cpo.allow_bits), 0)::bigint AS allow_bits,
                COALESCE(BIT_OR(cpo.deny_bits), 0)::bigint AS deny_bits
            FROM channel_permission_overwrites cpo
            INNER JOIN member_roles mr ON mr.role_id = cpo.role_id
            INNER JOIN target_channel tc ON tc.server_id = mr.server_id
            WHERE cpo.channel_id = $1
              AND mr.user_id = $2
              AND cpo.role_id <> COALESCE((SELECT id FROM everyone_role), '00000000-0000-0000-0000-000000000000'::uuid)
        )
        SELECT
            tc.id AS channel_id,
            tc.kind AS channel_kind,
            tc.owner_id,
            (m.user_id IS NOT NULL) AS is_member,
            m.timeout_until,
            COALESCE(m.server_muted, FALSE) AS server_muted,
            COALESCE(m.server_deafened, FALSE) AS server_deafened,
            (SELECT permissions FROM everyone_role) AS everyone_perms,
            COALESCE((SELECT roles_perms FROM member_assigned_roles), 0)::bigint AS member_roles_perms,
            COALESCE((SELECT allow_bits FROM everyone_ow), 0)::bigint AS everyone_allow,
            COALESCE((SELECT deny_bits FROM everyone_ow), 0)::bigint AS everyone_deny,
            COALESCE((SELECT allow_bits FROM role_ow), 0)::bigint AS role_ow_allow,
            COALESCE((SELECT deny_bits FROM role_ow), 0)::bigint AS role_ow_deny,
            u.username,
            u.display_name
        FROM target_channel tc
        LEFT JOIN membership m ON TRUE
        LEFT JOIN users u ON u.id = $2
        "#,
    )
    .bind(channel_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))
}

fn resolve_voice_channel_perms(row: &VoiceTokenAuthRow, user_id: Uuid) -> AppResult<i64> {
    if !row.is_member {
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    }

    if row.channel_kind != "voice" {
        return Err(AppError::BadRequest(
            "Chỉ có thể tạo token thoại cho kênh Voice.".to_string(),
        ));
    }

    let is_owner = row.owner_id == user_id;
    let base_perms = if is_owner {
        perm::ALL
    } else {
        let mut p = row.everyone_perms.unwrap_or(perm::DEFAULT_EVERYONE) | row.member_roles_perms;
        if (p & perm::ADMINISTRATOR) != 0 {
            p = perm::ALL;
        }
        p
    };

    let ch_perms = if is_owner || (base_perms & perm::ADMINISTRATOR) != 0 {
        perm::ALL
    } else {
        let mut p = (base_perms & !row.everyone_deny) | row.everyone_allow;
        p = (p & !row.role_ow_deny) | row.role_ow_allow;
        p
    };

    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || !has_permission(ch_perms, perm::CONNECT_VOICE)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền kết nối vào phòng thoại này.".to_string(),
        ));
    }

    if row.timeout_until.is_some_and(|until| until > Utc::now()) {
        return Err(AppError::Forbidden(
            "Bạn đang bị tạm khóa (Timeout) trong server này.".to_string(),
        ));
    }

    Ok(ch_perms)
}

pub async fn create_voice_token(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<VoiceTokenResponse>> {
    let row = fetch_voice_token_auth(&state.pool, channel_id, auth_user.user_id).await?;
    let ch_perms = resolve_voice_channel_perms(&row, auth_user.user_id)?;

    let (can_publish, can_publish_sources, can_subscribe) = if row.server_deafened {
        (false, None, false)
    } else {
        let can_speak = !row.server_muted && has_permission(ch_perms, perm::SPEAK_VOICE);
        let can_stream = !row.server_muted && has_permission(ch_perms, perm::STREAM_VIDEO);
        let (pub_flag, pub_sources) = match (can_speak, can_stream) {
            (true, true) => (true, None),
            (true, false) => (true, Some(vec!["microphone".to_string()])),
            (false, true) => (
                true,
                Some(vec![
                    "camera".to_string(),
                    "screen_share".to_string(),
                    "screen_share_audio".to_string(),
                ]),
            ),
            (false, false) => (false, None),
        };
        (pub_flag, pub_sources, true)
    };
    let username = row
        .username
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let display_name = row
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(username);

    let now_ts = Utc::now().timestamp();
    let nbf = now_ts - 60;
    let exp = now_ts + 6 * 3600;

    let claims = LiveKitClaims {
        iss: state.config.livekit_api_key.clone(),
        sub: auth_user.user_id.to_string(),
        name: display_name,
        metadata: None,
        nbf,
        exp,
        video: LiveKitVideoGrant {
            room_join: true,
            room: row.channel_id.to_string(),
            can_publish,
            can_publish_sources,
            can_subscribe,
            can_publish_data: true,
        },
    };

    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(state.config.livekit_api_secret.as_bytes()),
    )
    .context("Failed to sign LiveKit access token")?;

    tracing::debug!(
        channel_id = %row.channel_id,
        livekit_url = %state.config.livekit_url,
        can_publish,
        "Generated LiveKit voice token"
    );

    Ok(Json(VoiceTokenResponse {
        token,
        url: state.config.livekit_url.clone(),
    }))
}

pub async fn create_screen_token(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ScreenTokenRequest>,
) -> AppResult<Json<VoiceTokenResponse>> {
    let row = fetch_voice_token_auth(&state.pool, payload.channel_id, auth_user.user_id).await?;
    let ch_perms = resolve_voice_channel_perms(&row, auth_user.user_id)?;

    if row.server_muted || row.server_deafened || !has_permission(ch_perms, perm::STREAM_VIDEO) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền chia sẻ màn hình trong phòng thoại này.".to_string(),
        ));
    }

    let username = row
        .username
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let display_name = row
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(username);

    let metadata = serde_json::json!({
        "isScreenPublisher": true,
        "ownerUserId": auth_user.user_id.to_string(),
    })
    .to_string();

    let now_ts = Utc::now().timestamp();
    let claims = LiveKitClaims {
        iss: state.config.livekit_api_key.clone(),
        sub: format!("{}__screen", auth_user.user_id),
        name: display_name,
        metadata: Some(metadata),
        nbf: now_ts - 60,
        exp: now_ts + 6 * 3600,
        video: LiveKitVideoGrant {
            room_join: true,
            room: row.channel_id.to_string(),
            can_publish: true,
            can_publish_sources: Some(vec![
                "screen_share".to_string(),
                "screen_share_audio".to_string(),
            ]),
            can_subscribe: false,
            can_publish_data: false,
        },
    };

    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(state.config.livekit_api_secret.as_bytes()),
    )
    .context("Failed to sign LiveKit screen publisher token")?;

    tracing::debug!(
        channel_id = %row.channel_id,
        owner_user_id = %auth_user.user_id,
        "Generated LiveKit native screen publisher token"
    );

    Ok(Json(VoiceTokenResponse {
        token,
        url: state.config.livekit_url.clone(),
    }))
}
