use axum::{
    extract::{
        ws::{Message, WebSocket},
        Query, State, WebSocketUpgrade,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::time::Duration;
use uuid::Uuid;

use crate::{
    auth::jwt,
    error::{AppError, AppResult},
    models::sound::ServerSound,
    permissions::{
        has_permission, load_channel_perm_context, load_member_perm_context, perm,
    },
    routes::permissions::{
        fetch_message_response, fetch_reactions_rows, get_server_member_ids,
        group_reactions_for_user,
    },
    state::AppState,
    ws::protocol::{ClientWsEvent, ServerWsEvent, VoiceParticipantState},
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
        .ok_or_else(|| AppError::Unauthorized("Missing WebSocket token".to_string()))?;

    let claims = jwt::verify_token(token, &state.config.jwt_secret)?;

    Ok(ws.on_upgrade(move |socket| handle_socket(socket, state, claims.sub, claims.username)))
}

async fn handle_socket(socket: WebSocket, state: AppState, user_id: Uuid, username: String) {
    let (mut sender, mut receiver) = socket.split();
    let (conn_id, mut rx) = state.ws_hub.register(user_id);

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

    match sqlx::query_scalar::<_, Uuid>(
        "SELECT server_id FROM server_members WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    {
        Ok(server_ids) => {
            let states = state.ws_hub.get_voice_states_for_servers(&server_ids);
            state.ws_hub.send_to_connection(
                user_id,
                conn_id,
                &ServerWsEvent::VoiceStatesSync { states },
            );
        }
        Err(err) => {
            tracing::error!(user_id = %user_id, error = %err, "Failed to sync voice states on WS connect");
        }
    }

    while let Some(msg_result) = receiver.next().await {
        match msg_result {
            Ok(Message::Text(text)) => match serde_json::from_str::<ClientWsEvent>(&text) {
                Ok(event) => {
                    if let Err(err) =
                        handle_client_event(&state, user_id, conn_id, &username, event).await
                    {
                        let client_msg = match &err {
                            AppError::Database(db_err) => {
                                tracing::error!(error = %db_err, "WebSocket database error");
                                "Internal server error".to_string()
                            }
                            AppError::Internal(internal_err) => {
                                tracing::error!(error = ?internal_err, "WebSocket internal error");
                                "Internal server error".to_string()
                            }
                            _ => err.to_string(),
                        };

                        state.ws_hub.send_to_connection(
                            user_id,
                            conn_id,
                            &ServerWsEvent::Error {
                                message: client_msg,
                            },
                        );
                    }
                }
                Err(err) => {
                    state.ws_hub.send_to_connection(
                        user_id,
                        conn_id,
                        &ServerWsEvent::Error {
                            message: format!("Invalid WebSocket payload: {err}"),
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

    if let Some(prev_voice) = state
        .ws_hub
        .remove_voice_state_on_disconnect(user_id, conn_id)
    {
        match get_server_member_ids(&state.pool, prev_voice.server_id).await {
            Ok(member_ids) => {
                state.ws_hub.broadcast_to_users(
                    &member_ids,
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
                    "A message can have at most 10 attachments".to_string(),
                ));
            }

            if content.is_empty() && unique_attachment_ids.is_empty() {
                return Err(AppError::BadRequest(
                    "Message content or at least one attachment is required".to_string(),
                ));
            }

            if content.len() > 4000 {
                return Err(AppError::BadRequest(
                    "Message content must be at most 4000 characters".to_string(),
                ));
            }

            let (channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, channel_id, user_id).await?;

            if !has_permission(ch_perms, perm::VIEW_CHANNEL)
                || !has_permission(ch_perms, perm::SEND_MESSAGES)
            {
                return Err(AppError::Forbidden(
                    "You do not have permission to send messages in this channel".to_string(),
                ));
            }

            if !unique_attachment_ids.is_empty() && !has_permission(ch_perms, perm::ATTACH_FILES) {
                return Err(AppError::Forbidden(
                    "You do not have permission to attach files in this channel".to_string(),
                ));
            }

            ctx.ensure_not_timed_out()?;

            if let Some(target_id) = reply_to_id {
                let target_exists = sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2)",
                )
                .bind(target_id)
                .bind(channel.id)
                .fetch_one(&state.pool)
                .await?;

                if !target_exists {
                    return Err(AppError::BadRequest(
                        "Replied message was not found in this channel".to_string(),
                    ));
                }
            }

            let message_id = if unique_attachment_ids.is_empty() {
                sqlx::query_scalar::<_, Uuid>(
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
                .fetch_one(&state.pool)
                .await?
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
                    "#,
                )
                .bind(inserted_id)
                .bind(&unique_attachment_ids)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;

                if result.rows_affected() != unique_attachment_ids.len() as u64 {
                    return Err(AppError::BadRequest(
                        "One or more attachments are invalid, unauthorized, or already attached"
                            .to_string(),
                    ));
                }

                tx.commit().await?;
                inserted_id
            };

            let (message, member_ids) = tokio::try_join!(
                fetch_message_response(&state.pool, channel.server_id, message_id, None),
                get_server_member_ids(&state.pool, channel.server_id),
            )?;

            state.ws_hub.broadcast_to_users(
                &member_ids,
                &ServerWsEvent::MessageCreated {
                    server_id: channel.server_id,
                    message,
                },
            );
        }
        ClientWsEvent::EditMessage {
            message_id,
            content,
        } => {
            let content = content.trim().to_string();
            if content.is_empty() || content.len() > 4000 {
                return Err(AppError::BadRequest(
                    "Message content must be between 1 and 4000 characters".to_string(),
                ));
            }

            let lookup = sqlx::query_as::<_, EditMessageLookup>(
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
            .ok_or_else(|| AppError::NotFound("Message not found".to_string()))?;

            let ctx = load_member_perm_context(&state.pool, lookup.server_id, user_id).await?;
            ctx.ensure_not_timed_out()?;

            if lookup.author_id != user_id {
                return Err(AppError::Forbidden(
                    "Only the message author can edit this message".to_string(),
                ));
            }

            let _ = lookup.channel_id;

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

            let (message, member_ids) = tokio::try_join!(
                fetch_message_response(&state.pool, lookup.server_id, message_id, None),
                get_server_member_ids(&state.pool, lookup.server_id),
            )?;

            state.ws_hub.broadcast_to_users(
                &member_ids,
                &ServerWsEvent::MessageUpdated {
                    server_id: lookup.server_id,
                    message,
                },
            );
        }
        ClientWsEvent::DeleteMessage { message_id } => {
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
            .ok_or_else(|| AppError::NotFound("Message not found".to_string()))?;

            let (_channel, _ctx, ch_perms) =
                load_channel_perm_context(&state.pool, lookup.channel_id, user_id).await?;

            if lookup.author_id != user_id && !has_permission(ch_perms, perm::MANAGE_MESSAGES) {
                return Err(AppError::Forbidden(
                    "You do not have permission to delete this message".to_string(),
                ));
            }

            sqlx::query("DELETE FROM messages WHERE id = $1")
                .bind(message_id)
                .execute(&state.pool)
                .await?;

            let member_ids = get_server_member_ids(&state.pool, lookup.server_id).await?;

            state.ws_hub.broadcast_to_users(
                &member_ids,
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
                    "You do not have permission to type in this channel".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            let member_ids: Vec<Uuid> = get_server_member_ids(&state.pool, channel.server_id)
                .await?
                .into_iter()
                .filter(|id| *id != user_id)
                .collect();

            state.ws_hub.broadcast_to_users(
                &member_ids,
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
        } => {
            let emoji = emoji.trim().to_string();
            if emoji.is_empty() || emoji.len() > 64 {
                return Err(AppError::BadRequest(
                    "Emoji must be between 1 and 64 bytes".to_string(),
                ));
            }

            let (channel, ctx, ch_perms) =
                load_channel_perm_context(&state.pool, channel_id, user_id).await?;
            if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
                return Err(AppError::Forbidden(
                    "You do not have permission to view this channel".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            let message_exists = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2)",
            )
            .bind(message_id)
            .bind(channel.id)
            .fetch_one(&state.pool)
            .await?;

            if !message_exists {
                return Err(AppError::NotFound(
                    "Message not found in this channel".to_string(),
                ));
            }

            let deleted = sqlx::query(
                "DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3",
            )
            .bind(message_id)
            .bind(user_id)
            .bind(&emoji)
            .execute(&state.pool)
            .await?;

            if deleted.rows_affected() == 0 {
                sqlx::query(
                    r#"
                    INSERT INTO message_reactions (message_id, user_id, emoji)
                    VALUES ($1, $2, $3)
                    ON CONFLICT (message_id, user_id, emoji) DO NOTHING
                    "#,
                )
                .bind(message_id)
                .bind(user_id)
                .bind(&emoji)
                .execute(&state.pool)
                .await?;
            }

            let message_ids = [message_id];
            let (reaction_rows, member_ids) = tokio::try_join!(
                fetch_reactions_rows(&state.pool, &message_ids),
                get_server_member_ids(&state.pool, channel.server_id),
            )?;

            for member_id in member_ids {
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
                    "Channel is not a voice channel".to_string(),
                ));
            }
            if !has_permission(ch_perms, perm::VIEW_CHANNEL)
                || !has_permission(ch_perms, perm::CONNECT_VOICE)
            {
                return Err(AppError::Forbidden(
                    "You do not have permission to join this voice channel".to_string(),
                ));
            }
            ctx.ensure_not_timed_out()?;

            let user = sqlx::query_as::<_, VoiceUserRow>(
                "SELECT username, display_name, avatar_url FROM users WHERE id = $1",
            )
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;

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

            if let Some(prev) = prev_state {
                if prev.server_id != channel.server_id {
                    let prev_members =
                        get_server_member_ids(&state.pool, prev.server_id).await?;
                    state.ws_hub.broadcast_to_users(
                        &prev_members,
                        &ServerWsEvent::VoiceStateUpdate {
                            server_id: prev.server_id,
                            channel_id: None,
                            user_id,
                            state: None,
                        },
                    );
                }
            }

            let member_ids = get_server_member_ids(&state.pool, channel.server_id).await?;
            state.ws_hub.broadcast_to_users(
                &member_ids,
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
                let member_ids = get_server_member_ids(&state.pool, prev.server_id).await?;
                state.ws_hub.broadcast_to_users(
                    &member_ids,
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
                .update_voice_flags(user_id, muted, deafened)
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
                        let member_ids = get_server_member_ids(&state.pool, updated.server_id).await?;
                        state.ws_hub.broadcast_to_users(
                            &member_ids,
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
                        "You must be in the voice channel to play a sound".to_string(),
                    )
                })?;

            if voice_state.server_id != server_id || voice_state.channel_id != channel_id {
                return Err(AppError::Forbidden(
                    "You can only play soundboard clips in your active voice channel".to_string(),
                ));
            }

            if voice_state.server_muted || !voice_state.can_speak {
                return Err(AppError::Forbidden(
                    "You do not have permission to play sounds in this voice channel".to_string(),
                ));
            }

            if !state
                .ws_hub
                .check_and_record_sound_cooldown(user_id, Duration::from_millis(1500))
            {
                return Err(AppError::BadRequest(
                    "Soundboard đang hồi, vui lòng chờ 1.5 giây giữa các lần bấm.".to_string(),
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
                .ok_or_else(|| AppError::NotFound("Sound not found in this server".to_string()))?;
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
    }

    Ok(())
}
