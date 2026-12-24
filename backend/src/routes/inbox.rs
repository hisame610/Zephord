use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::notification::{
        ChannelUnreadStateItem, NotificationActor, NotificationItemResponse,
    },
    permissions::load_member_perm_context,
    routes::permissions::get_viewable_channel_ids_for_user,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct InboxQuery {
    #[serde(default)]
    pub unread_only: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct MarkServerReadResponse {
    pub server_id: Uuid,
    pub marked_read: bool,
}

#[derive(Debug, Serialize)]
pub struct MarkNotificationReadResponse {
    pub id: Uuid,
    pub is_read: bool,
}

#[derive(Debug, Serialize)]
pub struct MarkAllInboxReadResponse {
    pub updated_count: u64,
}

#[derive(Debug, sqlx::FromRow)]
struct InboxRow {
    id: Uuid,
    server_id: Uuid,
    server_name: String,
    channel_id: Uuid,
    channel_name: String,
    message_id: Uuid,
    kind: String,
    content_preview: String,
    is_read: bool,
    created_at: DateTime<Utc>,
    actor_id: Uuid,
    actor_username: String,
    actor_display_name: Option<String>,
    actor_avatar_url: Option<String>,
}

pub async fn get_read_states(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<ChannelUnreadStateItem>>> {
    let viewable_ids: Vec<Uuid> =
        get_viewable_channel_ids_for_user(&state.pool, auth_user.user_id, None)
            .await?
            .into_iter()
            .collect();

    if viewable_ids.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let items = sqlx::query_as::<_, ChannelUnreadStateItem>(
        r#"
        WITH my_channels AS (
            SELECT
                c.id AS channel_id,
                c.server_id,
                COALESCE(crs.last_read_at, sm.joined_at) AS baseline_at
            FROM channels c
            INNER JOIN server_members sm
                ON sm.server_id = c.server_id AND sm.user_id = $1
            LEFT JOIN channel_read_states crs
                ON crs.channel_id = c.id AND crs.user_id = $1
            WHERE c.id = ANY($2)
              AND c.kind IN ('text', 'voice')
        ),
        latest_messages AS (
            SELECT
                m.channel_id,
                MAX(m.created_at) AS latest_message_at
            FROM messages m
            INNER JOIN my_channels mc ON mc.channel_id = m.channel_id
            WHERE m.author_id <> $1
            GROUP BY m.channel_id
        ),
        unread_notifs AS (
            SELECT
                n.channel_id,
                COUNT(*)::bigint AS mention_count
            FROM notifications n
            INNER JOIN my_channels mc ON mc.channel_id = n.channel_id
            WHERE n.user_id = $1 AND n.is_read = FALSE
            GROUP BY n.channel_id
        )
        SELECT
            mc.channel_id,
            mc.server_id,
            COALESCE(lm.latest_message_at > mc.baseline_at, FALSE) AS has_unread,
            COALESCE(un.mention_count, 0)::bigint AS mention_count
        FROM my_channels mc
        LEFT JOIN latest_messages lm ON lm.channel_id = mc.channel_id
        LEFT JOIN unread_notifs un ON un.channel_id = mc.channel_id
        ORDER BY mc.server_id ASC, mc.channel_id ASC
        "#,
    )
    .bind(auth_user.user_id)
    .bind(&viewable_ids)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(items))
}

pub async fn mark_server_read(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<MarkServerReadResponse>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    let viewable_ids: Vec<Uuid> =
        get_viewable_channel_ids_for_user(&state.pool, auth_user.user_id, Some(server_id))
            .await?
            .into_iter()
            .collect();

    if !viewable_ids.is_empty() {
        let mut tx = state.pool.begin().await?;

        sqlx::query(
            r#"
            INSERT INTO channel_read_states (user_id, channel_id, last_read_at)
            SELECT $1, c.id, NOW()
            FROM channels c
            WHERE c.server_id = $2
              AND c.id = ANY($3)
              AND c.kind IN ('text', 'voice')
            ON CONFLICT (user_id, channel_id)
            DO UPDATE SET last_read_at = NOW()
            "#,
        )
        .bind(auth_user.user_id)
        .bind(server_id)
        .bind(&viewable_ids)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            UPDATE notifications
            SET is_read = TRUE
            WHERE user_id = $1
              AND server_id = $2
              AND channel_id = ANY($3)
              AND is_read = FALSE
            "#,
        )
        .bind(auth_user.user_id)
        .bind(server_id)
        .bind(&viewable_ids)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
    }

    Ok(Json(MarkServerReadResponse {
        server_id,
        marked_read: true,
    }))
}

pub async fn get_inbox(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<InboxQuery>,
) -> AppResult<Json<Vec<NotificationItemResponse>>> {
    let unread_only = query.unread_only.unwrap_or(false);
    let viewable_ids: Vec<Uuid> =
        get_viewable_channel_ids_for_user(&state.pool, auth_user.user_id, None)
            .await?
            .into_iter()
            .collect();

    if viewable_ids.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let rows = sqlx::query_as::<_, InboxRow>(
        r#"
        SELECT
            n.id,
            n.server_id,
            s.name AS server_name,
            n.channel_id,
            c.name AS channel_name,
            n.message_id,
            n.kind,
            n.content_preview,
            n.is_read,
            n.created_at,
            a.id AS actor_id,
            a.username AS actor_username,
            a.display_name AS actor_display_name,
            a.avatar_url AS actor_avatar_url
        FROM notifications n
        INNER JOIN servers s ON s.id = n.server_id
        INNER JOIN server_members sm ON sm.server_id = n.server_id AND sm.user_id = $1
        INNER JOIN channels c ON c.id = n.channel_id
        INNER JOIN users a ON a.id = n.actor_id
        WHERE n.user_id = $1
          AND n.channel_id = ANY($3)
          AND ($2 = FALSE OR n.is_read = FALSE)
        ORDER BY n.created_at DESC
        LIMIT 50
        "#,
    )
    .bind(auth_user.user_id)
    .bind(unread_only)
    .bind(&viewable_ids)
    .fetch_all(&state.pool)
    .await?;

    let items = rows
        .into_iter()
        .map(|row| NotificationItemResponse {
            id: row.id,
            server_id: row.server_id,
            server_name: row.server_name,
            channel_id: row.channel_id,
            channel_name: row.channel_name,
            message_id: row.message_id,
            kind: row.kind,
            content_preview: row.content_preview,
            is_read: row.is_read,
            created_at: row.created_at,
            actor: NotificationActor {
                id: row.actor_id,
                username: row.actor_username,
                display_name: row.actor_display_name,
                avatar_url: row.actor_avatar_url,
            },
        })
        .collect();

    Ok(Json(items))
}

pub async fn mark_notification_read(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(notification_id): Path<Uuid>,
) -> AppResult<Json<MarkNotificationReadResponse>> {
    let result = sqlx::query(
        r#"
        UPDATE notifications
        SET is_read = TRUE
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(notification_id)
    .bind(auth_user.user_id)
    .execute(&state.pool)
    .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy thông báo yêu cầu.".to_string(),
        ));
    }

    Ok(Json(MarkNotificationReadResponse {
        id: notification_id,
        is_read: true,
    }))
}

pub async fn mark_all_inbox_read(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<MarkAllInboxReadResponse>> {
    let result = sqlx::query(
        r#"
        UPDATE notifications
        SET is_read = TRUE
        WHERE user_id = $1 AND is_read = FALSE
        "#,
    )
    .bind(auth_user.user_id)
    .execute(&state.pool)
    .await?;

    Ok(Json(MarkAllInboxReadResponse {
        updated_count: result.rows_affected(),
    }))
}
