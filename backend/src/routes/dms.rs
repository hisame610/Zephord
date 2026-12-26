use anyhow::Context;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use dashmap::DashMap;
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, QueryBuilder};
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        attachment::Attachment,
        dm::{
            ActiveDmCallView, DmChannelResponse, DmMessageReplyPreview,
            DmMessageResponse,
        },
        message::MessageReactionSummary,
        user::User,
    },
    routes::{
        channels::{split_around_limits, validate_single_message_cursor},
        friends::{check_block_relationship, ordered_pair, to_public_profile},
        permissions::{group_reactions_for_user, ReactionRow},
        search::{
            escape_ilike_pattern, normalize_search_query, parse_has_filter,
            parse_search_date_range, MessageSearchResponse, SearchAuthorSummary,
            SearchHasFilter,
        },
        uploads::validate_project_storage_url,
    },
    state::{ActiveDmCall, AppState},
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

#[derive(Debug, Deserialize)]
pub struct CreateDmChannelRequest {
    pub target_user_id: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct DmMessagesQuery {
    pub before: Option<DateTime<Utc>>,
    pub around: Option<Uuid>,
    pub after: Option<Uuid>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateDmMessageRequest {
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub reply_to_id: Option<Uuid>,
    #[serde(default)]
    pub attachment_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    pub attachment_url: Option<String>,
    #[serde(default)]
    pub attachment_name: Option<String>,
    #[serde(default)]
    pub attachment_type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateDmMessageRequest {
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct ToggleDmReactionRequest {
    pub emoji: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct DmCallTokenRequest {
    #[serde(default)]
    pub is_screen_share: bool,
}

#[derive(Debug, Serialize)]
pub struct DmCallTokenResponse {
    pub token: String,
    pub url: String,
    pub room: String,
}

#[derive(Debug, Serialize)]
pub struct DmCallStateResponse {
    pub active_call: Option<ActiveDmCallView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveKitDmVideoGrant {
    room_join: bool,
    room: String,
    can_publish: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_publish_sources: Option<Vec<String>>,
    can_subscribe: bool,
    can_publish_data: bool,
}

#[derive(Debug, Serialize)]
struct LiveKitDmClaims {
    iss: String,
    sub: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<String>,
    nbf: i64,
    exp: i64,
    video: LiveKitDmVideoGrant,
}

#[derive(Debug, sqlx::FromRow)]
struct DmChannelRow {
    id: Uuid,
    user_low_id: Uuid,
    user_high_id: Uuid,
    last_message_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct DmChannelOverviewRow {
    dm_id: Uuid,
    dm_last_message_at: DateTime<Utc>,
    dm_created_at: DateTime<Utc>,
    last_message_preview: Option<String>,
    unread_count: i64,
    is_blocked_by_me: bool,
    is_blocked_by_peer: bool,
    // Peer columns mapped from users
    id: Uuid,
    username: String,
    email: String,
    password_hash: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    banner_color: String,
    bio: String,
    pronouns: String,
    status: String,
    custom_status_text: String,
    custom_status_emoji: String,
    custom_status_expires_at: Option<DateTime<Utc>>,
    profile_accent_color: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct DmMessageRow {
    id: Uuid,
    dm_channel_id: Uuid,
    sender_id: Uuid,
    content: String,
    attachment_url: Option<String>,
    attachment_name: Option<String>,
    attachment_type: Option<String>,
    edited_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    pinned_at: Option<DateTime<Utc>>,
    pinned_by: Option<Uuid>,
    message_type: String,
    call_metadata: Option<serde_json::Value>,
    reply_to_id: Option<Uuid>,
    reply_to_sender_display_name: Option<String>,
    reply_to_content: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct DmAttachmentLinkRow {
    id: Uuid,
    dm_message_id: Option<Uuid>,
    uploader_id: Uuid,
    filename: String,
    content_type: String,
    size_bytes: i64,
    url: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct DmCallUserRow {
    username: String,
    display_name: Option<String>,
}

const DM_MESSAGE_SELECT_SQL: &str = r#"
    SELECT
        m.id,
        m.dm_channel_id,
        m.sender_id,
        m.content,
        m.attachment_url,
        m.attachment_name,
        m.attachment_type,
        m.edited_at,
        m.created_at,
        m.pinned_at,
        m.pinned_by,
        m.message_type,
        m.call_metadata,
        m.reply_to_id,
        COALESCE(NULLIF(TRIM(ru.display_name), ''), ru.username) AS reply_to_sender_display_name,
        rm.content AS reply_to_content
    FROM dm_messages m
    LEFT JOIN dm_messages rm ON rm.id = m.reply_to_id
    LEFT JOIN users ru ON ru.id = rm.sender_id
"#;

const MAX_DM_PINS: i64 = 50;

fn call_to_view(call: &ActiveDmCall) -> ActiveDmCallView {
    ActiveDmCallView {
        call_id: call.call_id,
        dm_channel_id: call.dm_channel_id,
        caller_id: call.caller_id,
        callee_id: call.callee_id,
        status: call.status.clone(),
        started_at: call.started_at,
        accepted_at: call.accepted_at,
    }
}

const DM_CALL_MAX_TTL_HOURS: i64 = 6;

pub fn prune_expired_dm_calls(active_dm_calls: &DashMap<Uuid, ActiveDmCall>) {
    let cutoff = Utc::now() - ChronoDuration::hours(DM_CALL_MAX_TTL_HOURS);
    active_dm_calls.retain(|_, call| call.started_at > cutoff);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DmCallTerminationKind {
    EndedOrCancelled,
    Declined,
    RingTimeout,
}

fn compute_dm_call_outcome(
    call: &ActiveDmCall,
    kind: DmCallTerminationKind,
    now: DateTime<Utc>,
) -> (&'static str, u64) {
    match kind {
        DmCallTerminationKind::Declined => ("declined", 0),
        DmCallTerminationKind::RingTimeout => ("missed", 0),
        DmCallTerminationKind::EndedOrCancelled => {
            if call.status == "active" {
                let duration_secs = call
                    .accepted_at
                    .map(|ans| (now - ans).num_seconds().max(0) as u64)
                    .unwrap_or(0);
                ("ended", duration_secs)
            } else {
                ("missed", 0)
            }
        }
    }
}

fn validate_dm_call_accept_actor(call: &ActiveDmCall, actor_id: Uuid) -> AppResult<()> {
    if call.callee_id != actor_id && call.caller_id != actor_id {
        return Err(AppError::Forbidden(
            "Bạn không tham gia cuộc gọi này.".to_string(),
        ));
    }
    if call.status == "ringing" && call.callee_id != actor_id {
        return Err(AppError::Forbidden(
            "Chỉ người nhận cuộc gọi mới có thể chấp nhận cuộc gọi đang đổ chuông.".to_string(),
        ));
    }
    Ok(())
}

fn validate_dm_call_decline_actor(call: &ActiveDmCall, actor_id: Uuid) -> AppResult<()> {
    if call.status == "ringing" && call.callee_id != actor_id {
        return Err(AppError::Forbidden(
            "Chỉ người nhận cuộc gọi mới có thể từ chối cuộc gọi đang đổ chuông.".to_string(),
        ));
    }
    Ok(())
}

fn clone_dm_message_for_viewer(msg: &DmMessageResponse, viewer_id: Uuid) -> DmMessageResponse {
    let mut copy = msg.clone();
    for reaction in &mut copy.reactions {
        reaction.me_reacted = reaction.user_ids.contains(&viewer_id);
    }
    copy
}

async fn record_dm_call_history_message(
    pool: &PgPool,
    ws_hub: &WsHub,
    call: &ActiveDmCall,
    kind: DmCallTerminationKind,
) {
    let (status, duration_secs) = compute_dm_call_outcome(call, kind, Utc::now());
    let call_metadata = serde_json::json!({
        "status": status,
        "duration_secs": duration_secs,
        "caller_id": call.caller_id,
    });

    let inserted_id = match sqlx::query_scalar::<_, Uuid>(
        r#"
        WITH updated_channel AS (
            UPDATE dm_channels
            SET last_message_at = NOW()
            WHERE id = $1
            RETURNING id
        )
        INSERT INTO dm_messages (
            dm_channel_id,
            sender_id,
            content,
            message_type,
            call_metadata
        )
        SELECT
            uc.id,
            $2,
            '',
            'call',
            $3
        FROM updated_channel uc
        WHERE EXISTS (SELECT 1 FROM users WHERE id = $2)
        RETURNING id
        "#,
    )
    .bind(call.dm_channel_id)
    .bind(call.caller_id)
    .bind(call_metadata)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(id)) => id,
        Ok(None) => return,
        Err(err) => {
            tracing::warn!(
                dm_channel_id = %call.dm_channel_id,
                call_id = %call.call_id,
                error = %err,
                "Không thể ghi thẻ lịch sử cuộc gọi DM"
            );
            return;
        }
    };

    match fetch_single_dm_message(pool, inserted_id, Some(call.caller_id)).await {
        Ok(msg_for_caller) => {
            let msg_for_callee = clone_dm_message_for_viewer(&msg_for_caller, call.callee_id);
            ws_hub.send_to_user(
                call.caller_id,
                &ServerWsEvent::DmMessageCreated {
                    dm_channel_id: call.dm_channel_id,
                    message: msg_for_caller,
                },
            );
            ws_hub.send_to_user(
                call.callee_id,
                &ServerWsEvent::DmMessageCreated {
                    dm_channel_id: call.dm_channel_id,
                    message: msg_for_callee,
                },
            );
        }
        Err(err) => {
            tracing::warn!(
                dm_channel_id = %call.dm_channel_id,
                message_id = %inserted_id,
                error = %err,
                "Không thể tải thẻ lịch sử cuộc gọi DM để phát WebSocket"
            );
        }
    }
}

pub async fn end_dm_calls_for_user(state: &AppState, user_id: Uuid) {
    prune_expired_dm_calls(&state.active_dm_calls);
    let target_channels: Vec<(Uuid, Uuid)> = state
        .active_dm_calls
        .iter()
        .filter(|entry| {
            let c = entry.value();
            c.caller_id == user_id || c.callee_id == user_id
        })
        .map(|entry| (*entry.key(), entry.value().call_id))
        .collect();

    let mut removed_calls = Vec::new();
    for (dm_channel_id, expected_call_id) in target_channels {
        if let Some((_, call)) = state
            .active_dm_calls
            .remove_if(&dm_channel_id, |_, c| c.call_id == expected_call_id)
        {
            let event = ServerWsEvent::DmCallEnded {
                dm_channel_id,
                call_id: call.call_id,
                ended_by: user_id,
            };
            state.ws_hub.send_to_user(call.caller_id, &event);
            state.ws_hub.send_to_user(call.callee_id, &event);
            removed_calls.push(call);
        }
    }

    for call in removed_calls {
        record_dm_call_history_message(
            &state.pool,
            &state.ws_hub,
            &call,
            DmCallTerminationKind::EndedOrCancelled,
        )
        .await;
    }
}

pub async fn end_dm_call_between_users(
    state: &AppState,
    user_a: Uuid,
    user_b: Uuid,
    ended_by: Uuid,
) {
    prune_expired_dm_calls(&state.active_dm_calls);
    let target_channels: Vec<(Uuid, Uuid)> = state
        .active_dm_calls
        .iter()
        .filter(|entry| {
            let c = entry.value();
            (c.caller_id == user_a && c.callee_id == user_b)
                || (c.caller_id == user_b && c.callee_id == user_a)
        })
        .map(|entry| (*entry.key(), entry.value().call_id))
        .collect();

    let mut removed_calls = Vec::new();
    for (dm_channel_id, expected_call_id) in target_channels {
        if let Some((_, call)) = state
            .active_dm_calls
            .remove_if(&dm_channel_id, |_, c| c.call_id == expected_call_id)
        {
            let event = ServerWsEvent::DmCallEnded {
                dm_channel_id,
                call_id: call.call_id,
                ended_by,
            };
            state.ws_hub.send_to_user(call.caller_id, &event);
            state.ws_hub.send_to_user(call.callee_id, &event);
            removed_calls.push(call);
        }
    }

    for call in removed_calls {
        record_dm_call_history_message(
            &state.pool,
            &state.ws_hub,
            &call,
            DmCallTerminationKind::EndedOrCancelled,
        )
        .await;
    }
}

async fn load_dm_channel_for_member(
    pool: &PgPool,
    dm_channel_id: Uuid,
    user_id: Uuid,
) -> AppResult<(DmChannelRow, Uuid)> {
    let channel = sqlx::query_as::<_, DmChannelRow>(
        r#"
        SELECT id, user_low_id, user_high_id, last_message_at, created_at
        FROM dm_channels
        WHERE id = $1
        "#,
    )
    .bind(dm_channel_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy cuộc trò chuyện riêng tư này.".to_string()))?;

    if channel.user_low_id != user_id && channel.user_high_id != user_id {
        return Err(AppError::Forbidden(
            "Bạn không có quyền truy cập cuộc trò chuyện riêng tư này.".to_string(),
        ));
    }

    let peer_id = if channel.user_low_id == user_id {
        channel.user_high_id
    } else {
        channel.user_low_id
    };

    Ok((channel, peer_id))
}

async fn ensure_dm_not_blocked(pool: &PgPool, me: Uuid, peer: Uuid) -> AppResult<()> {
    let (blocked_by_me, blocked_by_peer) = check_block_relationship(pool, me, peer).await?;
    if blocked_by_me {
        return Err(AppError::Forbidden(
            "Bạn đang chặn người dùng này. Hãy gỡ chặn để tiếp tục nhắn tin hoặc gọi thoại."
                .to_string(),
        ));
    }
    if blocked_by_peer {
        return Err(AppError::Forbidden(
            "Không thể gửi tin nhắn hoặc gọi thoại vì người dùng này đã chặn bạn.".to_string(),
        ));
    }
    Ok(())
}

async fn fetch_dm_reactions_rows(
    pool: &PgPool,
    message_ids: &[Uuid],
) -> AppResult<Vec<ReactionRow>> {
    if message_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query_as::<_, ReactionRow>(
        r#"
        SELECT dm_message_id AS message_id, user_id, emoji
        FROM dm_reactions
        WHERE dm_message_id = ANY($1)
        ORDER BY emoji ASC
        "#,
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

async fn fetch_dm_attachment_rows(
    pool: &PgPool,
    message_ids: &[Uuid],
) -> AppResult<Vec<DmAttachmentLinkRow>> {
    if message_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query_as::<_, DmAttachmentLinkRow>(
        r#"
        SELECT id, dm_message_id, uploader_id, filename, content_type, size_bytes, url, created_at
        FROM attachments
        WHERE dm_message_id = ANY($1)
        ORDER BY created_at ASC
        "#,
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

async fn hydrate_dm_messages(
    pool: &PgPool,
    rows: Vec<DmMessageRow>,
    viewer_id: Option<Uuid>,
) -> AppResult<Vec<DmMessageResponse>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let message_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();

    let (attachment_rows, reaction_rows) = tokio::try_join!(
        fetch_dm_attachment_rows(pool, &message_ids),
        fetch_dm_reactions_rows(pool, &message_ids),
    )?;

    let mut attachments_by_msg: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for att in attachment_rows {
        if let Some(msg_id) = att.dm_message_id {
            attachments_by_msg.entry(msg_id).or_default().push(Attachment {
                id: att.id,
                message_id: None,
                uploader_id: att.uploader_id,
                filename: att.filename,
                content_type: att.content_type,
                size_bytes: att.size_bytes,
                url: att.url,
                created_at: att.created_at,
            });
        }
    }

    let mut reactions_by_msg = group_reactions_for_user(&reaction_rows, viewer_id);

    let result = rows
        .into_iter()
        .map(|row| {
            let reply_to = match (
                row.reply_to_id,
                row.reply_to_sender_display_name,
                row.reply_to_content,
            ) {
                (Some(id), Some(sender_display_name), Some(content)) => {
                    Some(DmMessageReplyPreview {
                        id,
                        sender_display_name,
                        content,
                    })
                }
                _ => None,
            };

            let attachments = attachments_by_msg.remove(&row.id).unwrap_or_default();
            let reactions = reactions_by_msg.remove(&row.id).unwrap_or_default();

            DmMessageResponse {
                id: row.id,
                dm_channel_id: row.dm_channel_id,
                sender_id: row.sender_id,
                content: row.content,
                attachment_url: row.attachment_url,
                attachment_name: row.attachment_name,
                attachment_type: row.attachment_type,
                edited_at: row.edited_at,
                created_at: row.created_at,
                pinned_at: row.pinned_at,
                pinned_by: row.pinned_by,
                message_type: row.message_type,
                call_metadata: row.call_metadata,
                reply_to,
                reactions,
                attachments,
            }
        })
        .collect();

    Ok(result)
}

async fn fetch_single_dm_message(
    pool: &PgPool,
    message_id: Uuid,
    viewer_id: Option<Uuid>,
) -> AppResult<DmMessageResponse> {
    let sql = format!("{DM_MESSAGE_SELECT_SQL} WHERE m.id = $1");
    let row = sqlx::query_as::<_, DmMessageRow>(&sql)
        .bind(message_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn.".to_string()))?;

    let mut list = hydrate_dm_messages(pool, vec![row], viewer_id).await?;
    list.pop()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn.".to_string()))
}

pub async fn list_dm_channels(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<DmChannelResponse>>> {
    let me = auth_user.user_id;
    prune_expired_dm_calls(&state.active_dm_calls);

    let rows = sqlx::query_as::<_, DmChannelOverviewRow>(
        r#"
        SELECT
            dc.id AS dm_id,
            dc.last_message_at AS dm_last_message_at,
            dc.created_at AS dm_created_at,
            lm.preview AS last_message_preview,
            COALESCE(unread.cnt, 0) AS unread_count,
            EXISTS(
                SELECT 1 FROM user_blocks ub WHERE ub.blocker_id = $1 AND ub.blocked_id = u.id
            ) AS is_blocked_by_me,
            EXISTS(
                SELECT 1 FROM user_blocks ub WHERE ub.blocker_id = u.id AND ub.blocked_id = $1
            ) AS is_blocked_by_peer,
            u.id,
            u.username,
            u.email,
            u.password_hash,
            u.display_name,
            u.avatar_url,
            u.banner_url,
            u.banner_color,
            u.bio,
            u.pronouns,
            u.status,
            u.custom_status_text,
            u.custom_status_emoji,
            u.custom_status_expires_at,
            u.profile_accent_color,
            u.created_at,
            u.updated_at
        FROM dm_channels dc
        INNER JOIN users u ON u.id = CASE
            WHEN dc.user_low_id = $1 THEN dc.user_high_id
            ELSE dc.user_low_id
        END
        LEFT JOIN dm_read_states rs ON rs.dm_channel_id = dc.id AND rs.user_id = $1
        LEFT JOIN LATERAL (
            SELECT
                CASE
                    WHEN m.message_type = 'call' THEN
                        CASE m.call_metadata->>'status'
                            WHEN 'missed' THEN 'Cuộc gọi nhỡ'
                            WHEN 'declined' THEN 'Cuộc gọi bị từ chối'
                            ELSE 'Cuộc gọi thoại'
                        END
                    WHEN NULLIF(TRIM(m.content), '') IS NOT NULL THEN LEFT(TRIM(m.content), 120)
                    WHEN m.attachment_name IS NOT NULL THEN '[Tệp] ' || m.attachment_name
                    ELSE '[Tệp đính kèm]'
                END AS preview
            FROM dm_messages m
            WHERE m.dm_channel_id = dc.id
            ORDER BY m.created_at DESC
            LIMIT 1
        ) lm ON TRUE
        LEFT JOIN LATERAL (
            SELECT COUNT(*)::bigint AS cnt
            FROM dm_messages m
            WHERE m.dm_channel_id = dc.id
              AND m.sender_id <> $1
              AND m.created_at > COALESCE(rs.last_read_at, TO_TIMESTAMP(0))
        ) unread ON TRUE
        WHERE dc.user_low_id = $1 OR dc.user_high_id = $1
        ORDER BY dc.last_message_at DESC
        LIMIT 200
        "#,
    )
    .bind(me)
    .fetch_all(&state.pool)
    .await?;

    let channels = rows
        .into_iter()
        .map(|row| {
            let active_call = state
                .active_dm_calls
                .get(&row.dm_id)
                .map(|c| call_to_view(c.value()));
            let user = User {
                id: row.id,
                username: row.username,
                email: row.email,
                password_hash: row.password_hash,
                display_name: row.display_name,
                avatar_url: row.avatar_url,
                banner_url: row.banner_url,
                banner_color: row.banner_color,
                bio: row.bio,
                pronouns: row.pronouns,
                status: row.status,
                custom_status_text: row.custom_status_text,
                custom_status_emoji: row.custom_status_emoji,
                custom_status_expires_at: row.custom_status_expires_at,
                profile_accent_color: row.profile_accent_color,
                created_at: row.created_at,
                updated_at: row.updated_at,
            };
            let mut peer = to_public_profile(&state.ws_hub, user);
            if row.is_blocked_by_peer {
                peer.status = "offline".to_string();
                peer.activity = None;
            } else if row.is_blocked_by_me {
                peer.activity = None;
            }
            DmChannelResponse {
                id: row.dm_id,
                peer,
                last_message_at: row.dm_last_message_at,
                last_message_preview: row.last_message_preview,
                unread_count: row.unread_count,
                is_blocked_by_me: row.is_blocked_by_me,
                is_blocked_by_peer: row.is_blocked_by_peer,
                active_call,
                created_at: row.dm_created_at,
            }
        })
        .collect();

    Ok(Json(channels))
}

pub async fn get_or_create_dm_channel(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<CreateDmChannelRequest>,
) -> AppResult<Json<DmChannelResponse>> {
    let me = auth_user.user_id;
    let target_id = payload.target_user_id;

    if target_id == me {
        return Err(AppError::BadRequest(
            "Bạn không thể tạo cuộc trò chuyện riêng tư với chính mình.".to_string(),
        ));
    }

    let (peer_user_opt, _) = tokio::try_join!(
        async {
            sqlx::query_as::<_, User>(
                r#"
                SELECT id, username, email, password_hash, display_name, avatar_url,
                    banner_url, banner_color, bio, pronouns, status, custom_status_text,
                    custom_status_emoji, custom_status_expires_at, profile_accent_color,
                    created_at, updated_at
                FROM users
                WHERE id = $1
                "#,
            )
            .bind(target_id)
            .fetch_optional(&state.pool)
            .await
            .map_err(AppError::from)
        },
        ensure_dm_not_blocked(&state.pool, me, target_id),
    )?;
    let peer_user =
        peer_user_opt.ok_or_else(|| AppError::NotFound("Không tìm thấy người dùng này.".to_string()))?;

    let (low_id, high_id) = ordered_pair(me, target_id);

    let channel = sqlx::query_as::<_, DmChannelRow>(
        r#"
        INSERT INTO dm_channels (user_low_id, user_high_id)
        VALUES ($1, $2)
        ON CONFLICT (user_low_id, user_high_id)
        DO UPDATE SET user_low_id = EXCLUDED.user_low_id
        RETURNING id, user_low_id, user_high_id, last_message_at, created_at
        "#,
    )
    .bind(low_id)
    .bind(high_id)
    .fetch_one(&state.pool)
    .await?;

    let (last_message_preview, unread_count, peer_unread_count, me_user) = tokio::try_join!(
        async {
            sqlx::query_scalar::<_, Option<String>>(
                r#"
                SELECT
                    CASE
                        WHEN message_type = 'call' THEN
                            CASE call_metadata->>'status'
                                WHEN 'missed' THEN 'Cuộc gọi nhỡ'
                                WHEN 'declined' THEN 'Cuộc gọi bị từ chối'
                                ELSE 'Cuộc gọi thoại'
                            END
                        WHEN NULLIF(TRIM(content), '') IS NOT NULL THEN LEFT(TRIM(content), 120)
                        WHEN attachment_name IS NOT NULL THEN '[Tệp] ' || attachment_name
                        ELSE '[Tệp đính kèm]'
                    END
                FROM dm_messages
                WHERE dm_channel_id = $1
                ORDER BY created_at DESC
                LIMIT 1
                "#,
            )
            .bind(channel.id)
            .fetch_optional(&state.pool)
            .await
            .map(|opt| opt.flatten())
            .map_err(AppError::from)
        },
        async {
            sqlx::query_scalar::<_, i64>(
                r#"
                SELECT COUNT(*)::bigint
                FROM dm_messages m
                LEFT JOIN dm_read_states rs ON rs.dm_channel_id = m.dm_channel_id AND rs.user_id = $2
                WHERE m.dm_channel_id = $1
                  AND m.sender_id <> $2
                  AND m.created_at > COALESCE(rs.last_read_at, TO_TIMESTAMP(0))
                "#,
            )
            .bind(channel.id)
            .bind(me)
            .fetch_one(&state.pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_scalar::<_, i64>(
                r#"
                SELECT COUNT(*)::bigint
                FROM dm_messages m
                LEFT JOIN dm_read_states rs ON rs.dm_channel_id = m.dm_channel_id AND rs.user_id = $2
                WHERE m.dm_channel_id = $1
                  AND m.sender_id <> $2
                  AND m.created_at > COALESCE(rs.last_read_at, TO_TIMESTAMP(0))
                "#,
            )
            .bind(channel.id)
            .bind(target_id)
            .fetch_one(&state.pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, User>(
                r#"
                SELECT id, username, email, password_hash, display_name, avatar_url,
                    banner_url, banner_color, bio, pronouns, status, custom_status_text,
                    custom_status_emoji, custom_status_expires_at, profile_accent_color,
                    created_at, updated_at
                FROM users
                WHERE id = $1
                "#,
            )
            .bind(me)
            .fetch_optional(&state.pool)
            .await
            .map_err(AppError::from)
        },
    )?;

    let active_call = state
        .active_dm_calls
        .get(&channel.id)
        .map(|c| call_to_view(c.value()));

    if let Some(me_user) = me_user {
        let peer_dm_response = DmChannelResponse {
            id: channel.id,
            peer: to_public_profile(&state.ws_hub, me_user),
            last_message_at: channel.last_message_at,
            last_message_preview: last_message_preview.clone(),
            unread_count: peer_unread_count,
            is_blocked_by_me: false,
            is_blocked_by_peer: false,
            active_call: active_call.clone(),
            created_at: channel.created_at,
        };
        state.ws_hub.send_to_user(
            target_id,
            &ServerWsEvent::DmChannelCreated {
                channel: peer_dm_response,
            },
        );
    }

    Ok(Json(DmChannelResponse {
        id: channel.id,
        peer: to_public_profile(&state.ws_hub, peer_user),
        last_message_at: channel.last_message_at,
        last_message_preview,
        unread_count,
        is_blocked_by_me: false,
        is_blocked_by_peer: false,
        active_call,
        created_at: channel.created_at,
    }))
}

pub async fn get_dm_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
    Query(query): Query<DmMessagesQuery>,
) -> AppResult<Json<Vec<DmMessageResponse>>> {
    validate_single_message_cursor(
        query.before.is_some(),
        query.after.is_some(),
        query.around.is_some(),
    )?;

    let me = auth_user.user_id;
    let (_channel, _peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    let rows = if let Some(around_id) = query.around {
        let limit = query.limit.unwrap_or(50).clamp(1, 50);
        let (older_or_eq_limit, newer_limit) = split_around_limits(limit);

        let anchor_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM dm_messages WHERE id = $1 AND dm_channel_id = $2",
        )
        .bind(around_id)
        .bind(dm_channel_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(
                "Không tìm thấy tin nhắn yêu cầu trong cuộc trò chuyện này.".to_string(),
            )
        })?;

        let sql = format!(
            r#"
            SELECT * FROM (
                (
                    {DM_MESSAGE_SELECT_SQL}
                    WHERE m.dm_channel_id = $1
                      AND (m.created_at, m.id) <= ($2, $3)
                    ORDER BY m.created_at DESC, m.id DESC
                    LIMIT $4
                )
                UNION ALL
                (
                    {DM_MESSAGE_SELECT_SQL}
                    WHERE m.dm_channel_id = $1
                      AND (m.created_at, m.id) > ($2, $3)
                    ORDER BY m.created_at ASC, m.id ASC
                    LIMIT $5
                )
            ) AS around_msgs
            ORDER BY around_msgs.created_at ASC, around_msgs.id ASC
            "#
        );

        sqlx::query_as::<_, DmMessageRow>(&sql)
            .bind(dm_channel_id)
            .bind(anchor_created_at)
            .bind(around_id)
            .bind(older_or_eq_limit)
            .bind(newer_limit)
            .fetch_all(&state.pool)
            .await?
    } else if let Some(after_id) = query.after {
        let limit = query.limit.unwrap_or(50).clamp(1, 50);

        let anchor_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM dm_messages WHERE id = $1 AND dm_channel_id = $2",
        )
        .bind(after_id)
        .bind(dm_channel_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(
                "Không tìm thấy tin nhắn yêu cầu trong cuộc trò chuyện này.".to_string(),
            )
        })?;

        let sql = format!(
            r#"
            {DM_MESSAGE_SELECT_SQL}
            WHERE m.dm_channel_id = $1
              AND (m.created_at, m.id) > ($2, $3)
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT $4
            "#
        );

        sqlx::query_as::<_, DmMessageRow>(&sql)
            .bind(dm_channel_id)
            .bind(anchor_created_at)
            .bind(after_id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
    } else {
        let limit = query.limit.unwrap_or(50).clamp(1, 100);
        let mut rows = if let Some(before) = query.before {
            let sql = format!(
                "{DM_MESSAGE_SELECT_SQL} WHERE m.dm_channel_id = $1 AND m.created_at < $2 ORDER BY m.created_at DESC LIMIT $3"
            );
            sqlx::query_as::<_, DmMessageRow>(&sql)
                .bind(dm_channel_id)
                .bind(before)
                .bind(limit)
                .fetch_all(&state.pool)
                .await?
        } else {
            let sql = format!(
                "{DM_MESSAGE_SELECT_SQL} WHERE m.dm_channel_id = $1 ORDER BY m.created_at DESC LIMIT $2"
            );
            sqlx::query_as::<_, DmMessageRow>(&sql)
                .bind(dm_channel_id)
                .bind(limit)
                .fetch_all(&state.pool)
                .await?
        };
        rows.reverse();
        rows
    };

    let hydrated = hydrate_dm_messages(&state.pool, rows, Some(me)).await?;
    Ok(Json(hydrated))
}

pub async fn list_dm_pins(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<Json<Vec<DmMessageResponse>>> {
    let me = auth_user.user_id;
    let (_channel, _peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    let sql = format!(
        r#"
        {DM_MESSAGE_SELECT_SQL}
        WHERE m.dm_channel_id = $1
          AND m.pinned_at IS NOT NULL
        ORDER BY m.pinned_at DESC, m.created_at DESC
        LIMIT $2
        "#
    );

    let rows = sqlx::query_as::<_, DmMessageRow>(&sql)
        .bind(dm_channel_id)
        .bind(MAX_DM_PINS)
        .fetch_all(&state.pool)
        .await?;

    let hydrated = hydrate_dm_messages(&state.pool, rows, Some(me)).await?;
    Ok(Json(hydrated))
}

pub async fn pin_dm_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((dm_channel_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<DmMessageResponse>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    let mut tx = state.pool.begin().await?;

    sqlx::query_scalar::<_, Uuid>("SELECT id FROM dm_channels WHERE id = $1 FOR UPDATE")
        .bind(dm_channel_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| {
            AppError::NotFound("Không tìm thấy cuộc trò chuyện riêng tư này.".to_string())
        })?;

    let (existing_pinned_at, message_type) = sqlx::query_as::<_, (Option<DateTime<Utc>>, String)>(
        "SELECT pinned_at, message_type FROM dm_messages WHERE id = $1 AND dm_channel_id = $2",
    )
    .bind(message_id)
    .bind(dm_channel_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::NotFound(
            "Không tìm thấy tin nhắn trong cuộc trò chuyện này.".to_string(),
        )
    })?;

    if message_type == "call" {
        return Err(AppError::BadRequest(
            "Không thể ghim thẻ lịch sử cuộc gọi.".to_string(),
        ));
    }

    if existing_pinned_at.is_none() {
        let pin_count = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*)::bigint FROM dm_messages WHERE dm_channel_id = $1 AND pinned_at IS NOT NULL",
        )
        .bind(dm_channel_id)
        .fetch_one(&mut *tx)
        .await?;

        if pin_count >= MAX_DM_PINS {
            return Err(AppError::BadRequest(format!(
                "Cuộc trò chuyện này chỉ có thể ghim tối đa {MAX_DM_PINS} tin nhắn."
            )));
        }

        sqlx::query(
            r#"
            UPDATE dm_messages
            SET pinned_at = NOW(),
                pinned_by = $1
            WHERE id = $2 AND dm_channel_id = $3
            "#,
        )
        .bind(me)
        .bind(message_id)
        .bind(dm_channel_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    let msg_for_me = fetch_single_dm_message(&state.pool, message_id, Some(me)).await?;
    let msg_for_peer = clone_dm_message_for_viewer(&msg_for_me, peer_id);

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::DmMessagePinUpdate {
            dm_channel_id,
            message_id,
            is_pinned: true,
            pinned_at: msg_for_me.pinned_at,
            pinned_by: msg_for_me.pinned_by,
            message: Some(msg_for_me.clone()),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmMessagePinUpdate {
            dm_channel_id,
            message_id,
            is_pinned: true,
            pinned_at: msg_for_peer.pinned_at,
            pinned_by: msg_for_peer.pinned_by,
            message: Some(msg_for_peer),
        },
    );

    Ok(Json(msg_for_me))
}

pub async fn unpin_dm_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((dm_channel_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<DmMessageResponse>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    let updated_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        UPDATE dm_messages
        SET pinned_at = NULL,
            pinned_by = NULL
        WHERE id = $1 AND dm_channel_id = $2
        RETURNING id
        "#,
    )
    .bind(message_id)
    .bind(dm_channel_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound(
            "Không tìm thấy tin nhắn trong cuộc trò chuyện này.".to_string(),
        )
    })?;

    let msg_for_me = fetch_single_dm_message(&state.pool, updated_id, Some(me)).await?;
    let msg_for_peer = clone_dm_message_for_viewer(&msg_for_me, peer_id);

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::DmMessagePinUpdate {
            dm_channel_id,
            message_id: updated_id,
            is_pinned: false,
            pinned_at: None,
            pinned_by: None,
            message: Some(msg_for_me.clone()),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmMessagePinUpdate {
            dm_channel_id,
            message_id: updated_id,
            is_pinned: false,
            pinned_at: None,
            pinned_by: None,
            message: Some(msg_for_peer),
        },
    );

    Ok(Json(msg_for_me))
}

pub async fn send_dm_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
    Json(payload): Json<CreateDmMessageRequest>,
) -> AppResult<(StatusCode, Json<DmMessageResponse>)> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    let trimmed = payload.content.trim().to_string();
    if trimmed.chars().count() > 4000 {
        return Err(AppError::BadRequest(
            "Tin nhắn không được vượt quá 4000 ký tự.".to_string(),
        ));
    }

    let attachment_ids = payload.attachment_ids.unwrap_or_default();
    if attachment_ids.len() > 10 {
        return Err(AppError::BadRequest(
            "Mỗi tin nhắn chỉ đính kèm tối đa 10 tệp.".to_string(),
        ));
    }

    let direct_url = match payload
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(validate_project_storage_url(
            &state.config,
            raw,
            "tệp đính kèm",
        )?),
        None => None,
    };

    if trimmed.is_empty() && attachment_ids.is_empty() && direct_url.is_none() {
        return Err(AppError::BadRequest(
            "Tin nhắn không được để trống.".to_string(),
        ));
    }

    if let Some(reply_id) = payload.reply_to_id {
        let reply_channel = sqlx::query_scalar::<_, Option<Uuid>>(
            "SELECT dm_channel_id FROM dm_messages WHERE id = $1",
        )
        .bind(reply_id)
        .fetch_optional(&state.pool)
        .await?
        .flatten();

        if reply_channel != Some(dm_channel_id) {
            return Err(AppError::BadRequest(
                "Tin nhắn được trả lời không thuộc cuộc trò chuyện này.".to_string(),
            ));
        }
    }

    let mut tx = state.pool.begin().await?;

    let mut att_url = direct_url;
    let mut att_name = payload
        .attachment_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut att_type = payload
        .attachment_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if !attachment_ids.is_empty() {
        let pending_attachments = sqlx::query_as::<_, DmAttachmentLinkRow>(
            r#"
            SELECT id, dm_message_id, uploader_id, filename, content_type, size_bytes, url, created_at
            FROM attachments
            WHERE id = ANY($1)
              AND uploader_id = $2
              AND message_id IS NULL
              AND dm_message_id IS NULL
            ORDER BY created_at ASC
            "#,
        )
        .bind(&attachment_ids)
        .bind(me)
        .fetch_all(&mut *tx)
        .await?;

        if pending_attachments.len() != attachment_ids.len() {
            return Err(AppError::BadRequest(
                "Một hoặc nhiều tệp đính kèm không hợp lệ hoặc đã được sử dụng.".to_string(),
            ));
        }

        if att_url.is_none() {
            if let Some(first) = pending_attachments.first() {
                att_url = Some(first.url.clone());
                att_name = Some(first.filename.clone());
                att_type = Some(first.content_type.clone());
            }
        }
    }

    let inserted_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO dm_messages (
            dm_channel_id,
            sender_id,
            content,
            attachment_url,
            attachment_name,
            attachment_type,
            reply_to_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id
        "#,
    )
    .bind(dm_channel_id)
    .bind(me)
    .bind(&trimmed)
    .bind(&att_url)
    .bind(&att_name)
    .bind(&att_type)
    .bind(payload.reply_to_id)
    .fetch_one(&mut *tx)
    .await?;

    if !attachment_ids.is_empty() {
        let updated = sqlx::query(
            r#"
            UPDATE attachments
            SET dm_message_id = $1
            WHERE id = ANY($2)
              AND uploader_id = $3
              AND message_id IS NULL
              AND dm_message_id IS NULL
            "#,
        )
        .bind(inserted_id)
        .bind(&attachment_ids)
        .bind(me)
        .execute(&mut *tx)
        .await?;

        if updated.rows_affected() != attachment_ids.len() as u64 {
            return Err(AppError::BadRequest(
                "Một hoặc nhiều tệp đính kèm không hợp lệ hoặc đã được sử dụng.".to_string(),
            ));
        }
    }

    sqlx::query("UPDATE dm_channels SET last_message_at = NOW() WHERE id = $1")
        .bind(dm_channel_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO dm_read_states (user_id, dm_channel_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, dm_channel_id)
        DO UPDATE SET last_read_at = NOW()
        "#,
    )
    .bind(me)
    .bind(dm_channel_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let msg_for_sender = fetch_single_dm_message(&state.pool, inserted_id, Some(me)).await?;
    let msg_for_peer = clone_dm_message_for_viewer(&msg_for_sender, peer_id);

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::DmMessageCreated {
            dm_channel_id,
            message: msg_for_sender.clone(),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmMessageCreated {
            dm_channel_id,
            message: msg_for_peer,
        },
    );

    Ok((StatusCode::CREATED, Json(msg_for_sender)))
}

pub async fn edit_dm_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((dm_channel_id, message_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateDmMessageRequest>,
) -> AppResult<Json<DmMessageResponse>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    let (sender_id, message_type) = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT sender_id, message_type FROM dm_messages WHERE id = $1 AND dm_channel_id = $2",
    )
    .bind(message_id)
    .bind(dm_channel_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn cần sửa.".to_string()))?;

    if message_type == "call" {
        return Err(AppError::BadRequest(
            "Không thể chỉnh sửa thẻ lịch sử cuộc gọi.".to_string(),
        ));
    }

    if sender_id != me {
        return Err(AppError::Forbidden(
            "Bạn chỉ có thể chỉnh sửa tin nhắn của chính mình.".to_string(),
        ));
    }

    let trimmed = payload.content.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 4000 {
        return Err(AppError::BadRequest(
            "Nội dung tin nhắn phải từ 1 đến 4000 ký tự.".to_string(),
        ));
    }

    sqlx::query("UPDATE dm_messages SET content = $1, edited_at = NOW() WHERE id = $2")
        .bind(&trimmed)
        .bind(message_id)
        .execute(&state.pool)
        .await?;

    let msg_for_sender = fetch_single_dm_message(&state.pool, message_id, Some(me)).await?;
    let msg_for_peer = clone_dm_message_for_viewer(&msg_for_sender, peer_id);

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::DmMessageUpdated {
            dm_channel_id,
            message: msg_for_sender.clone(),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmMessageUpdated {
            dm_channel_id,
            message: msg_for_peer,
        },
    );

    Ok(Json(msg_for_sender))
}

pub async fn delete_dm_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((dm_channel_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    let sender_id = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT sender_id FROM dm_messages WHERE id = $1 AND dm_channel_id = $2",
    )
    .bind(message_id)
    .bind(dm_channel_id)
    .fetch_optional(&state.pool)
    .await?
    .flatten()
    .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn cần xóa.".to_string()))?;

    if sender_id != me {
        return Err(AppError::Forbidden(
            "Bạn chỉ có thể xóa tin nhắn của chính mình.".to_string(),
        ));
    }

    sqlx::query("DELETE FROM dm_messages WHERE id = $1")
        .bind(message_id)
        .execute(&state.pool)
        .await?;

    let event = ServerWsEvent::DmMessageDeleted {
        dm_channel_id,
        message_id,
    };
    state.ws_hub.send_to_user(me, &event);
    state.ws_hub.send_to_user(peer_id, &event);

    Ok(StatusCode::NO_CONTENT)
}

pub async fn toggle_dm_reaction(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((dm_channel_id, message_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<ToggleDmReactionRequest>,
) -> AppResult<Json<Vec<MessageReactionSummary>>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    let emoji = payload.emoji.trim().to_string();
    if emoji.is_empty() || emoji.chars().count() > 128 {
        return Err(AppError::BadRequest(
            "Biểu tượng cảm xúc không hợp lệ.".to_string(),
        ));
    }

    let msg_exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM dm_messages WHERE id = $1 AND dm_channel_id = $2)",
    )
    .bind(message_id)
    .bind(dm_channel_id)
    .fetch_one(&state.pool)
    .await?;

    if !msg_exists {
        return Err(AppError::NotFound("Không tìm thấy tin nhắn.".to_string()));
    }

    let deleted = sqlx::query_scalar::<_, String>(
        r#"
        DELETE FROM dm_reactions
        WHERE dm_message_id = $1 AND user_id = $2 AND emoji = $3
        RETURNING emoji
        "#,
    )
    .bind(message_id)
    .bind(me)
    .bind(&emoji)
    .fetch_optional(&state.pool)
    .await?;

    if deleted.is_none() {
        sqlx::query(
            r#"
            INSERT INTO dm_reactions (dm_message_id, user_id, emoji)
            VALUES ($1, $2, $3)
            ON CONFLICT (dm_message_id, user_id, emoji) DO NOTHING
            "#,
        )
        .bind(message_id)
        .bind(me)
        .bind(&emoji)
        .execute(&state.pool)
        .await?;
    }

    let rows = fetch_dm_reactions_rows(&state.pool, &[message_id]).await?;
    let my_reactions = group_reactions_for_user(&rows, Some(me))
        .remove(&message_id)
        .unwrap_or_default();
    let peer_reactions = group_reactions_for_user(&rows, Some(peer_id))
        .remove(&message_id)
        .unwrap_or_default();

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::DmReactionUpdated {
            dm_channel_id,
            message_id,
            reactions: my_reactions.clone(),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmReactionUpdated {
            dm_channel_id,
            message_id,
            reactions: peer_reactions,
        },
    );

    Ok(Json(my_reactions))
}

pub async fn mark_dm_read(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    sqlx::query(
        r#"
        INSERT INTO dm_read_states (user_id, dm_channel_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, dm_channel_id)
        DO UPDATE SET last_read_at = NOW()
        "#,
    )
    .bind(me)
    .bind(dm_channel_id)
    .execute(&state.pool)
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

pub async fn send_dm_typing(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    let display_name = sqlx::query_scalar::<_, Option<String>>(
        "SELECT display_name FROM users WHERE id = $1",
    )
    .bind(me)
    .fetch_optional(&state.pool)
    .await?
    .flatten();

    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmTyping {
            dm_channel_id,
            user_id: me,
            username: auth_user.username,
            display_name,
        },
    );

    Ok(StatusCode::NO_CONTENT)
}

pub async fn start_dm_call(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<Json<ActiveDmCallView>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    prune_expired_dm_calls(&state.active_dm_calls);

    if let Some(existing) = state.active_dm_calls.get(&dm_channel_id) {
        if existing.status == "ringing" || existing.status == "active" {
            return Err(AppError::Conflict(
                "Cuộc gọi trong cuộc trò chuyện này đang diễn ra.".to_string(),
            ));
        }
    }

    let caller_busy_elsewhere = state.active_dm_calls.iter().any(|entry| {
        let c = entry.value();
        *entry.key() != dm_channel_id
            && (c.status == "ringing" || c.status == "active")
            && (c.caller_id == me || c.callee_id == me)
    });
    if caller_busy_elsewhere {
        return Err(AppError::Conflict(
            "Bạn đang tham gia một cuộc gọi riêng tư khác. Vui lòng kết thúc cuộc gọi hiện tại trước."
                .to_string(),
        ));
    }

    let caller = sqlx::query_as::<_, User>(
        r#"
        SELECT id, username, email, password_hash, display_name, avatar_url,
            banner_url, banner_color, bio, pronouns, status, custom_status_text,
            custom_status_emoji, custom_status_expires_at, profile_accent_color,
            created_at, updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(me)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy thông tin người gọi.".to_string()))?;

    let call_id = Uuid::new_v4();
    let started_at = Utc::now();
    let new_call = ActiveDmCall {
        call_id,
        dm_channel_id,
        caller_id: me,
        callee_id: peer_id,
        status: "ringing".to_string(),
        started_at,
        accepted_at: None,
    };

    match state.active_dm_calls.entry(dm_channel_id) {
        dashmap::mapref::entry::Entry::Occupied(mut occupied) => {
            let existing = occupied.get();
            if existing.status == "ringing" || existing.status == "active" {
                return Err(AppError::Conflict(
                    "Cuộc gọi trong cuộc trò chuyện này đang diễn ra.".to_string(),
                ));
            }
            occupied.insert(new_call.clone());
        }
        dashmap::mapref::entry::Entry::Vacant(vacant) => {
            vacant.insert(new_call.clone());
        }
    }

    let caller_profile = to_public_profile(&state.ws_hub, caller);
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::DmCallIncoming {
            dm_channel_id,
            call_id,
            caller: caller_profile,
            started_at,
        },
    );

    let active_calls = state.active_dm_calls.clone();
    let ws_hub = state.ws_hub.clone();
    let pool = state.pool.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let removed = active_calls.remove_if(&dm_channel_id, |_, c| {
            c.call_id == call_id && c.status == "ringing"
        });
        if let Some((_, missed_call)) = removed {
            let missed_event = ServerWsEvent::DmCallMissed {
                dm_channel_id,
                call_id,
                caller_id: missed_call.caller_id,
            };
            ws_hub.send_to_user(missed_call.caller_id, &missed_event);
            ws_hub.send_to_user(missed_call.callee_id, &missed_event);
            record_dm_call_history_message(
                &pool,
                &ws_hub,
                &missed_call,
                DmCallTerminationKind::RingTimeout,
            )
            .await;
        }
    });

    Ok(Json(call_to_view(&new_call)))
}

pub async fn accept_dm_call(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<Json<ActiveDmCallView>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;
    prune_expired_dm_calls(&state.active_dm_calls);

    let updated = {
        let mut entry = state
            .active_dm_calls
            .get_mut(&dm_channel_id)
            .ok_or_else(|| {
                AppError::NotFound("Cuộc gọi đã kết thúc hoặc không còn tồn tại.".to_string())
            })?;

        validate_dm_call_accept_actor(entry.value(), me)?;

        if entry.status != "active" {
            entry.status = "active".to_string();
            entry.accepted_at = Some(Utc::now());
        }

        call_to_view(entry.value())
    };

    let accepted_at = updated.accepted_at.unwrap_or_else(Utc::now);
    let event = ServerWsEvent::DmCallAccepted {
        dm_channel_id,
        call_id: updated.call_id,
        accepted_by: me,
        accepted_at,
    };
    state.ws_hub.send_to_user(me, &event);
    state.ws_hub.send_to_user(peer_id, &event);

    Ok(Json(updated))
}

pub async fn decline_dm_call(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    if let Some(existing) = state.active_dm_calls.get(&dm_channel_id) {
        validate_dm_call_decline_actor(existing.value(), me)?;
    }

    if let Some((_, call)) = state
        .active_dm_calls
        .remove_if(&dm_channel_id, |_, c| c.status == "ringing" && c.callee_id == me)
    {
        let event = ServerWsEvent::DmCallDeclined {
            dm_channel_id,
            call_id: call.call_id,
            declined_by: me,
        };
        state.ws_hub.send_to_user(peer_id, &event);
        state.ws_hub.send_to_user(me, &event);
        record_dm_call_history_message(
            &state.pool,
            &state.ws_hub,
            &call,
            DmCallTerminationKind::Declined,
        )
        .await;
    }

    Ok(StatusCode::NO_CONTENT)
}

pub async fn end_dm_call(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;

    if let Some((_, call)) = state.active_dm_calls.remove_if(&dm_channel_id, |_, c| {
        (c.status == "ringing" || c.status == "active")
            && (c.caller_id == me || c.callee_id == me)
    }) {
        let event = ServerWsEvent::DmCallEnded {
            dm_channel_id,
            call_id: call.call_id,
            ended_by: me,
        };
        state.ws_hub.send_to_user(me, &event);
        state.ws_hub.send_to_user(peer_id, &event);
        record_dm_call_history_message(
            &state.pool,
            &state.ws_hub,
            &call,
            DmCallTerminationKind::EndedOrCancelled,
        )
        .await;
    }

    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_dm_call_state(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
) -> AppResult<Json<DmCallStateResponse>> {
    let me = auth_user.user_id;
    let (_channel, _peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    prune_expired_dm_calls(&state.active_dm_calls);

    let active_call = state
        .active_dm_calls
        .get(&dm_channel_id)
        .map(|entry| call_to_view(entry.value()));

    Ok(Json(DmCallStateResponse { active_call }))
}

pub async fn create_dm_call_token(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
    payload: Option<Json<DmCallTokenRequest>>,
) -> AppResult<Json<DmCallTokenResponse>> {
    let me = auth_user.user_id;
    let (_channel, peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, me).await?;
    ensure_dm_not_blocked(&state.pool, me, peer_id).await?;

    prune_expired_dm_calls(&state.active_dm_calls);
    let has_active_call = state
        .active_dm_calls
        .get(&dm_channel_id)
        .is_some_and(|entry| {
            let c = entry.value();
            (c.status == "ringing" || c.status == "active")
                && (c.caller_id == me || c.callee_id == me)
        });
    if !has_active_call {
        return Err(AppError::Forbidden(
            "Không có cuộc gọi nào đang hoạt động trong cuộc trò chuyện này.".to_string(),
        ));
    }

    let is_screen_share = payload.is_some_and(|body| body.0.is_screen_share);

    let user = sqlx::query_as::<_, DmCallUserRow>(
        "SELECT username, display_name FROM users WHERE id = $1",
    )
    .bind(me)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy thông tin tài khoản.".to_string()))?;

    let display_name = user
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(user.username);

    let room_name = format!("dm_{dm_channel_id}");
    let now_ts = Utc::now().timestamp();

    let (identity, metadata, video) = if is_screen_share {
        (
            format!("{me}__screen"),
            Some(
                serde_json::json!({
                    "isScreenPublisher": true,
                    "ownerUserId": me.to_string(),
                })
                .to_string(),
            ),
            LiveKitDmVideoGrant {
                room_join: true,
                room: room_name.clone(),
                can_publish: true,
                can_publish_sources: Some(vec![
                    "screen_share".to_string(),
                    "screen_share_audio".to_string(),
                ]),
                can_subscribe: false,
                can_publish_data: false,
            },
        )
    } else {
        (
            me.to_string(),
            None,
            LiveKitDmVideoGrant {
                room_join: true,
                room: room_name.clone(),
                can_publish: true,
                can_publish_sources: None,
                can_subscribe: true,
                can_publish_data: true,
            },
        )
    };

    let claims = LiveKitDmClaims {
        iss: state.config.livekit_api_key.clone(),
        sub: identity,
        name: display_name,
        metadata,
        nbf: now_ts - 60,
        exp: now_ts + 6 * 3600,
        video,
    };

    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(state.config.livekit_api_secret.as_bytes()),
    )
    .context("Không thể ký LiveKit token cho cuộc gọi DM")?;

    Ok(Json(DmCallTokenResponse {
        token,
        url: state.config.livekit_url.clone(),
        room: room_name,
    }))
}

#[derive(Debug, Deserialize)]
pub struct DmMessageSearchQuery {
    pub q: Option<String>,
    pub author_id: Option<Uuid>,
    pub has: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DmMessageSearchItem {
    #[serde(flatten)]
    pub message: DmMessageResponse,
    pub author: Option<SearchAuthorSummary>,
}

#[derive(Debug, sqlx::FromRow)]
struct DmAuthorRow {
    id: Uuid,
    username: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
}

fn push_dm_search_where<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    dm_channel_id: Uuid,
    q_pattern: Option<&'a str>,
    author_id: Option<Uuid>,
    has_filter: Option<SearchHasFilter>,
    date_from: Option<DateTime<Utc>>,
    date_to: Option<DateTime<Utc>>,
) {
    qb.push(" WHERE m.dm_channel_id = ")
        .push_bind(dm_channel_id)
        .push(" AND m.message_type = 'default'");

    if let Some(pattern) = q_pattern {
        qb.push(" AND m.content ILIKE ")
            .push_bind(pattern)
            .push(r#" ESCAPE '\'"#);
    }

    if let Some(author_id) = author_id {
        qb.push(" AND m.sender_id = ").push_bind(author_id);
    }

    if let Some(has) = has_filter {
        match has {
            SearchHasFilter::Link => {
                qb.push(" AND m.content ~* 'https?://'");
            }
            SearchHasFilter::File => {
                qb.push(
                    r#" AND (
                        m.attachment_url IS NOT NULL
                        OR EXISTS (
                            SELECT 1 FROM attachments a
                            WHERE a.dm_message_id = m.id
                              AND a.url IS NOT NULL
                        )
                    )"#,
                );
            }
            SearchHasFilter::Image => {
                qb.push(
                    r#" AND (
                        m.attachment_type LIKE 'image/%'
                        OR m.attachment_url ~* '\.(png|jpe?g|webp|gif)(\?.*)?$'
                        OR EXISTS (
                            SELECT 1 FROM attachments a
                            WHERE a.dm_message_id = m.id
                              AND (
                                  a.content_type LIKE 'image/%'
                                  OR a.url ~* '\.(png|jpe?g|webp|gif)(\?.*)?$'
                                  OR a.filename ~* '\.(png|jpe?g|webp|gif)$'
                              )
                        )
                    )"#,
                );
            }
        }
    }

    if let Some(from) = date_from {
        qb.push(" AND m.created_at >= ").push_bind(from);
    }

    if let Some(to) = date_to {
        qb.push(" AND m.created_at <= ").push_bind(to);
    }
}

pub async fn search_dm_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(dm_channel_id): Path<Uuid>,
    Query(query): Query<DmMessageSearchQuery>,
) -> AppResult<Json<MessageSearchResponse<DmMessageSearchItem>>> {
    let q_text = normalize_search_query(query.q.as_deref());
    let has_filter = parse_has_filter(query.has.as_deref())?;
    let (date_from, date_to) =
        parse_search_date_range(query.date_from.as_deref(), query.date_to.as_deref())?;

    if q_text.is_none()
        && query.author_id.is_none()
        && has_filter.is_none()
        && date_from.is_none()
        && date_to.is_none()
    {
        return Err(AppError::BadRequest(
            "Vui lòng nhập từ khóa hoặc chọn ít nhất một bộ lọc tìm kiếm.".to_string(),
        ));
    }

    let (_channel, _peer_id) =
        load_dm_channel_for_member(&state.pool, dm_channel_id, auth_user.user_id).await?;

    let limit = query.limit.unwrap_or(25).clamp(1, 50);
    let raw_offset = query.offset.unwrap_or(0);
    if !(0..=5000).contains(&raw_offset) {
        return Err(AppError::BadRequest(
            "Tham số phân trang offset không được vượt quá 5000.".to_string(),
        ));
    }
    let offset = raw_offset;
    let q_pattern = q_text.as_deref().map(escape_ilike_pattern);

    let mut count_qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM dm_messages m");
    push_dm_search_where(
        &mut count_qb,
        dm_channel_id,
        q_pattern.as_deref(),
        query.author_id,
        has_filter,
        date_from,
        date_to,
    );

    let total = count_qb
        .build_query_scalar::<i64>()
        .fetch_one(&state.pool)
        .await?;

    if total == 0 {
        return Ok(Json(MessageSearchResponse {
            total: 0,
            items: Vec::new(),
        }));
    }

    let mut items_qb = QueryBuilder::<Postgres>::new(DM_MESSAGE_SELECT_SQL);
    push_dm_search_where(
        &mut items_qb,
        dm_channel_id,
        q_pattern.as_deref(),
        query.author_id,
        has_filter,
        date_from,
        date_to,
    );
    items_qb
        .push(" ORDER BY m.created_at DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);

    let rows = items_qb
        .build_query_as::<DmMessageRow>()
        .fetch_all(&state.pool)
        .await?;

    let mut sender_ids: Vec<Uuid> = Vec::with_capacity(rows.len());
    for row in &rows {
        if !sender_ids.contains(&row.sender_id) {
            sender_ids.push(row.sender_id);
        }
    }

    let (messages, author_rows) = tokio::try_join!(
        hydrate_dm_messages(&state.pool, rows, Some(auth_user.user_id)),
        async {
            sqlx::query_as::<_, DmAuthorRow>(
                r#"
                SELECT id, username, display_name, avatar_url
                FROM users
                WHERE id = ANY($1)
                "#,
            )
            .bind(&sender_ids)
            .fetch_all(&state.pool)
            .await
            .map_err(AppError::from)
        },
    )?;

    let authors_by_id: HashMap<Uuid, SearchAuthorSummary> = author_rows
        .into_iter()
        .map(|u| {
            (
                u.id,
                SearchAuthorSummary {
                    id: u.id,
                    username: u.username,
                    display_name: u.display_name,
                    avatar_url: u.avatar_url,
                },
            )
        })
        .collect();

    let items = messages
        .into_iter()
        .map(|message| {
            let author = authors_by_id.get(&message.sender_id).cloned();
            DmMessageSearchItem { message, author }
        })
        .collect();

    Ok(Json(MessageSearchResponse { total, items }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_validation_allows_at_most_one_cursor() {
        assert!(validate_single_message_cursor(false, false, false).is_ok());
        assert!(validate_single_message_cursor(true, false, false).is_ok());
        assert!(validate_single_message_cursor(false, true, false).is_ok());
        assert!(validate_single_message_cursor(false, false, true).is_ok());

        assert!(matches!(
            validate_single_message_cursor(true, true, false),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            validate_single_message_cursor(true, false, true),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            validate_single_message_cursor(false, true, true),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            validate_single_message_cursor(true, true, true),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn around_limit_splits_evenly_and_always_includes_target() {
        assert_eq!(split_around_limits(50), (25, 25));
        assert_eq!(split_around_limits(100), (25, 25));
        assert_eq!(split_around_limits(1), (1, 0));
        assert_eq!(split_around_limits(5), (3, 2));
    }

    #[test]
    fn dm_call_outcome_matches_status_and_duration_rules() {
        let now = Utc::now();
        let ringing_call = ActiveDmCall {
            call_id: Uuid::new_v4(),
            dm_channel_id: Uuid::new_v4(),
            caller_id: Uuid::new_v4(),
            callee_id: Uuid::new_v4(),
            status: "ringing".to_string(),
            started_at: now - ChronoDuration::seconds(12),
            accepted_at: None,
        };

        assert_eq!(
            compute_dm_call_outcome(&ringing_call, DmCallTerminationKind::EndedOrCancelled, now),
            ("missed", 0)
        );
        assert_eq!(
            compute_dm_call_outcome(&ringing_call, DmCallTerminationKind::RingTimeout, now),
            ("missed", 0)
        );
        assert_eq!(
            compute_dm_call_outcome(&ringing_call, DmCallTerminationKind::Declined, now),
            ("declined", 0)
        );

        let active_call = ActiveDmCall {
            status: "active".to_string(),
            accepted_at: Some(now - ChronoDuration::seconds(42)),
            ..ringing_call
        };
        assert_eq!(
            compute_dm_call_outcome(&active_call, DmCallTerminationKind::EndedOrCancelled, now),
            ("ended", 42)
        );

        let skewed_call = ActiveDmCall {
            accepted_at: Some(now + ChronoDuration::seconds(3)),
            ..active_call
        };
        assert_eq!(
            compute_dm_call_outcome(&skewed_call, DmCallTerminationKind::EndedOrCancelled, now),
            ("ended", 0)
        );
    }

    #[test]
    fn dm_message_pin_update_serializes_snake_case_contract() {
        let dm_channel_id = Uuid::new_v4();
        let message_id = Uuid::new_v4();
        let sender_id = Uuid::new_v4();
        let now = Utc::now();

        let msg = DmMessageResponse {
            id: message_id,
            dm_channel_id,
            sender_id,
            content: "Hello".to_string(),
            attachment_url: None,
            attachment_name: None,
            attachment_type: None,
            edited_at: None,
            created_at: now,
            pinned_at: Some(now),
            pinned_by: Some(sender_id),
            message_type: "default".to_string(),
            call_metadata: None,
            reply_to: None,
            reactions: Vec::new(),
            attachments: Vec::new(),
        };

        let event = ServerWsEvent::DmMessagePinUpdate {
            dm_channel_id,
            message_id,
            is_pinned: true,
            pinned_at: msg.pinned_at,
            pinned_by: msg.pinned_by,
            message: Some(msg),
        };

        let json = serde_json::to_value(&event).expect("serialize ws event");
        assert_eq!(json["type"], "dm_message_pin_update");
        assert_eq!(json["is_pinned"], true);
        assert_eq!(json["message"]["message_type"], "default");
        assert!(json["message"]["call_metadata"].is_null());
    }

    #[test]
    fn dm_call_actor_authorization_blocks_caller_accept_and_decline_while_ringing() {
        let caller_id = Uuid::new_v4();
        let callee_id = Uuid::new_v4();
        let outsider_id = Uuid::new_v4();
        let call = ActiveDmCall {
            call_id: Uuid::new_v4(),
            dm_channel_id: Uuid::new_v4(),
            caller_id,
            callee_id,
            status: "ringing".to_string(),
            started_at: Utc::now(),
            accepted_at: None,
        };

        assert!(matches!(
            validate_dm_call_accept_actor(&call, caller_id),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            validate_dm_call_accept_actor(&call, outsider_id),
            Err(AppError::Forbidden(_))
        ));
        assert!(validate_dm_call_accept_actor(&call, callee_id).is_ok());

        assert!(matches!(
            validate_dm_call_decline_actor(&call, caller_id),
            Err(AppError::Forbidden(_))
        ));
        assert!(validate_dm_call_decline_actor(&call, callee_id).is_ok());

        let active_call = ActiveDmCall {
            status: "active".to_string(),
            accepted_at: Some(Utc::now()),
            ..call
        };
        assert!(validate_dm_call_accept_actor(&active_call, caller_id).is_ok());
    }

    #[test]
    fn dm_search_where_omits_ilike_and_preserves_call_card_exclusion() {
        let now = Utc::now();
        let mut qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM dm_messages m");
        push_dm_search_where(
            &mut qb,
            Uuid::nil(),
            None,
            None,
            None,
            Some(now - ChronoDuration::hours(24)),
            Some(now),
        );
        let sql = qb.sql();

        assert!(!sql.contains("ILIKE"));
        assert!(sql.contains("m.message_type = 'default'"));
        assert!(sql.contains("m.created_at >="));
        assert!(sql.contains("m.created_at <="));
    }
}
