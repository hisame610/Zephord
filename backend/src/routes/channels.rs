use anyhow::Context;
use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        channel::ChannelReadStateResponse,
        message::{MessageResponse, MessageRow},
    },
    permissions::{has_permission, load_channel_perm_context, perm},
    routes::permissions::{
        fetch_message_response, get_server_member_ids, hydrate_messages, MESSAGE_SELECT_SQL,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveKitVideoGrant {
    room_join: bool,
    room: String,
    can_publish: bool,
    can_subscribe: bool,
    can_publish_data: bool,
}

#[derive(Debug, Serialize)]
struct LiveKitClaims {
    iss: String,
    sub: String,
    name: String,
    nbf: i64,
    exp: i64,
    video: LiveKitVideoGrant,
}

#[derive(Debug, sqlx::FromRow)]
struct UserIdentityRow {
    username: String,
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
            "You do not have permission to view this channel".to_string(),
        ));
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
            "You do not have permission to view this channel".to_string(),
        ));
    }

    let sql = format!(
        r#"
        {MESSAGE_SELECT_SQL}
        WHERE m.channel_id = $1
          AND m.is_pinned = TRUE
        ORDER BY m.pinned_at DESC NULLS LAST, m.created_at DESC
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
            "You do not have permission to view this channel".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;
    if !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
        return Err(AppError::Forbidden(
            "You do not have permission to pin messages".to_string(),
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
    .ok_or_else(|| AppError::NotFound("Message not found in this channel".to_string()))?;

    let (message, member_ids) = tokio::try_join!(
        fetch_message_response(
            &state.pool,
            channel.server_id,
            updated_id,
            Some(auth_user.user_id),
        ),
        get_server_member_ids(&state.pool, channel.server_id),
    )?;
    let mut broadcast_message = message.clone();
    for reaction in &mut broadcast_message.reactions {
        reaction.me_reacted = false;
    }

    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::MessagePinUpdate {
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
            "You do not have permission to view this channel".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;
    if !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
        return Err(AppError::Forbidden(
            "You do not have permission to unpin messages".to_string(),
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
    .ok_or_else(|| AppError::NotFound("Message not found in this channel".to_string()))?;

    let (message, member_ids) = tokio::try_join!(
        fetch_message_response(
            &state.pool,
            channel.server_id,
            updated_id,
            Some(auth_user.user_id),
        ),
        get_server_member_ids(&state.pool, channel.server_id),
    )?;
    let mut broadcast_message = message.clone();
    for reaction in &mut broadcast_message.reactions {
        reaction.me_reacted = false;
    }

    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::MessagePinUpdate {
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
            "You do not have permission to view this channel".to_string(),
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
            "You do not have permission to view this channel".to_string(),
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

pub async fn create_voice_token(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
) -> AppResult<Json<VoiceTokenResponse>> {
    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;

    if channel.kind != "voice" {
        return Err(AppError::BadRequest(
            "Voice tokens can only be generated for voice channels".to_string(),
        ));
    }

    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || !has_permission(ch_perms, perm::CONNECT_VOICE)
    {
        return Err(AppError::Forbidden(
            "You do not have permission to connect to this voice channel".to_string(),
        ));
    }

    ctx.ensure_not_timed_out()?;

    let can_publish = !ctx.server_muted && has_permission(ch_perms, perm::SPEAK_VOICE);

    let user = sqlx::query_as::<_, UserIdentityRow>(
        "SELECT username, display_name FROM users WHERE id = $1",
    )
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;

    let display_name = user
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(user.username);

    let now_ts = Utc::now().timestamp();
    let nbf = now_ts - 60;
    let exp = now_ts + 6 * 3600;

    let claims = LiveKitClaims {
        iss: state.config.livekit_api_key.clone(),
        sub: auth_user.user_id.to_string(),
        name: display_name,
        nbf,
        exp,
        video: LiveKitVideoGrant {
            room_join: true,
            room: channel.id.to_string(),
            can_publish,
            can_subscribe: true,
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
        channel_id = %channel.id,
        livekit_url = %state.config.livekit_url,
        can_publish,
        "Generated LiveKit voice token"
    );

    Ok(Json(VoiceTokenResponse {
        token,
        url: state.config.livekit_url.clone(),
    }))
}
