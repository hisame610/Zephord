use sqlx::PgPool;
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{
        attachment::Attachment,
        message::{MessageReactionSummary, MessageResponse, MessageRow},
    },
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

#[derive(Debug, sqlx::FromRow)]
struct MembershipCheckRow {
    server_exists: bool,
    is_member: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ReactionRow {
    pub message_id: Uuid,
    pub user_id: Uuid,
    pub emoji: String,
}

pub const MESSAGE_SELECT_SQL: &str = r#"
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
        u.username AS author_username,
        u.display_name AS author_display_name,
        u.avatar_url AS author_avatar_url,
        COALESCE(NULLIF(TRIM(ru.display_name), ''), ru.username) AS reply_to_author_display_name,
        rm.content AS reply_to_content
    FROM messages m
    INNER JOIN users u ON u.id = m.author_id
    LEFT JOIN messages rm ON rm.id = m.reply_to_id
    LEFT JOIN users ru ON ru.id = rm.author_id
"#;

pub async fn ensure_server_member(
    pool: &PgPool,
    server_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let check = sqlx::query_as::<_, MembershipCheckRow>(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM servers WHERE id = $1) AS server_exists,
            EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2) AS is_member
        "#,
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    if !check.server_exists {
        return Err(AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()));
    }

    if !check.is_member {
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    }

    Ok(())
}

pub async fn get_server_member_ids(pool: &PgPool, server_id: Uuid) -> AppResult<Vec<Uuid>> {
    let user_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT user_id FROM server_members WHERE server_id = $1",
    )
    .bind(server_id)
    .fetch_all(pool)
    .await?;

    Ok(user_ids)
}

pub fn spawn_server_broadcast(
    pool: PgPool,
    ws_hub: Arc<WsHub>,
    server_id: Uuid,
    event: ServerWsEvent,
) {
    tokio::spawn(async move {
        match get_server_member_ids(&pool, server_id).await {
            Ok(member_ids) => ws_hub.broadcast_to_users(&member_ids, &event),
            Err(err) => {
                tracing::warn!(server_id = %server_id, error = %err, "Async WS broadcast member lookup failed");
            }
        }
    });
}

pub async fn fetch_reactions_rows(
    pool: &PgPool,
    message_ids: &[Uuid],
) -> AppResult<Vec<ReactionRow>> {
    if message_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query_as::<_, ReactionRow>(
        r#"
        SELECT message_id, user_id, emoji
        FROM message_reactions
        WHERE message_id = ANY($1)
        ORDER BY created_at ASC
        "#,
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

pub fn group_reactions_for_user(
    rows: &[ReactionRow],
    current_user_id: Option<Uuid>,
) -> HashMap<Uuid, Vec<MessageReactionSummary>> {
    let mut grouped: HashMap<Uuid, Vec<(String, Vec<Uuid>)>> = HashMap::new();

    for row in rows {
        let entries = grouped.entry(row.message_id).or_default();
        if let Some((_, users)) = entries.iter_mut().find(|(emoji, _)| emoji == &row.emoji) {
            users.push(row.user_id);
        } else {
            entries.push((row.emoji.clone(), vec![row.user_id]));
        }
    }

    grouped
        .into_iter()
        .map(|(message_id, entries)| {
            let summaries = entries
                .into_iter()
                .map(|(emoji, user_ids)| {
                    let count = user_ids.len() as i64;
                    let me_reacted =
                        current_user_id.is_some_and(|uid| user_ids.contains(&uid));
                    MessageReactionSummary {
                        emoji,
                        count,
                        me_reacted,
                        user_ids,
                    }
                })
                .collect();
            (message_id, summaries)
        })
        .collect()
}

pub async fn fetch_attachments_map(
    pool: &PgPool,
    message_ids: &[Uuid],
) -> AppResult<HashMap<Uuid, Vec<Attachment>>> {
    if message_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let attachments = sqlx::query_as::<_, Attachment>(
        r#"
        SELECT id, message_id, uploader_id, filename, content_type, size_bytes, url, created_at
        FROM attachments
        WHERE message_id = ANY($1)
        ORDER BY created_at ASC
        "#,
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    let mut map: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for att in attachments {
        if let Some(msg_id) = att.message_id {
            map.entry(msg_id).or_default().push(att);
        }
    }

    Ok(map)
}

pub async fn hydrate_messages(
    pool: &PgPool,
    server_id: Uuid,
    rows: Vec<MessageRow>,
    current_user_id: Option<Uuid>,
) -> AppResult<Vec<MessageResponse>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let message_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let mut author_ids: Vec<Uuid> = Vec::with_capacity(rows.len());
    for row in &rows {
        if !author_ids.contains(&row.author_id) {
            author_ids.push(row.author_id);
        }
    }

    let (reaction_rows, mut attachments_map, role_colors) = tokio::try_join!(
        fetch_reactions_rows(pool, &message_ids),
        fetch_attachments_map(pool, &message_ids),
        crate::permissions::fetch_member_role_colors(pool, server_id, &author_ids),
    )?;
    let mut reactions_map = group_reactions_for_user(&reaction_rows, current_user_id);

    Ok(rows
        .into_iter()
        .map(|row| {
            let reactions = reactions_map.remove(&row.id).unwrap_or_default();
            let attachments = attachments_map.remove(&row.id).unwrap_or_default();
            let role_color = role_colors.get(&row.author_id).cloned();
            row.into_response(reactions, attachments, role_color)
        })
        .collect())
}

pub async fn fetch_message_response(
    pool: &PgPool,
    server_id: Uuid,
    message_id: Uuid,
    current_user_id: Option<Uuid>,
) -> AppResult<MessageResponse> {
    let query = format!("{MESSAGE_SELECT_SQL} WHERE m.id = $1");
    let row = sqlx::query_as::<_, MessageRow>(&query)
        .bind(message_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let mut hydrated = hydrate_messages(pool, server_id, vec![row], current_user_id).await?;
    hydrated
        .pop()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))
}
