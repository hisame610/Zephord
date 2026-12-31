use chrono::{DateTime, Utc};
use sqlx::PgPool;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{
        attachment::Attachment,
        message::{MessageReactionSummary, MessageResponse, MessageRow},
        poll::{is_poll_closed, PollOptionSummary, PollSummary},
        role::{ChannelPermissionOverwrite, Role},
        thread::{ThreadSummary, ThreadSummaryBatchRow},
    },
    permissions::{compute_base_permissions, compute_channel_permissions, has_permission, perm},
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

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
        m.message_type,
        u.username AS author_username,
        u.display_name AS author_display_name,
        u.avatar_url AS author_avatar_url,
        COALESCE(NULLIF(TRIM(ru.display_name), ''), ru.username) AS reply_to_author_display_name,
        rm.content AS reply_to_content,
        rm.message_type AS reply_to_message_type
    FROM messages m
    INNER JOIN users u ON u.id = m.author_id
    LEFT JOIN messages rm ON rm.id = m.reply_to_id
    LEFT JOIN users ru ON ru.id = rm.author_id
"#;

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

#[derive(Debug, sqlx::FromRow)]
struct ChannelBroadcastMemberRoleRow {
    user_id: Uuid,
    role_id: Uuid,
}

pub async fn get_channel_viewer_ids(
    pool: &PgPool,
    server_id: Uuid,
    channel_id: Uuid,
) -> AppResult<Vec<Uuid>> {
    let (owner_opt, member_ids, server_roles, role_pairs, overwrites) = tokio::try_join!(
        async {
            sqlx::query_scalar::<_, Uuid>("SELECT owner_id FROM servers WHERE id = $1")
                .bind(server_id)
                .fetch_optional(pool)
                .await
                .map_err(AppError::from)
        },
        get_server_member_ids(pool, server_id),
        async {
            sqlx::query_as::<_, Role>(
                r#"
                SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
                FROM roles
                WHERE server_id = $1
                "#,
            )
            .bind(server_id)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, ChannelBroadcastMemberRoleRow>(
                "SELECT user_id, role_id FROM member_roles WHERE server_id = $1",
            )
            .bind(server_id)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, ChannelPermissionOverwrite>(
                "SELECT channel_id, role_id, allow_bits, deny_bits FROM channel_permission_overwrites WHERE channel_id = $1",
            )
            .bind(channel_id)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
    )?;

    let Some(owner_id) = owner_opt else {
        return Ok(Vec::new());
    };

    let default_role_id = server_roles.iter().find(|r| r.is_default).map(|r| r.id);
    let mut roles_by_user: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for pair in role_pairs {
        roles_by_user
            .entry(pair.user_id)
            .or_default()
            .push(pair.role_id);
    }

    let viewers = member_ids
        .into_iter()
        .filter(|uid| {
            let is_owner = *uid == owner_id;
            let user_roles = roles_by_user.get(uid).map(Vec::as_slice).unwrap_or(&[]);
            let base = compute_base_permissions(is_owner, &server_roles, user_roles);
            let ch_perms = compute_channel_permissions(
                is_owner,
                base,
                default_role_id,
                user_roles,
                &overwrites,
            );
            has_permission(ch_perms, perm::VIEW_CHANNEL)
        })
        .collect();

    Ok(viewers)
}

#[derive(Debug, sqlx::FromRow)]
struct UserServerOwnerRow {
    id: Uuid,
    owner_id: Uuid,
}

#[derive(Debug, sqlx::FromRow)]
struct ChannelServerPairRow {
    id: Uuid,
    server_id: Uuid,
}

#[derive(Debug, sqlx::FromRow)]
struct UserMemberRoleServerRow {
    server_id: Uuid,
    role_id: Uuid,
}

pub async fn get_viewable_channel_ids_for_user(
    pool: &PgPool,
    user_id: Uuid,
    server_filter: Option<Uuid>,
) -> AppResult<HashSet<Uuid>> {
    let servers = sqlx::query_as::<_, UserServerOwnerRow>(
        r#"
        SELECT s.id, s.owner_id
        FROM servers s
        INNER JOIN server_members sm ON sm.server_id = s.id
        WHERE sm.user_id = $1
          AND ($2::uuid IS NULL OR s.id = $2)
        "#,
    )
    .bind(user_id)
    .bind(server_filter)
    .fetch_all(pool)
    .await?;

    if servers.is_empty() {
        return Ok(HashSet::new());
    }

    let server_ids: Vec<Uuid> = servers.iter().map(|s| s.id).collect();

    let (channels, roles, my_roles, overwrites) = tokio::try_join!(
        async {
            sqlx::query_as::<_, ChannelServerPairRow>(
                "SELECT id, server_id FROM channels WHERE server_id = ANY($1)",
            )
            .bind(&server_ids)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, Role>(
                r#"
                SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
                FROM roles
                WHERE server_id = ANY($1)
                "#,
            )
            .bind(&server_ids)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, UserMemberRoleServerRow>(
                "SELECT server_id, role_id FROM member_roles WHERE server_id = ANY($1) AND user_id = $2",
            )
            .bind(&server_ids)
            .bind(user_id)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, ChannelPermissionOverwrite>(
                r#"
                SELECT cpo.channel_id, cpo.role_id, cpo.allow_bits, cpo.deny_bits
                FROM channel_permission_overwrites cpo
                INNER JOIN channels c ON c.id = cpo.channel_id
                WHERE c.server_id = ANY($1)
                "#,
            )
            .bind(&server_ids)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
    )?;

    let owner_by_server: HashMap<Uuid, Uuid> =
        servers.into_iter().map(|s| (s.id, s.owner_id)).collect();

    let mut roles_by_server: HashMap<Uuid, Vec<Role>> = HashMap::new();
    for role in roles {
        roles_by_server
            .entry(role.server_id)
            .or_default()
            .push(role);
    }

    let mut my_roles_by_server: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for mr in my_roles {
        my_roles_by_server
            .entry(mr.server_id)
            .or_default()
            .push(mr.role_id);
    }

    let mut overwrites_by_channel: HashMap<Uuid, Vec<ChannelPermissionOverwrite>> = HashMap::new();
    for ow in overwrites {
        overwrites_by_channel
            .entry(ow.channel_id)
            .or_default()
            .push(ow);
    }

    let mut base_info_by_server: HashMap<Uuid, (bool, i64, Option<Uuid>)> =
        HashMap::with_capacity(owner_by_server.len());
    for (&sid, &owner_id) in &owner_by_server {
        let is_owner = owner_id == user_id;
        let srv_roles = roles_by_server.get(&sid).map(Vec::as_slice).unwrap_or(&[]);
        let my_role_ids = my_roles_by_server
            .get(&sid)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let default_role_id = srv_roles.iter().find(|r| r.is_default).map(|r| r.id);
        let base_perms = compute_base_permissions(is_owner, srv_roles, my_role_ids);
        base_info_by_server.insert(sid, (is_owner, base_perms, default_role_id));
    }

    let mut viewable = HashSet::with_capacity(channels.len());
    for ch in channels {
        let Some(&(is_owner, base_perms, default_role_id)) =
            base_info_by_server.get(&ch.server_id)
        else {
            continue;
        };
        let my_role_ids = my_roles_by_server
            .get(&ch.server_id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ch_overwrites = overwrites_by_channel
            .get(&ch.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ch_perms = compute_channel_permissions(
            is_owner,
            base_perms,
            default_role_id,
            my_role_ids,
            ch_overwrites,
        );
        if has_permission(ch_perms, perm::VIEW_CHANNEL) {
            viewable.insert(ch.id);
        }
    }

    Ok(viewable)
}

pub fn spawn_channel_viewers_broadcast(
    pool: PgPool,
    ws_hub: Arc<WsHub>,
    server_id: Uuid,
    channel_id: Uuid,
    event: ServerWsEvent,
) {
    tokio::spawn(async move {
        match get_channel_viewer_ids(&pool, server_id, channel_id).await {
            Ok(viewer_ids) => ws_hub.broadcast_to_users(&viewer_ids, &event),
            Err(err) => {
                tracing::warn!(
                    server_id = %server_id,
                    channel_id = %channel_id,
                    error = %err,
                    "Async WS broadcast channel viewers lookup failed"
                );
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

#[derive(Debug, sqlx::FromRow)]
struct PollBatchJoinRow {
    poll_id: Uuid,
    message_id: Uuid,
    channel_id: Uuid,
    server_id: Uuid,
    creator_id: Option<Uuid>,
    question: String,
    allow_multiple: bool,
    expires_at: Option<DateTime<Utc>>,
    closed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    option_id: Uuid,
    option_label: String,
    option_position: i16,
    vote_count: i64,
    me_voted: bool,
}

pub async fn fetch_polls_map(
    pool: &PgPool,
    poll_message_ids: &[Uuid],
    current_user_id: Option<Uuid>,
) -> AppResult<HashMap<Uuid, PollSummary>> {
    if poll_message_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows = sqlx::query_as::<_, PollBatchJoinRow>(
        r#"
        SELECT
            p.id AS poll_id,
            p.message_id,
            p.channel_id,
            p.server_id,
            p.creator_id,
            p.question,
            p.allow_multiple,
            p.expires_at,
            p.closed_at,
            p.created_at,
            po.id AS option_id,
            po.label AS option_label,
            po.position AS option_position,
            COUNT(pv.user_id)::bigint AS vote_count,
            COALESCE(BOOL_OR(pv.user_id = $2), FALSE) AS me_voted
        FROM polls p
        INNER JOIN poll_options po ON po.poll_id = p.id
        LEFT JOIN poll_votes pv ON pv.option_id = po.id
        WHERE p.message_id = ANY($1)
        GROUP BY p.id, po.id
        ORDER BY p.id, po.position ASC
        "#,
    )
    .bind(poll_message_ids)
    .bind(current_user_id)
    .fetch_all(pool)
    .await?;

    let now = Utc::now();
    let mut map: HashMap<Uuid, PollSummary> = HashMap::with_capacity(poll_message_ids.len());

    for row in rows {
        let entry = map.entry(row.message_id).or_insert_with(|| PollSummary {
            id: row.poll_id,
            message_id: row.message_id,
            channel_id: row.channel_id,
            server_id: row.server_id,
            creator_id: row.creator_id,
            question: row.question.clone(),
            allow_multiple: row.allow_multiple,
            expires_at: row.expires_at,
            closed_at: row.closed_at,
            is_closed: is_poll_closed(row.closed_at, row.expires_at, now),
            total_votes: 0,
            options: Vec::new(),
            my_option_ids: Vec::new(),
            created_at: row.created_at,
        });

        entry.total_votes = entry.total_votes.saturating_add(row.vote_count);
        if row.me_voted {
            entry.my_option_ids.push(row.option_id);
        }
        entry.options.push(PollOptionSummary {
            id: row.option_id,
            label: row.option_label,
            position: row.option_position,
            vote_count: row.vote_count,
        });
    }

    Ok(map)
}

pub async fn fetch_threads_map(
    pool: &PgPool,
    message_ids: &[Uuid],
) -> AppResult<HashMap<Uuid, ThreadSummary>> {
    if message_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows = sqlx::query_as::<_, ThreadSummaryBatchRow>(
        r#"
        SELECT
            parent_message_id,
            id,
            title,
            message_count,
            is_archived,
            is_locked,
            last_message_at
        FROM threads
        WHERE parent_message_id = ANY($1)
        "#,
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| (row.parent_message_id, ThreadSummary::from(row)))
        .collect())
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
    let poll_message_ids: Vec<Uuid> = rows
        .iter()
        .filter(|r| r.message_type == "poll")
        .map(|r| r.id)
        .collect();
    let mut author_ids: Vec<Uuid> = Vec::with_capacity(rows.len());
    for row in &rows {
        if !author_ids.contains(&row.author_id) {
            author_ids.push(row.author_id);
        }
    }

    let (reaction_rows, mut attachments_map, role_colors, mut polls_map, mut threads_map) =
        tokio::try_join!(
            fetch_reactions_rows(pool, &message_ids),
            fetch_attachments_map(pool, &message_ids),
            crate::permissions::fetch_member_role_colors(pool, server_id, &author_ids),
            fetch_polls_map(pool, &poll_message_ids, current_user_id),
            fetch_threads_map(pool, &message_ids),
        )?;
    let mut reactions_map = group_reactions_for_user(&reaction_rows, current_user_id);

    Ok(rows
        .into_iter()
        .map(|row| {
            let reactions = reactions_map.remove(&row.id).unwrap_or_default();
            let attachments = attachments_map.remove(&row.id).unwrap_or_default();
            let poll = polls_map.remove(&row.id);
            let thread_summary = threads_map.remove(&row.id);
            let role_color = role_colors.get(&row.author_id).cloned();
            row.into_response(reactions, attachments, role_color, poll, thread_summary)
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
