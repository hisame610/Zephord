use anyhow::Context;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::PgPool;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        channel::{
            CategoryPositionItem, CategoryResponse, Channel, ChannelReadStateResponse,
            ChannelReorderItem,
        },
        message::{MessageResponse, MessageRow},
        role::{ChannelPermissionOverwrite, Role},
    },
    permissions::{
        compute_base_permissions, compute_channel_permissions, has_permission,
        load_channel_perm_context, load_member_perm_context, perm,
    },
    routes::permissions::{
        fetch_message_response, get_channel_viewer_ids, get_server_member_ids, hydrate_messages,
        spawn_channel_viewers_broadcast, spawn_server_broadcast, MESSAGE_SELECT_SQL,
    },
    state::AppState,
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

const MAX_CATEGORIES_PER_SERVER: i64 = 50;
const MAX_REORDER_ITEMS: usize = 200;
const MAX_REORDER_POSITION: i32 = 10_000;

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
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub category_id: Option<Option<Uuid>>,
    #[serde(default)]
    pub clear_category: Option<bool>,
    pub slowmode_seconds: Option<i32>,
}

pub(crate) fn validate_slowmode_seconds(kind: &str, slowmode_seconds: i32) -> AppResult<i32> {
    if !(0..=21_600).contains(&slowmode_seconds) {
        return Err(AppError::BadRequest(
            "Chế độ chậm phải nằm trong khoảng từ 0 đến 21600 giây (tối đa 6 giờ)."
                .to_string(),
        ));
    }
    if slowmode_seconds > 0 && kind != "text" {
        return Err(AppError::BadRequest(
            "Chỉ có thể bật chế độ chậm cho kênh văn bản.".to_string(),
        ));
    }
    Ok(slowmode_seconds)
}

#[derive(Debug, Deserialize)]
pub struct CreateCategoryRequest {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCategoryRequest {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderChannelsRequest {
    #[serde(default)]
    pub categories: Option<Vec<CategoryPositionItem>>,
    #[serde(default)]
    pub channels: Option<Vec<ChannelReorderItem>>,
}

#[derive(Debug, Serialize)]
pub struct ReorderChannelsResponse {
    pub ok: bool,
    pub categories: Vec<CategoryPositionItem>,
    pub channels: Vec<ChannelReorderItem>,
}

#[derive(Debug, Deserialize)]
pub struct MessagesQuery {
    pub limit: Option<i64>,
    pub before: Option<DateTime<Utc>>,
    pub around: Option<Uuid>,
    pub after: Option<Uuid>,
}

pub(crate) fn validate_single_message_cursor(
    has_before: bool,
    has_after: bool,
    has_around: bool,
) -> AppResult<()> {
    let count = u8::from(has_before) + u8::from(has_after) + u8::from(has_around);
    if count > 1 {
        return Err(AppError::BadRequest(
            "Chỉ được truyền tối đa một trong các tham số phân trang: before, after hoặc around."
                .to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn split_around_limits(limit: i64) -> (i64, i64) {
    let clamped = limit.clamp(1, 50);
    let older_or_eq = (clamped + 1) / 2;
    let newer = clamped - older_or_eq;
    (older_or_eq, newer)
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
    validate_single_message_cursor(
        query.before.is_some(),
        query.after.is_some(),
        query.around.is_some(),
    )?;

    let (channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    if !has_permission(ch_perms, perm::READ_MESSAGE_HISTORY) {
        if query.around.is_some() || query.after.is_some() {
            return Err(AppError::Forbidden(
                "Bạn không có quyền xem lịch sử tin nhắn trong kênh này.".to_string(),
            ));
        }
        return Ok(Json(Vec::new()));
    }

    let rows = if let Some(around_id) = query.around {
        let limit = query.limit.unwrap_or(50).clamp(1, 50);
        let (older_or_eq_limit, newer_limit) = split_around_limits(limit);

        let anchor_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM messages WHERE id = $1 AND channel_id = $2",
        )
        .bind(around_id)
        .bind(channel_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound("Không tìm thấy tin nhắn yêu cầu trong kênh này.".to_string())
        })?;

        let sql = format!(
            r#"
            SELECT * FROM (
                (
                    {MESSAGE_SELECT_SQL}
                    WHERE m.channel_id = $1
                      AND (m.created_at, m.id) <= ($2, $3)
                    ORDER BY m.created_at DESC, m.id DESC
                    LIMIT $4
                )
                UNION ALL
                (
                    {MESSAGE_SELECT_SQL}
                    WHERE m.channel_id = $1
                      AND (m.created_at, m.id) > ($2, $3)
                    ORDER BY m.created_at ASC, m.id ASC
                    LIMIT $5
                )
            ) AS around_msgs
            ORDER BY around_msgs.created_at ASC, around_msgs.id ASC
            "#
        );

        sqlx::query_as::<_, MessageRow>(&sql)
            .bind(channel_id)
            .bind(anchor_created_at)
            .bind(around_id)
            .bind(older_or_eq_limit)
            .bind(newer_limit)
            .fetch_all(&state.pool)
            .await?
    } else if let Some(after_id) = query.after {
        let limit = query.limit.unwrap_or(50).clamp(1, 50);

        let anchor_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM messages WHERE id = $1 AND channel_id = $2",
        )
        .bind(after_id)
        .bind(channel_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound("Không tìm thấy tin nhắn yêu cầu trong kênh này.".to_string())
        })?;

        let sql = format!(
            r#"
            {MESSAGE_SELECT_SQL}
            WHERE m.channel_id = $1
              AND (m.created_at, m.id) > ($2, $3)
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT $4
            "#
        );

        sqlx::query_as::<_, MessageRow>(&sql)
            .bind(channel_id)
            .bind(anchor_created_at)
            .bind(after_id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
    } else {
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
        rows
    };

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
    if let Some(ref mut poll) = broadcast_message.poll {
        poll.my_option_ids.clear();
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
    if let Some(ref mut poll) = broadcast_message.poll {
        poll.my_option_ids.clear();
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
    let old_category_id = existing.category_id;
    let old_slowmode_seconds = existing.slowmode_seconds;

    let next_slowmode_seconds = match payload.slowmode_seconds {
        Some(secs) => validate_slowmode_seconds(&existing.kind, secs)?,
        None => existing.slowmode_seconds,
    };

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

    let requested_category_id = if payload.clear_category == Some(true) {
        Some(None)
    } else {
        payload.category_id
    };

    let next_category_id = match requested_category_id {
        None => existing.category_id,
        Some(None) => None,
        Some(Some(cat_id)) => Some(cat_id),
    };

    let mut tx = state.pool.begin().await?;

    if let Some(Some(cat_id)) = requested_category_id {
        let valid_cat = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM channel_categories WHERE id = $1 AND server_id = $2 FOR KEY SHARE",
        )
        .bind(cat_id)
        .bind(existing.server_id)
        .fetch_optional(&mut *tx)
        .await?;

        if valid_cat.is_none() {
            return Err(AppError::BadRequest(
                "Danh mục kênh không tồn tại hoặc không thuộc máy chủ này.".to_string(),
            ));
        }
    }

    let mut updated = sqlx::query_as::<_, Channel>(
        r#"
        UPDATE channels
        SET name = $2,
            topic = $3,
            category_id = $4,
            slowmode_seconds = $5,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, server_id, category_id, name, kind, topic, position, slowmode_seconds, created_at, updated_at
        "#,
    )
    .bind(channel_id)
    .bind(&next_name)
    .bind(&next_topic)
    .bind(next_category_id)
    .bind(next_slowmode_seconds)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    if updated.slowmode_seconds == 0 && old_slowmode_seconds > 0 {
        state.clear_channel_slowmode(channel_id);
    }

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
                "old_category_id": old_category_id,
                "new_category_id": updated.category_id,
                "old_slowmode_seconds": old_slowmode_seconds,
                "new_slowmode_seconds": updated.slowmode_seconds,
                "slowmode_seconds": updated.slowmode_seconds,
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
        get_channel_viewer_ids(&state.pool, existing.server_id, channel_id).await?;

    let mut tx = state.pool.begin().await?;
    let purged_event_ids = if existing.is_private {
        sqlx::query_scalar::<_, Uuid>(
            "DELETE FROM server_events WHERE channel_id = $1 AND server_id = $2 RETURNING id",
        )
        .bind(channel_id)
        .bind(existing.server_id)
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };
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

    if !viewer_ids_before_delete.is_empty() {
        for event_id in &purged_event_ids {
            state.ws_hub.broadcast_to_users(
                &viewer_ids_before_delete,
                &ServerWsEvent::ServerEventDeleted {
                    server_id: existing.server_id,
                    event_id: *event_id,
                },
            );
        }
        state.ws_hub.broadcast_to_users(
            &viewer_ids_before_delete,
            &ServerWsEvent::ChannelDeleted {
                server_id: existing.server_id,
                channel_id,
            },
        );
    }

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

fn validate_category_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().to_string();
    let char_len = trimmed.chars().count();
    if !(1..=64).contains(&char_len) {
        return Err(AppError::BadRequest(
            "Tên danh mục kênh phải từ 1 đến 64 ký tự.".to_string(),
        ));
    }
    Ok(trimmed)
}

pub async fn list_categories(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<CategoryResponse>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let categories = sqlx::query_as::<_, CategoryResponse>(
        r#"
        SELECT id, server_id, name, position, created_at
        FROM channel_categories
        WHERE server_id = $1
        ORDER BY position ASC, created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(categories))
}

pub async fn create_category(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<CreateCategoryRequest>,
) -> AppResult<(StatusCode, Json<CategoryResponse>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_CHANNELS,
        "Bạn không có quyền quản lý danh mục kênh trong máy chủ này.",
    )?;

    let name = validate_category_name(&payload.name)?;

    let mut tx = state.pool.begin().await?;

    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR NO KEY UPDATE")
        .bind(server_id)
        .execute(&mut *tx)
        .await?;

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM channel_categories WHERE server_id = $1",
    )
    .bind(server_id)
    .fetch_one(&mut *tx)
    .await?;

    if count >= MAX_CATEGORIES_PER_SERVER {
        return Err(AppError::BadRequest(format!(
            "Máy chủ đã đạt giới hạn tối đa {MAX_CATEGORIES_PER_SERVER} danh mục kênh."
        )));
    }

    let category = sqlx::query_as::<_, CategoryResponse>(
        r#"
        INSERT INTO channel_categories (server_id, name, position)
        VALUES (
            $1,
            $2,
            COALESCE((SELECT MAX(position) + 1 FROM channel_categories WHERE server_id = $1), 0)
        )
        RETURNING id, server_id, name, position, created_at
        "#,
    )
    .bind(server_id)
    .bind(&name)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::CategoryCreated {
            server_id,
            category: category.clone(),
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "category.create",
            target_type: "category",
            target_id: Some(category.id.to_string()),
            target_name: Some(category.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "position": category.position,
            }),
        },
    )
    .await;

    Ok((StatusCode::CREATED, Json(category)))
}

pub async fn update_category(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, category_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateCategoryRequest>,
) -> AppResult<Json<CategoryResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_CHANNELS,
        "Bạn không có quyền quản lý danh mục kênh trong máy chủ này.",
    )?;

    let name = validate_category_name(&payload.name)?;

    let existing = sqlx::query_as::<_, CategoryResponse>(
        r#"
        SELECT id, server_id, name, position, created_at
        FROM channel_categories
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(category_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound("Không tìm thấy danh mục kênh trong máy chủ này.".to_string())
    })?;

    let updated = sqlx::query_as::<_, CategoryResponse>(
        r#"
        UPDATE channel_categories
        SET name = $3
        WHERE id = $1 AND server_id = $2
        RETURNING id, server_id, name, position, created_at
        "#,
    )
    .bind(category_id)
    .bind(server_id)
    .bind(&name)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound("Không tìm thấy danh mục kênh trong máy chủ này.".to_string())
    })?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::CategoryUpdated {
            server_id,
            category: updated.clone(),
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "category.update",
            target_type: "category",
            target_id: Some(updated.id.to_string()),
            target_name: Some(updated.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "old_name": existing.name,
                "new_name": updated.name,
            }),
        },
    )
    .await;

    Ok(Json(updated))
}

pub async fn delete_category(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, category_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_CHANNELS,
        "Bạn không có quyền quản lý danh mục kênh trong máy chủ này.",
    )?;

    let deleted = sqlx::query_as::<_, CategoryResponse>(
        r#"
        DELETE FROM channel_categories
        WHERE id = $1 AND server_id = $2
        RETURNING id, server_id, name, position, created_at
        "#,
    )
    .bind(category_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy danh mục kênh cần xóa.".to_string()))?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::CategoryDeleted {
            server_id,
            category_id,
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "category.delete",
            target_type: "category",
            target_id: Some(category_id.to_string()),
            target_name: Some(deleted.name),
            reason: None,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": category_id,
    })))
}

#[derive(Debug, sqlx::FromRow)]
struct ReorderMemberRoleRow {
    user_id: Uuid,
    role_id: Uuid,
}

fn build_reorder_broadcast_groups(
    owner_id: Uuid,
    online_members: &[Uuid],
    server_roles: &[Role],
    roles_by_user: &HashMap<Uuid, Vec<Uuid>>,
    overwrites_by_channel: &HashMap<Uuid, Vec<ChannelPermissionOverwrite>>,
    channels: &[ChannelReorderItem],
) -> Vec<(Vec<Uuid>, Vec<ChannelReorderItem>)> {
    let default_role_id = server_roles.iter().find(|r| r.is_default).map(|r| r.id);
    let mut groups: HashMap<Vec<bool>, Vec<Uuid>> = HashMap::new();

    for &uid in online_members {
        let is_owner = uid == owner_id;
        let user_roles = roles_by_user.get(&uid).map(Vec::as_slice).unwrap_or(&[]);
        let base_perms = compute_base_permissions(is_owner, server_roles, user_roles);
        let mask: Vec<bool> = channels
            .iter()
            .map(|ch| {
                let ch_ows = overwrites_by_channel
                    .get(&ch.id)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let ch_perms = compute_channel_permissions(
                    is_owner,
                    base_perms,
                    default_role_id,
                    user_roles,
                    ch_ows,
                );
                has_permission(ch_perms, perm::VIEW_CHANNEL)
            })
            .collect();

        groups.entry(mask).or_default().push(uid);
    }

    groups
        .into_iter()
        .map(|(mask, recipients)| {
            let visible_channels = channels
                .iter()
                .zip(mask)
                .filter_map(|(ch, can_view)| can_view.then_some(ch.clone()))
                .collect();
            (recipients, visible_channels)
        })
        .collect()
}

fn spawn_channels_reordered_broadcast(
    pool: PgPool,
    ws_hub: Arc<WsHub>,
    server_id: Uuid,
    categories: Vec<CategoryPositionItem>,
    channels: Vec<ChannelReorderItem>,
) {
    tokio::spawn(async move {
        if channels.is_empty() {
            match get_server_member_ids(&pool, server_id).await {
                Ok(member_ids) => {
                    let online: Vec<Uuid> = member_ids
                        .into_iter()
                        .filter(|uid| ws_hub.is_user_online(*uid))
                        .collect();
                    if !online.is_empty() {
                        ws_hub.broadcast_to_users(
                            &online,
                            &ServerWsEvent::ChannelsReordered {
                                server_id,
                                categories,
                                channels: Vec::new(),
                            },
                        );
                    }
                }
                Err(err) => {
                    tracing::warn!(
                        server_id = %server_id,
                        error = %err,
                        "Async WS broadcast ChannelsReordered member lookup failed"
                    );
                }
            }
            return;
        }

        let channel_ids: Vec<Uuid> = channels.iter().map(|c| c.id).collect();
        let query_res = tokio::try_join!(
            async {
                sqlx::query_scalar::<_, Uuid>("SELECT owner_id FROM servers WHERE id = $1")
                    .bind(server_id)
                    .fetch_optional(&pool)
                    .await
                    .map_err(AppError::from)
            },
            get_server_member_ids(&pool, server_id),
            async {
                sqlx::query_as::<_, Role>(
                    r#"
                    SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
                    FROM roles
                    WHERE server_id = $1
                    "#,
                )
                .bind(server_id)
                .fetch_all(&pool)
                .await
                .map_err(AppError::from)
            },
            async {
                sqlx::query_as::<_, ReorderMemberRoleRow>(
                    "SELECT user_id, role_id FROM member_roles WHERE server_id = $1",
                )
                .bind(server_id)
                .fetch_all(&pool)
                .await
                .map_err(AppError::from)
            },
            async {
                sqlx::query_as::<_, ChannelPermissionOverwrite>(
                    r#"
                    SELECT channel_id, role_id, allow_bits, deny_bits
                    FROM channel_permission_overwrites
                    WHERE channel_id = ANY($1)
                    "#,
                )
                .bind(&channel_ids)
                .fetch_all(&pool)
                .await
                .map_err(AppError::from)
            },
        );

        let (Some(owner_id), member_ids, server_roles, role_pairs, overwrites) = (match query_res {
            Ok(tuple) => tuple,
            Err(err) => {
                tracing::warn!(
                    server_id = %server_id,
                    error = %err,
                    "Async WS broadcast ChannelsReordered permission lookup failed"
                );
                return;
            }
        }) else {
            return;
        };

        let online_members: Vec<Uuid> = member_ids
            .into_iter()
            .filter(|uid| ws_hub.is_user_online(*uid))
            .collect();
        if online_members.is_empty() {
            return;
        }

        let mut roles_by_user: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        for pair in role_pairs {
            roles_by_user
                .entry(pair.user_id)
                .or_default()
                .push(pair.role_id);
        }

        let mut overwrites_by_channel: HashMap<Uuid, Vec<ChannelPermissionOverwrite>> =
            HashMap::new();
        for ow in overwrites {
            overwrites_by_channel
                .entry(ow.channel_id)
                .or_default()
                .push(ow);
        }

        let groups = build_reorder_broadcast_groups(
            owner_id,
            &online_members,
            &server_roles,
            &roles_by_user,
            &overwrites_by_channel,
            &channels,
        );

        for (recipients, visible_channels) in groups {
            if categories.is_empty() && visible_channels.is_empty() {
                continue;
            }
            ws_hub.broadcast_to_users(
                &recipients,
                &ServerWsEvent::ChannelsReordered {
                    server_id,
                    categories: categories.clone(),
                    channels: visible_channels,
                },
            );
        }
    });
}

pub async fn reorder_channels(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<ReorderChannelsRequest>,
) -> AppResult<Json<ReorderChannelsResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    ctx.ensure_base_perm(
        perm::MANAGE_CHANNELS,
        "Bạn không có quyền sắp xếp kênh trong máy chủ này.",
    )?;

    let categories = payload.categories.unwrap_or_default();
    let channels = payload.channels.unwrap_or_default();

    if categories.len() > MAX_REORDER_ITEMS || channels.len() > MAX_REORDER_ITEMS {
        return Err(AppError::BadRequest(format!(
            "Mỗi danh sách sắp xếp không được vượt quá {MAX_REORDER_ITEMS} mục."
        )));
    }

    if categories.is_empty() && channels.is_empty() {
        return Ok(Json(ReorderChannelsResponse {
            ok: true,
            categories,
            channels,
        }));
    }

    let mut seen_categories = HashSet::with_capacity(categories.len());
    let mut required_cat_ids = HashSet::with_capacity(categories.len() + channels.len());
    for item in &categories {
        if !seen_categories.insert(item.id) {
            return Err(AppError::BadRequest(
                "Danh sách sắp xếp danh mục chứa mục bị trùng lặp.".to_string(),
            ));
        }
        if !(0..=MAX_REORDER_POSITION).contains(&item.position) {
            return Err(AppError::BadRequest(format!(
                "Vị trí sắp xếp phải nằm trong khoảng từ 0 đến {MAX_REORDER_POSITION}."
            )));
        }
        required_cat_ids.insert(item.id);
    }

    let mut seen_channels = HashSet::with_capacity(channels.len());
    for item in &channels {
        if !seen_channels.insert(item.id) {
            return Err(AppError::BadRequest(
                "Danh sách sắp xếp kênh chứa mục bị trùng lặp.".to_string(),
            ));
        }
        if !(0..=MAX_REORDER_POSITION).contains(&item.position) {
            return Err(AppError::BadRequest(format!(
                "Vị trí sắp xếp phải nằm trong khoảng từ 0 đến {MAX_REORDER_POSITION}."
            )));
        }
        if let Some(cat_id) = item.category_id {
            required_cat_ids.insert(cat_id);
        }
    }

    let mut tx = state.pool.begin().await?;

    if !required_cat_ids.is_empty() {
        let req_cat_vec: Vec<Uuid> = required_cat_ids.into_iter().collect();
        let found_cats = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM channel_categories WHERE server_id = $1 AND id = ANY($2) FOR SHARE",
        )
        .bind(server_id)
        .bind(&req_cat_vec)
        .fetch_all(&mut *tx)
        .await?;

        if found_cats.len() != req_cat_vec.len() {
            return Err(AppError::BadRequest(
                "Một hoặc nhiều danh mục kênh không tồn tại hoặc không thuộc máy chủ này."
                    .to_string(),
            ));
        }
    }

    if !channels.is_empty() {
        let req_ch_ids: Vec<Uuid> = channels.iter().map(|c| c.id).collect();
        let found_chs = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM channels WHERE server_id = $1 AND id = ANY($2) FOR NO KEY UPDATE",
        )
        .bind(server_id)
        .bind(&req_ch_ids)
        .fetch_all(&mut *tx)
        .await?;

        if found_chs.len() != req_ch_ids.len() {
            return Err(AppError::BadRequest(
                "Một hoặc nhiều kênh không tồn tại hoặc không thuộc máy chủ này.".to_string(),
            ));
        }

        if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::ADMINISTRATOR) {
            let overwrites = sqlx::query_as::<_, ChannelPermissionOverwrite>(
                r#"
                SELECT channel_id, role_id, allow_bits, deny_bits
                FROM channel_permission_overwrites
                WHERE channel_id = ANY($1)
                "#,
            )
            .bind(&req_ch_ids)
            .fetch_all(&mut *tx)
            .await?;

            let mut ow_by_channel: HashMap<Uuid, Vec<ChannelPermissionOverwrite>> = HashMap::new();
            for ow in overwrites {
                ow_by_channel.entry(ow.channel_id).or_default().push(ow);
            }

            for ch_id in &req_ch_ids {
                let ch_ows = ow_by_channel.get(ch_id).map(Vec::as_slice).unwrap_or(&[]);
                let ch_perms = compute_channel_permissions(
                    false,
                    ctx.base_permissions,
                    ctx.default_role_id,
                    &ctx.member_role_ids,
                    ch_ows,
                );
                if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
                    return Err(AppError::Forbidden(
                        "Bạn không có quyền di chuyển kênh riêng tư mà bạn không được phép xem."
                            .to_string(),
                    ));
                }
            }
        }
    }

    if !categories.is_empty() {
        let cat_ids: Vec<Uuid> = categories.iter().map(|c| c.id).collect();
        let cat_positions: Vec<i32> = categories.iter().map(|c| c.position).collect();
        sqlx::query(
            r#"
            UPDATE channel_categories AS cc
            SET position = v.pos
            FROM UNNEST($1::uuid[], $2::int4[]) AS v(id, pos)
            WHERE cc.id = v.id AND cc.server_id = $3
            "#,
        )
        .bind(&cat_ids)
        .bind(&cat_positions)
        .bind(server_id)
        .execute(&mut *tx)
        .await?;
    }

    if !channels.is_empty() {
        let ch_ids: Vec<Uuid> = channels.iter().map(|c| c.id).collect();
        let ch_positions: Vec<i32> = channels.iter().map(|c| c.position).collect();
        let ch_categories: Vec<Option<Uuid>> = channels.iter().map(|c| c.category_id).collect();
        sqlx::query(
            r#"
            UPDATE channels AS c
            SET position = v.pos,
                category_id = v.cat_id,
                updated_at = NOW()
            FROM UNNEST($1::uuid[], $2::int4[], $3::uuid[]) AS v(id, pos, cat_id)
            WHERE c.id = v.id AND c.server_id = $4
            "#,
        )
        .bind(&ch_ids)
        .bind(&ch_positions)
        .bind(&ch_categories)
        .bind(server_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    spawn_channels_reordered_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        categories.clone(),
        channels.clone(),
    );

    Ok(Json(ReorderChannelsResponse {
        ok: true,
        categories,
        channels,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reorder_broadcast_filters_out_private_channels_for_unauthorized_members() {
        let server_id = Uuid::new_v4();
        let owner_id = Uuid::new_v4();
        let mod_user_id = Uuid::new_v4();
        let regular_user_id = Uuid::new_v4();

        let everyone_role_id = Uuid::new_v4();
        let vip_role_id = Uuid::new_v4();

        let roles = vec![
            Role {
                id: everyone_role_id,
                server_id,
                name: "@everyone".to_string(),
                color: None,
                permissions: perm::DEFAULT_EVERYONE,
                position: 0,
                is_default: true,
                hoist: false,
                created_at: Utc::now(),
            },
            Role {
                id: vip_role_id,
                server_id,
                name: "VIP".to_string(),
                color: None,
                permissions: 0,
                position: 1,
                is_default: false,
                hoist: false,
                created_at: Utc::now(),
            },
        ];

        let public_ch = ChannelReorderItem {
            id: Uuid::new_v4(),
            position: 0,
            category_id: None,
        };
        let vip_private_ch = ChannelReorderItem {
            id: Uuid::new_v4(),
            position: 1,
            category_id: Some(Uuid::new_v4()),
        };
        let owner_only_ch = ChannelReorderItem {
            id: Uuid::new_v4(),
            position: 2,
            category_id: None,
        };

        let mut roles_by_user = HashMap::new();
        roles_by_user.insert(mod_user_id, vec![vip_role_id]);

        let mut overwrites_by_channel = HashMap::new();
        overwrites_by_channel.insert(
            vip_private_ch.id,
            vec![
                ChannelPermissionOverwrite {
                    channel_id: vip_private_ch.id,
                    role_id: everyone_role_id,
                    allow_bits: 0,
                    deny_bits: perm::VIEW_CHANNEL,
                },
                ChannelPermissionOverwrite {
                    channel_id: vip_private_ch.id,
                    role_id: vip_role_id,
                    allow_bits: perm::VIEW_CHANNEL,
                    deny_bits: 0,
                },
            ],
        );
        overwrites_by_channel.insert(
            owner_only_ch.id,
            vec![ChannelPermissionOverwrite {
                channel_id: owner_only_ch.id,
                role_id: everyone_role_id,
                allow_bits: 0,
                deny_bits: perm::VIEW_CHANNEL,
            }],
        );

        let all_channels = vec![
            public_ch.clone(),
            vip_private_ch.clone(),
            owner_only_ch.clone(),
        ];
        let groups = build_reorder_broadcast_groups(
            owner_id,
            &[owner_id, mod_user_id, regular_user_id],
            &roles,
            &roles_by_user,
            &overwrites_by_channel,
            &all_channels,
        );

        let find_for = |uid: Uuid| -> Vec<ChannelReorderItem> {
            groups
                .iter()
                .find(|(users, _)| users.contains(&uid))
                .map(|(_, chs)| chs.clone())
                .unwrap_or_default()
        };

        assert_eq!(find_for(owner_id), all_channels);
        assert_eq!(find_for(mod_user_id), vec![public_ch.clone(), vip_private_ch]);
        assert_eq!(find_for(regular_user_id), vec![public_ch]);
    }

    #[test]
    fn update_channel_category_double_option_deserializes_cleanly() {
        let omitted: UpdateChannelRequest = serde_json::from_str(r#"{"name":"general"}"#).unwrap();
        assert_eq!(omitted.category_id, None);

        let explicit_null: UpdateChannelRequest =
            serde_json::from_str(r#"{"category_id":null}"#).unwrap();
        assert_eq!(explicit_null.category_id, Some(None));

        let cat_id = Uuid::new_v4();
        let assigned: UpdateChannelRequest =
            serde_json::from_str(&format!(r#"{{"category_id":"{cat_id}"}}"#)).unwrap();
        assert_eq!(assigned.category_id, Some(Some(cat_id)));
    }

    #[test]
    fn validate_slowmode_seconds_enforces_bounds_and_text_channel_kind() {
        assert_eq!(validate_slowmode_seconds("text", 0).unwrap(), 0);
        assert_eq!(validate_slowmode_seconds("text", 5).unwrap(), 5);
        assert_eq!(validate_slowmode_seconds("text", 21_600).unwrap(), 21_600);
        assert_eq!(validate_slowmode_seconds("voice", 0).unwrap(), 0);

        for out_of_range in [-1, -100, 21_601, 86_400] {
            assert!(
                matches!(
                    validate_slowmode_seconds("text", out_of_range),
                    Err(AppError::BadRequest(_))
                ),
                "expected BadRequest for slowmode_seconds={out_of_range}"
            );
        }

        assert!(matches!(
            validate_slowmode_seconds("voice", 5),
            Err(AppError::BadRequest(_))
        ));
    }
}
