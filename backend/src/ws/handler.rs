use axum::{
    extract::{
        ws::{Message, WebSocket},
        Query, State, WebSocketUpgrade,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::collections::HashSet;
use std::time::Duration;
use uuid::Uuid;

use crate::{
    auth::jwt,
    error::{AppError, AppResult},
    models::{
        message::{MessageResponse, MessageRow},
        notification::NotificationActor,
        sound::ServerSound,
        user::UserActivity,
    },
    permissions::{
        has_permission, highest_role_color, is_exempt_from_slowmode, load_channel_perm_context,
        perm,
    },
    routes::{
        dms::end_dm_calls_for_user,
        permissions::{
            fetch_message_response, fetch_reactions_rows, get_channel_viewer_ids,
            get_viewable_channel_ids_for_user, group_reactions_for_user,
        },
    },
    state::{AppState},
    ws::{
        hub::{WsHub, MAX_WS_CONNECTIONS_PER_USER},
        protocol::{ClientWsEvent, ServerWsEvent, VoiceParticipantState},
    },
};

#[derive(Debug, Deserialize)]
pub struct WsQuery {
    pub token: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct EditMessageLookup {
    channel_id: Uuid,
    author_id: Uuid,
    server_id: Uuid,
    message_type: String,
}

#[derive(Debug, sqlx::FromRow)]
struct DeleteMessageLookup {
    channel_id: Uuid,
    author_id: Uuid,
    server_id: Uuid,
}

#[derive(Debug, sqlx::FromRow)]
struct VoiceUserRow {
    username: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
}

fn contains_word_bounded_mention(content: &str, needle: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(rel_idx) = lower[search_from..].find(needle) {
        let start = search_from + rel_idx;
        let end = start + needle.len();
        let valid_prev = content[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric() && c != '_');
        let valid_next = content[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric() && c != '_' && c != '-');
        if valid_prev && valid_next {
            return true;
        }
        search_from = end;
    }
    false
}

fn contains_everyone_mention(content: &str) -> bool {
    contains_word_bounded_mention(content, "@everyone")
}

fn contains_here_mention(content: &str) -> bool {
    contains_word_bounded_mention(content, "@here")
}

fn contains_mass_mention(content: &str) -> bool {
    contains_everyone_mention(content) || contains_here_mention(content)
}

fn extract_mentioned_usernames(content: &str) -> Vec<String> {
    let mut usernames = Vec::new();
    let mut seen = HashSet::new();
    let chars: Vec<(usize, char)> = content.char_indices().collect();

    let mut i = 0;
    while i < chars.len() {
        if chars[i].1 == '@' {
            let valid_prev = i == 0 || {
                let prev = chars[i - 1].1;
                !prev.is_alphanumeric() && prev != '_'
            };
            if valid_prev {
                let mut j = i + 1;
                let mut raw = String::new();
                while j < chars.len() {
                    let c = chars[j].1;
                    if c.is_alphanumeric() || c == '_' || c == '-' || c == '.' {
                        raw.push(c);
                        j += 1;
                    } else {
                        break;
                    }
                }
                let trimmed = raw.trim_end_matches(['.', '-']).to_ascii_lowercase();
                if !trimmed.is_empty()
                    && trimmed != "everyone"
                    && trimmed != "here"
                    && seen.insert(trimmed.clone())
                {
                    usernames.push(trimmed);
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }

    usernames
}

fn build_content_preview(content: &str, max_chars: usize) -> String {
    let normalized = content.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return "[Tệp đính kèm]".to_string();
    }
    let char_count = normalized.chars().count();
    if char_count <= max_chars {
        normalized
    } else {
        let truncated: String = normalized.chars().take(max_chars.saturating_sub(3)).collect();
        format!("{truncated}...")
    }
}

#[derive(Debug, sqlx::FromRow)]
struct InsertedNotificationRow {
    id: Uuid,
    user_id: Uuid,
    kind: String,
    created_at: chrono::DateTime<chrono::Utc>,
}

struct MessageNotificationContext {
    server_id: Uuid,
    channel_id: Uuid,
    channel_name: String,
    sender_id: Uuid,
    reply_to_id: Option<Uuid>,
    content: String,
    viewer_ids: Vec<Uuid>,
    message: MessageResponse,
}

async fn dispatch_message_notifications(
    state: &AppState,
    ctx: MessageNotificationContext,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO channel_read_states (user_id, channel_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, channel_id)
        DO UPDATE SET last_read_at = NOW()
        "#,
    )
    .bind(ctx.sender_id)
    .bind(ctx.channel_id)
    .execute(&state.pool)
    .await?;

    let viewer_set: HashSet<Uuid> = ctx.viewer_ids.iter().copied().collect();
    let mut seen: HashSet<Uuid> = HashSet::new();
    seen.insert(ctx.sender_id);
    let mut recipients: Vec<(Uuid, &'static str)> = Vec::new();

    let mentioned_usernames = extract_mentioned_usernames(&ctx.content);
    if !mentioned_usernames.is_empty() {
        let mentioned_ids = sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT DISTINCT u.id
            FROM server_members sm
            INNER JOIN users u ON u.id = sm.user_id
            WHERE sm.server_id = $1
              AND u.id <> $2
              AND LOWER(u.username) = ANY($3)
            "#,
        )
        .bind(ctx.server_id)
        .bind(ctx.sender_id)
        .bind(&mentioned_usernames)
        .fetch_all(&state.pool)
        .await?;

        for uid in mentioned_ids {
            if viewer_set.contains(&uid) && seen.insert(uid) {
                recipients.push((uid, "mention"));
            }
        }
    }

    if let Some(target_msg_id) = ctx.reply_to_id {
        let reply_author_id = sqlx::query_scalar::<_, Uuid>(
            "SELECT author_id FROM messages WHERE id = $1 AND channel_id = $2",
        )
        .bind(target_msg_id)
        .bind(ctx.channel_id)
        .fetch_optional(&state.pool)
        .await?;

        if let Some(author_id) = reply_author_id {
            if viewer_set.contains(&author_id) && seen.insert(author_id) {
                recipients.push((author_id, "reply"));
            }
        }
    }

    if contains_everyone_mention(&ctx.content) {
        for &viewer_id in &ctx.viewer_ids {
            if seen.insert(viewer_id) {
                recipients.push((viewer_id, "everyone"));
            }
        }
    } else if contains_here_mention(&ctx.content) {
        for &viewer_id in &ctx.viewer_ids {
            if state.ws_hub.is_user_online(viewer_id) && seen.insert(viewer_id) {
                recipients.push((viewer_id, "everyone"));
            }
        }
    }

    if recipients.is_empty() {
        return Ok(());
    }

    let server_name = sqlx::query_scalar::<_, String>("SELECT name FROM servers WHERE id = $1")
        .bind(ctx.server_id)
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or_default();

    let content_preview = build_content_preview(&ctx.content, 140);
    let recipient_ids: Vec<Uuid> = recipients.iter().map(|(uid, _)| *uid).collect();
    let recipient_kinds: Vec<String> = recipients.iter().map(|(_, k)| (*k).to_string()).collect();

    let inserted = sqlx::query_as::<_, InsertedNotificationRow>(
        r#"
        INSERT INTO notifications (user_id, server_id, channel_id, message_id, actor_id, kind, content_preview)
        SELECT u_id, $3, $4, $5, $6, k, $7
        FROM UNNEST($1::uuid[], $2::text[]) AS t(u_id, k)
        RETURNING id, user_id, kind, created_at
        "#,
    )
    .bind(&recipient_ids)
    .bind(&recipient_kinds)
    .bind(ctx.server_id)
    .bind(ctx.channel_id)
    .bind(ctx.message.id)
    .bind(ctx.sender_id)
    .bind(&content_preview)
    .fetch_all(&state.pool)
    .await?;

    let actor = NotificationActor {
        id: ctx.message.author.id,
        username: ctx.message.author.username.clone(),
        display_name: ctx.message.author.display_name.clone(),
        avatar_url: ctx.message.author.avatar_url.clone(),
    };

    for row in inserted {
        state.ws_hub.send_to_user(
            row.user_id,
            &ServerWsEvent::NotificationCreated {
                id: row.id,
                server_id: ctx.server_id,
                server_name: server_name.clone(),
                channel_id: ctx.channel_id,
                channel_name: ctx.channel_name.clone(),
                message_id: ctx.message.id,
                kind: row.kind,
                content_preview: content_preview.clone(),
                created_at: row.created_at,
                actor: actor.clone(),
            },
        );
    }

    Ok(())
}

fn extract_client_temp_id(event: &ClientWsEvent) -> Option<String> {
    match event {
        ClientWsEvent::SendMessage { client_temp_id, .. }
        | ClientWsEvent::EditMessage { client_temp_id, .. }
        | ClientWsEvent::DeleteMessage { client_temp_id, .. }
        | ClientWsEvent::ToggleReaction { client_temp_id, .. } => client_temp_id.clone(),
        _ => None,
    }
}

pub async fn ws_handler(
    Query(query): Query<WsQuery>,
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> AppResult<Response> {
    let token = query
        .token
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Thiếu thông tin xác thực WebSocket.".to_string()))?;

    let claims = jwt::verify_token(token, &state.config.jwt_secret)?;
    state.ensure_token_not_revoked(claims.sub, claims.iat)?;

    if state.ws_hub.connection_count(claims.sub) >= MAX_WS_CONNECTIONS_PER_USER {
        return Err(AppError::TooManyRequests(
            "Bạn chỉ được phép mở tối đa 5 kết nối WebSocket đồng thời.".to_string(),
        ));
    }

    Ok(ws
        .max_message_size(64 * 1024)
        .max_frame_size(64 * 1024)
        .on_upgrade(move |socket| handle_socket(socket, state, claims.sub, claims.username)))
}

async fn broadcast_presence_update(state: &AppState, user_id: Uuid, online: bool) {
    let status = if online {
        match sqlx::query_scalar::<_, String>("SELECT status FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await
        {
            Ok(Some(st)) => st,
            Ok(None) => return,
            Err(err) => {
                tracing::warn!(user_id = %user_id, error = %err, "Failed to query user status for WS presence");
                return;
            }
        }
    } else {
        "offline".to_string()
    };

    let recipient_ids = match sqlx::query_scalar::<_, Uuid>(
        r#"
        SELECT DISTINCT sm2.user_id
        FROM server_members sm1
        INNER JOIN server_members sm2 ON sm2.server_id = sm1.server_id
        WHERE sm1.user_id = $1 AND sm2.user_id <> $1
        UNION
        SELECT CASE
            WHEN user_low_id = $1 THEN user_high_id
            ELSE user_low_id
        END AS peer_id
        FROM friendships
        WHERE status = 'accepted'
          AND (user_low_id = $1 OR user_high_id = $1)
        UNION
        SELECT DISTINCT dcm2.user_id
        FROM dm_channel_members dcm1
        INNER JOIN dm_channel_members dcm2 ON dcm2.dm_channel_id = dcm1.dm_channel_id
        WHERE dcm1.user_id = $1 AND dcm2.user_id <> $1
        "#,
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    {
        Ok(ids) => ids,
        Err(err) => {
            tracing::warn!(user_id = %user_id, error = %err, "Failed to query presence recipients");
            return;
        }
    };

    if !recipient_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &recipient_ids,
            &ServerWsEvent::UserPresenceUpdated { user_id, status },
        );
    }
}

fn sanitize_activity_name(raw: Option<String>) -> AppResult<Option<String>> {
    let Some(text) = raw else {
        return Ok(None);
    };
    let cleaned: String = text
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() {
        return Ok(None);
    }
    if cleaned.chars().count() > 64 {
        return Err(AppError::BadRequest(
            "Tên trò chơi không được vượt quá 64 ký tự.".to_string(),
        ));
    }
    Ok(Some(cleaned))
}

pub async fn broadcast_activity_to_peers(
    pool: &sqlx::PgPool,
    ws_hub: &WsHub,
    user_id: Uuid,
    activity: Option<UserActivity>,
) {
    let recipient_ids = match sqlx::query_scalar::<_, Uuid>(
        r#"
        SELECT peer_id
        FROM (
            SELECT DISTINCT sm2.user_id AS peer_id
            FROM server_members sm1
            INNER JOIN server_members sm2 ON sm2.server_id = sm1.server_id
            WHERE sm1.user_id = $1 AND sm2.user_id <> $1
            UNION
            SELECT CASE
                WHEN user_low_id = $1 THEN user_high_id
                ELSE user_low_id
            END AS peer_id
            FROM friendships
            WHERE status = 'accepted'
              AND (user_low_id = $1 OR user_high_id = $1)
            UNION
            SELECT DISTINCT dcm2.user_id AS peer_id
            FROM dm_channel_members dcm1
            INNER JOIN dm_channel_members dcm2 ON dcm2.dm_channel_id = dcm1.dm_channel_id
            WHERE dcm1.user_id = $1 AND dcm2.user_id <> $1
        ) peers
        WHERE NOT EXISTS (
            SELECT 1
            FROM user_blocks ub
            WHERE (ub.blocker_id = $1 AND ub.blocked_id = peers.peer_id)
               OR (ub.blocker_id = peers.peer_id AND ub.blocked_id = $1)
        )
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await
    {
        Ok(ids) => ids,
        Err(err) => {
            tracing::warn!(user_id = %user_id, error = %err, "Failed to query activity recipients");
            return;
        }
    };

    if !recipient_ids.is_empty() {
        ws_hub.broadcast_to_users(
            &recipient_ids,
            &ServerWsEvent::UserActivityUpdated { user_id, activity },
        );
    }
}

async fn handle_socket(socket: WebSocket, state: AppState, user_id: Uuid, username: String) {
    let was_online = state.ws_hub.is_user_online(user_id);
    let (mut sender, mut receiver) = socket.split();
    let Some((conn_id, mut rx)) = state
        .ws_hub
        .try_register(user_id, MAX_WS_CONNECTIONS_PER_USER)
    else {
        let _ = sender
            .send(Message::Close(None))
            .await;
        return;
    };

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sender.send(msg).await.is_err() {
                break;
            }
        }
    });

    state.ws_hub.send_to_connection(
        user_id,
        conn_id,
        &ServerWsEvent::Ready {
            user_id,
            username: username.clone(),
        },
    );

    match get_viewable_channel_ids_for_user(&state.pool, user_id, None).await {
        Ok(viewable_channels) => {
            let states = state
                .ws_hub
                .get_voice_states_for_channels(&viewable_channels);
            state.ws_hub.send_to_connection(
                user_id,
                conn_id,
                &ServerWsEvent::VoiceStatesSync { states },
            );
        }
        Err(err) => {
            tracing::error!(user_id = %user_id, error = ?err, "Failed to sync voice states on WS connect");
        }
    }

    if !was_online {
        let state_clone = state.clone();
        tokio::spawn(async move {
            broadcast_presence_update(&state_clone, user_id, true).await;
        });
    }

    while let Some(msg_result) = receiver.next().await {
        match msg_result {
            Ok(Message::Text(text)) => match serde_json::from_str::<ClientWsEvent>(&text) {
                Ok(event) => {
                    let temp_id = extract_client_temp_id(&event);
                    if let Err(err) =
                        handle_client_event(&state, user_id, conn_id, &username, event).await
                    {
                        let client_msg = match &err {
                            AppError::Database(db_err) => {
                                tracing::error!(error = %db_err, "WebSocket database error");
                                "Máy chủ đang gặp sự cố, vui lòng thử lại sau.".to_string()
                            }
                            AppError::Internal(internal_err) => {
                                tracing::error!(error = ?internal_err, "WebSocket internal error");
                                "Máy chủ đang gặp sự cố, vui lòng thử lại sau.".to_string()
                            }
                            _ => err.to_string(),
                        };

                        state.ws_hub.send_to_connection(
                            user_id,
                            conn_id,
                            &ServerWsEvent::Error {
                                message: client_msg,
                                client_temp_id: temp_id,
                            },
                        );
                    }
                }
                Err(err) => {
                    state.ws_hub.send_to_connection(
                        user_id,
                        conn_id,
                        &ServerWsEvent::Error {
                            message: format!("Dữ liệu WebSocket không hợp lệ: {err}"),
                            client_temp_id: None,
                        },
                    );
                }
            },
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(err) => {
                tracing::debug!(user_id = %user_id, error = %err, "WebSocket receive error");
                break;
            }
        }
    }

    state.ws_hub.unregister(user_id, conn_id);
    writer_task.abort();

    if !state.ws_hub.is_user_online(user_id) {
        let had_activity = state.ws_hub.clear_activity(user_id);
        end_dm_calls_for_user(&state, user_id).await;
        broadcast_presence_update(&state, user_id, false).await;
        if had_activity {
            let was_visible =
                sqlx::query_scalar::<_, String>("SELECT status FROM users WHERE id = $1")
                    .bind(user_id)
                    .fetch_optional(&state.pool)
                    .await
                    .ok()
                    .flatten()
                    .is_some_and(|st| st != "offline");
            if was_visible {
                broadcast_activity_to_peers(&state.pool, &state.ws_hub, user_id, None).await;
            }
        }
    }

    if let Some(prev_voice) = state
        .ws_hub
        .remove_voice_state_on_disconnect(user_id, conn_id)
    {
        match get_channel_viewer_ids(&state.pool, prev_voice.server_id, prev_voice.channel_id).await
        {
            Ok(viewer_ids) => {
                state.ws_hub.broadcast_to_users(
                    &viewer_ids,
                    &ServerWsEvent::VoiceStateUpdate {
                        server_id: prev_voice.server_id,
                        channel_id: None,
                        user_id,
                        state: None,
                    },
                );
            }
            Err(err) => {
                tracing::error!(
                    user_id = %user_id,
                    server_id = %prev_voice.server_id,
                    error = %err,
                    "Failed to broadcast voice disconnect cleanup"
                );
            }
        }
    }
}

async fn handle_client_event(
    state: &AppState,
    user_id: Uuid,
    conn_id: Uuid,
    username: &str,
    event: ClientWsEvent,
) -> AppResult<()> {
    match event {
        ClientWsEvent::SendMessage {
            channel_id,
            content,
            reply_to_id,
            attachment_ids,
            client_temp_id,
        } => {
            let content = content.trim().to_string();

            let mut unique_attachment_ids: Vec<Uuid> = Vec::new();
            if let Some(ids) = attachment_ids {
                for id in ids {
                    if !unique_attachment_ids.contains(&id) {
                        unique_attachment_ids.push(id);
                    }
                }
            }

            if unique_attachment_ids.len() > 10 {
                return Err(AppError::BadRequest(
                    "Một tin nhắn chỉ được đính kèm tối đa 10 tệp.".to_string(),
                ));
            }

            if content.is_empty() && unique_attachment_ids.is_empty() {
                return Err(AppError::BadRequest(
                    "Vui lòng nhập nội dung tin nhắn hoặc đính kèm tệp.".to_string(),
                ));
            }

            if content.chars().count() > 4000 {
                return Err(AppError::BadRequest(
                    "Nội dung tin nhắn tối đa 4000 ký tự.".to_string(),
                ));
            }

            let ((channel, ctx, ch_perms), reply_valid) = if let Some(target_id) = reply_to_id {
                tokio::try_join!(
                    load_channel_perm_context(&state.pool, channel_id, user_id),
                    async {
                        sqlx::query_scalar::<_, bool>(
                            "SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2)",
                        )
                        .bind(target_id)
                        .bind(channel_id)
                        .fetch_one(&state.pool)
                        .await
                        .map_err(AppError::from)
                    }
                )?
            } else {
                (
                    load_channel_perm_context(&state.pool, channel_id, user_id).await?,
                    true,
                )
            };

            if !has_permission(ch_perms, perm::VIEW_CHANNEL)
                || !has_permission(ch_perms, perm::SEND_MESSAGES)
            {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền gửi tin nhắn trong kênh này.".to_string(),
                ));
            }

            if !unique_attachment_ids.is_empty() && !has_permission(ch_perms, perm::ATTACH_FILES) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền đính kèm tệp trong kênh này.".to_string(),
                ));
            }

            if contains_mass_mention(&content) && !has_permission(ch_perms, perm::MENTION_EVERYONE)
            {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền nhắc đến @everyone trong kênh này.".to_string(),
                ));
            }

            ctx.ensure_not_timed_out()?;

            if !reply_valid {
                return Err(AppError::BadRequest(
                    "Không tìm thấy tin nhắn gốc để trả lời.".to_string(),
                ));
            }

            if channel.slowmode_seconds > 0 && !is_exempt_from_slowmode(&ctx, ch_perms) {
                state.check_and_record_slowmode(channel.id, user_id, channel.slowmode_seconds)?;
            }

            let (message, member_ids) = if unique_attachment_ids.is_empty() {
                let insert_fut = sqlx::query_as::<_, MessageRow>(
                    r#"
                    WITH inserted AS (
                        INSERT INTO messages (channel_id, author_id, content, reply_to_id)
                        VALUES ($1, $2, $3, $4)
                        RETURNING id, channel_id, author_id, content, edited_at, created_at, reply_to_id, is_pinned, pinned_at, pinned_by, message_type
                    )
                    SELECT
                        m.id,
                        m.channel_id,
                        m.author_id,
                        m.content,
                        m.edited_at,
                        m.created_at,
                        m.reply_to_id,
                        m.is_pinned,
                        m.pinned_at,
                        m.pinned_by,
                        m.message_type,
                        u.username AS author_username,
                        u.display_name AS author_display_name,
                        u.avatar_url AS author_avatar_url,
                        COALESCE(NULLIF(TRIM(ru.display_name), ''), ru.username) AS reply_to_author_display_name,
                        rm.content AS reply_to_content,
                        rm.message_type AS reply_to_message_type
                    FROM inserted m
                    INNER JOIN users u ON u.id = m.author_id
                    LEFT JOIN messages rm ON rm.id = m.reply_to_id
                    LEFT JOIN users ru ON ru.id = rm.author_id
                    "#,
                )
                .bind(channel.id)
                .bind(user_id)
                .bind(&content)
                .bind(reply_to_id)
                .fetch_one(&state.pool);

                let (row, viewer_ids) = tokio::try_join!(
                    async { insert_fut.await.map_err(AppError::from) },
                    get_channel_viewer_ids(&state.pool, channel.server_id, channel.id),
                )?;

                let role_color = highest_role_color(&ctx.server_roles, &ctx.member_role_ids);
                (
                    row.into_response(Vec::new(), Vec::new(), role_color, None),
                    viewer_ids,
                )
            } else {
                let mut tx = state.pool.begin().await?;

                let inserted_id = sqlx::query_scalar::<_, Uuid>(
                    r#"
                    INSERT INTO messages (channel_id, author_id, content, reply_to_id)
                    VALUES ($1, $2, $3, $4)
                    RETURNING id
                    "#,
                )
                .bind(channel.id)
                .bind(user_id)
                .bind(&content)
                .bind(reply_to_id)
                .fetch_one(&mut *tx)
                .await?;

                let result = sqlx::query(
                    r#"
                    UPDATE attachments
                    SET message_id = $1
                    WHERE id = ANY($2)
                      AND uploader_id = $3
                      AND message_id IS NULL
                      AND dm_message_id IS NULL
                    "#,
                )
                .bind(inserted_id)
                .bind(&unique_attachment_ids)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;

                if result.rows_affected() != unique_attachment_ids.len() as u64 {
                    return Err(AppError::BadRequest(
                        "Tệp đính kèm không hợp lệ hoặc đã được sử dụng.".to_string(),
                    ));
                }

                tx.commit().await?;

                tokio::try_join!(
                    fetch_message_response(&state.pool, channel.server_id, inserted_id, None),
                    get_channel_viewer_ids(&state.pool, channel.server_id, channel.id),
                )?
            };

            let broadcast_message = message.clone();
            state.ws_hub.broadcast_to_users(
                &member_ids,
                &ServerWsEvent::MessageCreated {
                    server_id: channel.server_id,
                    message: broadcast_message,
                    client_temp_id,
                },
            );

            let notif_state = state.clone();
            let notif_ctx = MessageNotificationContext {
                server_id: channel.server_id,
                channel_id: channel.id,
                channel_name: channel.name.clone(),
                sender_id: user_id,
                reply_to_id,
                content,
                viewer_ids: member_ids,
                message,
            };
            tokio::spawn(async move {
                if let Err(err) = dispatch_message_notifications(&notif_state, notif_ctx).await {
                    tracing::error!(error = ?err, "Không thể tạo thông báo tin nhắn mới");
                }
            });
        }
        ClientWsEvent::EditMessage {
            message_id,
            content,
            client_temp_id: _,
        } => {
            let content = content.trim().to_string();
            if content.is_empty() || content.chars().count() > 4000 {
                return Err(AppError::BadRequest(
                    "Nội dung tin nhắn phải từ 1 đến 4000 ký tự.".to_string(),
                ));
            }

            let lookup = sqlx::query_as::<_, EditMessageLookup>(
                r#"
                SELECT m.channel_id, m.author_id, c.server_id, m.message_type
                FROM messages m
                INNER JOIN channels c ON c.id = m.channel_id
                WHERE m.id = $1
                "#,
            )
            .bind(message_id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

            let (_channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, lookup.channel_id, user_id).await?;
            if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền truy cập kênh này.".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            if lookup.author_id != user_id {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền thực hiện thao tác này.".to_string(),
                ));
            }

            if lookup.message_type == "poll" {
                return Err(AppError::BadRequest(
                    "Không thể chỉnh sửa nội dung tin nhắn bình chọn.".to_string(),
                ));
            }

            sqlx::query(
                r#"
                UPDATE messages
                SET content = $1, edited_at = NOW()
                WHERE id = $2
                "#,
            )
            .bind(&content)
            .bind(message_id)
            .execute(&state.pool)
            .await?;

            let (message, viewer_ids) = tokio::try_join!(
                fetch_message_response(&state.pool, lookup.server_id, message_id, None),
                get_channel_viewer_ids(&state.pool, lookup.server_id, lookup.channel_id),
            )?;

            state.ws_hub.broadcast_to_users(
                &viewer_ids,
                &ServerWsEvent::MessageUpdated {
                    server_id: lookup.server_id,
                    message,
                },
            );
        }
        ClientWsEvent::DeleteMessage {
            message_id,
            client_temp_id: _,
        } => {
            let lookup = sqlx::query_as::<_, DeleteMessageLookup>(
                r#"
                SELECT m.channel_id, m.author_id, c.server_id
                FROM messages m
                INNER JOIN channels c ON c.id = m.channel_id
                WHERE m.id = $1
                "#,
            )
            .bind(message_id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

            let (_channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, lookup.channel_id, user_id).await?;
            if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền truy cập kênh này.".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            if lookup.author_id != user_id && !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền thực hiện thao tác này.".to_string(),
                ));
            }

            sqlx::query("DELETE FROM messages WHERE id = $1")
                .bind(message_id)
                .execute(&state.pool)
                .await?;

            let viewer_ids =
                get_channel_viewer_ids(&state.pool, lookup.server_id, lookup.channel_id).await?;

            state.ws_hub.broadcast_to_users(
                &viewer_ids,
                &ServerWsEvent::MessageDeleted {
                    server_id: lookup.server_id,
                    channel_id: lookup.channel_id,
                    message_id,
                },
            );
        }
        ClientWsEvent::Typing { channel_id } => {
            let (channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, channel_id, user_id).await?;
            if !has_permission(ch_perms, perm::VIEW_CHANNEL)
                || !has_permission(ch_perms, perm::SEND_MESSAGES)
            {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền thực hiện thao tác này.".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            let viewer_ids: Vec<Uuid> =
                get_channel_viewer_ids(&state.pool, channel.server_id, channel.id)
                    .await?
                    .into_iter()
                    .filter(|id| *id != user_id)
                    .collect();

            state.ws_hub.broadcast_to_users(
                &viewer_ids,
                &ServerWsEvent::Typing {
                    server_id: channel.server_id,
                    channel_id: channel.id,
                    user_id,
                    username: username.to_string(),
                },
            );
        }
        ClientWsEvent::ToggleReaction {
            channel_id,
            message_id,
            emoji,
            client_temp_id: _,
        } => {
            let emoji = emoji.trim().to_string();
            if emoji.is_empty() || emoji.chars().count() > 128 {
                return Err(AppError::BadRequest(
                    "Emoji không hợp lệ.".to_string(),
                ));
            }

            let ((channel, ctx, ch_perms), message_exists) = tokio::try_join!(
                load_channel_perm_context(&state.pool, channel_id, user_id),
                async {
                    sqlx::query_scalar::<_, bool>(
                        "SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2)",
                    )
                    .bind(message_id)
                    .bind(channel_id)
                    .fetch_one(&state.pool)
                    .await
                    .map_err(AppError::from)
                }
            )?;
            if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền thực hiện thao tác này.".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            if !message_exists {
                return Err(AppError::NotFound(
                    "Không tìm thấy dữ liệu yêu cầu.".to_string(),
                ));
            }

            if has_permission(ch_perms, perm::ADD_REACTIONS) {
                sqlx::query(
                    r#"
                    WITH deleted AS (
                        DELETE FROM message_reactions
                        WHERE message_id = $1 AND user_id = $2 AND emoji = $3
                        RETURNING message_id
                    )
                    INSERT INTO message_reactions (message_id, user_id, emoji)
                    SELECT $1, $2, $3
                    WHERE NOT EXISTS (SELECT 1 FROM deleted)
                    ON CONFLICT (message_id, user_id, emoji) DO NOTHING
                    "#,
                )
                .bind(message_id)
                .bind(user_id)
                .bind(&emoji)
                .execute(&state.pool)
                .await?;
            } else {
                let deleted = sqlx::query(
                    "DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3",
                )
                .bind(message_id)
                .bind(user_id)
                .bind(&emoji)
                .execute(&state.pool)
                .await?;

                if deleted.rows_affected() == 0 {
                    return Err(AppError::Forbidden(
                        "Bạn không có quyền thả cảm xúc trong kênh này.".to_string(),
                    ));
                }
            }

            let message_ids = [message_id];
            let (reaction_rows, viewer_ids) = tokio::try_join!(
                fetch_reactions_rows(&state.pool, &message_ids),
                get_channel_viewer_ids(&state.pool, channel.server_id, channel.id),
            )?;

            for member_id in viewer_ids {
                if !state.ws_hub.is_user_online(member_id) {
                    continue;
                }
                let mut grouped = group_reactions_for_user(&reaction_rows, Some(member_id));
                let reactions = grouped.remove(&message_id).unwrap_or_default();
                state.ws_hub.send_to_user(
                    member_id,
                    &ServerWsEvent::ReactionUpdate {
                        server_id: channel.server_id,
                        channel_id: channel.id,
                        message_id,
                        reactions,
                    },
                );
            }
        }
        ClientWsEvent::VoiceJoin {
            channel_id,
            muted,
            deafened,
        } => {
            let (channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, channel_id, user_id).await?;
            if channel.kind != "voice" {
                return Err(AppError::BadRequest(
                    "Kênh này không phải là kênh thoại.".to_string(),
                ));
            }
            if !has_permission(ch_perms, perm::VIEW_CHANNEL)
                || !has_permission(ch_perms, perm::CONNECT_VOICE)
            {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền kết nối vào phòng thoại này.".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            let user = sqlx::query_as::<_, VoiceUserRow>(
                "SELECT username, display_name, avatar_url FROM users WHERE id = $1",
            )
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

            let can_speak = has_permission(ch_perms, perm::SPEAK_VOICE);
            let server_muted = ctx.server_muted || ctx.server_deafened;
            let effective_deafened = deafened || ctx.server_deafened;
            let effective_muted = muted
                || server_muted
                || effective_deafened
                || !can_speak;

            let voice_state = VoiceParticipantState {
                server_id: channel.server_id,
                channel_id: channel.id,
                user_id,
                username: user.username,
                display_name: user.display_name,
                avatar_url: user.avatar_url,
                muted: effective_muted,
                deafened: effective_deafened,
                conn_id,
                can_speak,
                server_muted,
            };

            let prev_state = state.ws_hub.set_voice_state(voice_state.clone());
            let viewer_ids =
                get_channel_viewer_ids(&state.pool, channel.server_id, channel.id).await?;

            if let Some(prev) = prev_state {
                if prev.channel_id != channel.id {
                    let prev_viewers =
                        get_channel_viewer_ids(&state.pool, prev.server_id, prev.channel_id)
                            .await?;
                    let recipients: Vec<Uuid> = if prev.server_id != channel.server_id {
                        prev_viewers
                    } else {
                        let new_set: HashSet<Uuid> = viewer_ids.iter().copied().collect();
                        prev_viewers
                            .into_iter()
                            .filter(|uid| !new_set.contains(uid))
                            .collect()
                    };
                    if !recipients.is_empty() {
                        state.ws_hub.broadcast_to_users(
                            &recipients,
                            &ServerWsEvent::VoiceStateUpdate {
                                server_id: prev.server_id,
                                channel_id: None,
                                user_id,
                                state: None,
                            },
                        );
                    }
                }
            }

            state.ws_hub.broadcast_to_users(
                &viewer_ids,
                &ServerWsEvent::VoiceStateUpdate {
                    server_id: channel.server_id,
                    channel_id: Some(channel.id),
                    user_id,
                    state: Some(voice_state),
                },
            );
        }
        ClientWsEvent::VoiceLeave => {
            if let Some(prev) = state.ws_hub.remove_voice_state(user_id) {
                let mut viewer_ids =
                    get_channel_viewer_ids(&state.pool, prev.server_id, prev.channel_id).await?;
                if !viewer_ids.contains(&user_id) {
                    viewer_ids.push(user_id);
                }
                state.ws_hub.broadcast_to_users(
                    &viewer_ids,
                    &ServerWsEvent::VoiceStateUpdate {
                        server_id: prev.server_id,
                        channel_id: None,
                        user_id,
                        state: None,
                    },
                );
            }
        }
        ClientWsEvent::VoiceStateChange { muted, deafened } => {
            let channel_id_opt = state
                .ws_hub
                .get_user_voice_state(user_id)
                .map(|s| s.channel_id);
            if let Some(channel_id) = channel_id_opt {
                if let Ok((_channel, ctx, ch_perms)) =
                    load_channel_perm_context(&state.pool, channel_id, user_id).await
                {
                    let can_speak = has_permission(ch_perms, perm::SPEAK_VOICE);
                    let server_muted = ctx.server_muted || ctx.server_deafened;
                    let effective_deafened = deafened || ctx.server_deafened;
                    let effective_muted = muted
                        || server_muted
                        || effective_deafened
                        || !can_speak;
                    if let Some(updated) = state.ws_hub.update_voice_speaker_flags(
                        user_id,
                        effective_muted,
                        effective_deafened,
                        can_speak,
                        server_muted,
                    ) {
                        let viewer_ids = get_channel_viewer_ids(
                            &state.pool,
                            updated.server_id,
                            updated.channel_id,
                        )
                        .await?;
                        state.ws_hub.broadcast_to_users(
                            &viewer_ids,
                            &ServerWsEvent::VoiceStateUpdate {
                                server_id: updated.server_id,
                                channel_id: Some(updated.channel_id),
                                user_id,
                                state: Some(updated),
                            },
                        );
                    }
                }
            }
        }
        ClientWsEvent::PlaySound {
            server_id,
            channel_id,
            sound_id,
        } => {
            let voice_state = state
                .ws_hub
                .get_user_voice_state(user_id)
                .ok_or_else(|| {
                    AppError::Forbidden(
                        "Bạn phải ở trong phòng thoại để phát Soundboard.".to_string(),
                    )
                })?;

            if voice_state.server_id != server_id || voice_state.channel_id != channel_id {
                return Err(AppError::Forbidden(
                    "Bạn chỉ có thể phát Soundboard trong phòng thoại đang tham gia.".to_string(),
                ));
            }

            let (_channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, channel_id, user_id).await?;
            ctx.ensure_not_timed_out()?;

            if ctx.server_muted || ctx.server_deafened {
                return Err(AppError::Forbidden(
                    "Bạn đang bị tắt mic hoặc loa bởi quản trị viên.".to_string(),
                ));
            }

            if !has_permission(ch_perms, perm::USE_SOUNDBOARD) {
                return Err(AppError::Forbidden(
                    "Bạn không có quyền sử dụng Soundboard trong kênh thoại này.".to_string(),
                ));
            }

            if !state
                .ws_hub
                .check_and_record_sound_cooldown(user_id, Duration::from_millis(1500))
            {
                return Err(AppError::BadRequest(
                    "Bạn thao tác quá nhanh, vui lòng đợi một lát.".to_string(),
                ));
            }

            let sound = if let Some(cached) = state.ws_hub.get_cached_sound(sound_id, server_id) {
                cached
            } else {
                let loaded = sqlx::query_as::<_, ServerSound>(
                    r#"
                    SELECT id, server_id, name, emoji, audio_url, uploaded_by, created_at
                    FROM server_sounds
                    WHERE id = $1 AND server_id = $2
                    "#,
                )
                .bind(sound_id)
                .bind(server_id)
                .fetch_optional(&state.pool)
                .await?
                .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;
                state.ws_hub.cache_sound(&loaded);
                loaded
            };

            let triggered_by_name = voice_state
                .display_name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(voice_state.username);

            let recipients = state.ws_hub.get_voice_channel_members(server_id, channel_id);
            state.ws_hub.broadcast_to_users(
                &recipients,
                &ServerWsEvent::SoundPlayed {
                    server_id,
                    channel_id,
                    sound_id: sound.id,
                    name: sound.name,
                    emoji: sound.emoji,
                    audio_url: sound.audio_url,
                    triggered_by_user_id: user_id,
                    triggered_by_name,
                },
            );
        }
        ClientWsEvent::UpdateActivity { name } => {
            let cleaned = sanitize_activity_name(name)?;

            let is_noop = match (&cleaned, state.ws_hub.get_activity(user_id)) {
                (None, None) => true,
                (Some(next_name), Some(cur)) => &cur.name == next_name,
                _ => false,
            };
            if is_noop {
                return Ok(());
            }

            let is_clear = cleaned.is_none();
            if !state
                .ws_hub
                .check_and_record_activity_cooldown(user_id, is_clear)
            {
                return Err(AppError::BadRequest(
                    "Bạn cập nhật hoạt động quá nhanh, vui lòng đợi một lát.".to_string(),
                ));
            }

            let (next_activity, changed) = match cleaned {
                Some(game_name) => {
                    let (act, chg) = state.ws_hub.set_activity(user_id, game_name);
                    (Some(act), chg)
                }
                None => (None, state.ws_hub.clear_activity(user_id)),
            };
            if !changed {
                return Ok(());
            }

            let status =
                sqlx::query_scalar::<_, String>("SELECT status FROM users WHERE id = $1")
                    .bind(user_id)
                    .fetch_optional(&state.pool)
                    .await?
                    .unwrap_or_else(|| "offline".to_string());

            state.ws_hub.send_to_user(
                user_id,
                &ServerWsEvent::UserActivityUpdated {
                    user_id,
                    activity: next_activity.clone(),
                },
            );

            if status != "offline" {
                broadcast_activity_to_peers(
                    &state.pool,
                    &state.ws_hub,
                    user_id,
                    next_activity,
                )
                .await;
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn sanitize_activity_name_strips_controls_trims_and_enforces_64_utf8_chars() {
        assert_eq!(sanitize_activity_name(None).unwrap(), None);
        assert_eq!(
            sanitize_activity_name(Some("   \u{0007}\n\t  ".to_string())).unwrap(),
            None
        );
        assert_eq!(
            sanitize_activity_name(Some("  Liên Minh\u{0000} Huyền Thoại\r\n ".to_string()))
                .unwrap(),
            Some("Liên Minh Huyền Thoại".to_string())
        );

        let exact_64 = "Đ".repeat(64);
        assert_eq!(
            sanitize_activity_name(Some(exact_64.clone())).unwrap(),
            Some(exact_64)
        );

        let too_long_65 = "Đ".repeat(65);
        let err = sanitize_activity_name(Some(too_long_65)).unwrap_err();
        assert!(matches!(err, AppError::BadRequest(ref msg) if msg == "Tên trò chơi không được vượt quá 64 ký tự."));
    }

    #[test]
    fn ws_activity_events_serialize_and_deserialize_snake_case() {
        let parsed: ClientWsEvent =
            serde_json::from_str(r#"{"type":"update_activity","name":"Valorant"}"#)
                .expect("parse update_activity with name");
        assert!(matches!(
            parsed,
            ClientWsEvent::UpdateActivity { name: Some(ref n) } if n == "Valorant"
        ));

        let parsed_clear: ClientWsEvent =
            serde_json::from_str(r#"{"type":"update_activity"}"#)
                .expect("parse update_activity without name");
        assert!(matches!(
            parsed_clear,
            ClientWsEvent::UpdateActivity { name: None }
        ));

        let uid = Uuid::new_v4();
        let now = Utc::now();
        let ev = ServerWsEvent::UserActivityUpdated {
            user_id: uid,
            activity: Some(UserActivity {
                name: "Valorant".to_string(),
                started_at: now,
            }),
        };
        let json = serde_json::to_value(&ev).expect("serialize user_activity_updated");
        assert_eq!(json["type"], "user_activity_updated");
        assert_eq!(json["user_id"], uid.to_string());
        assert_eq!(json["activity"]["name"], "Valorant");
    }
}
