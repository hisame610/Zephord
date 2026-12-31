use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::time::Duration;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::thread::{ThreadMessageResponse, ThreadResponse},
    permissions::{has_permission, load_channel_perm_context, perm, MemberPermContext},
    routes::{
        audit_logs::{record_audit_log, AuditLogEntry},
        permissions::get_channel_viewer_ids,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const MAX_THREAD_TITLE_CHARS: usize = 100;
const MAX_THREAD_MESSAGE_CHARS: usize = 2000;
const THREAD_CREATE_RATE_MAX: u32 = 15;
const THREAD_CREATE_RATE_WINDOW: Duration = Duration::from_secs(60);
const THREAD_MESSAGE_RATE_MAX: u32 = 30;
const THREAD_MESSAGE_RATE_WINDOW: Duration = Duration::from_secs(10);

const THREAD_SELECT_SQL: &str = r#"
    SELECT
        t.id,
        t.server_id,
        t.channel_id,
        t.parent_message_id,
        t.creator_id,
        u.username AS creator_username,
        u.display_name AS creator_display_name,
        sm.nickname AS creator_nickname,
        u.avatar_url AS creator_avatar_url,
        t.title,
        t.is_archived,
        t.is_locked,
        t.message_count,
        t.last_message_at,
        t.created_at,
        t.archived_at
    FROM threads t
    LEFT JOIN users u ON u.id = t.creator_id
    LEFT JOIN server_members sm ON sm.server_id = t.server_id AND sm.user_id = t.creator_id
"#;

const THREAD_MESSAGE_SELECT_SQL: &str = r#"
    SELECT
        tm.id,
        tm.thread_id,
        tm.author_id,
        u.username AS author_username,
        u.display_name AS author_display_name,
        sm.nickname AS author_nickname,
        u.avatar_url AS author_avatar_url,
        tm.content,
        tm.created_at,
        tm.edited_at
    FROM thread_messages tm
    INNER JOIN threads t ON t.id = tm.thread_id
    LEFT JOIN users u ON u.id = tm.author_id
    LEFT JOIN server_members sm ON sm.server_id = t.server_id AND sm.user_id = tm.author_id
"#;

#[derive(Debug, Deserialize)]
pub struct CreateThreadRequest {
    pub parent_message_id: Uuid,
    pub title: String,
    #[serde(default)]
    pub initial_message: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListThreadsQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateThreadRequest {
    pub title: Option<String>,
    pub is_archived: Option<bool>,
    pub is_locked: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ListThreadMessagesQuery {
    pub before: Option<Uuid>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ThreadMessageContentRequest {
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ThreadStatusFilter {
    Active,
    Archived,
    All,
}

pub(crate) fn validate_thread_title(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_THREAD_TITLE_CHARS {
        return Err(AppError::BadRequest(
            "Tiêu đề luồng thảo luận phải từ 1 đến 100 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Tiêu đề luồng thảo luận không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_thread_message_content(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_THREAD_MESSAGE_CHARS {
        return Err(AppError::BadRequest(
            "Nội dung tin nhắn trong luồng phải từ 1 đến 2000 ký tự.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn parse_thread_status_filter(raw: Option<&str>) -> AppResult<ThreadStatusFilter> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(ThreadStatusFilter::Active),
        Some(val) if val.eq_ignore_ascii_case("active") => Ok(ThreadStatusFilter::Active),
        Some(val) if val.eq_ignore_ascii_case("archived") => Ok(ThreadStatusFilter::Archived),
        Some(val) if val.eq_ignore_ascii_case("all") => Ok(ThreadStatusFilter::All),
        Some(_) => Err(AppError::BadRequest(
            "Tham số status không hợp lệ (chỉ chấp nhận active, archived hoặc all).".to_string(),
        )),
    }
}

fn can_moderate_threads(ctx: &MemberPermContext, ch_perms: i64) -> bool {
    ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
        || has_permission(ch_perms, perm::MANAGE_CHANNELS)
        || has_permission(ch_perms, perm::MANAGE_MESSAGES)
}

#[derive(Debug, sqlx::FromRow)]
struct ThreadAccessRow {
    id: Uuid,
    server_id: Uuid,
    channel_id: Uuid,
    parent_message_id: Uuid,
    creator_id: Option<Uuid>,
    title: String,
    is_archived: bool,
    is_locked: bool,
}

async fn load_thread_and_verify_view(
    state: &AppState,
    thread_id: Uuid,
    user_id: Uuid,
) -> AppResult<(ThreadAccessRow, MemberPermContext, i64)> {
    let thread = sqlx::query_as::<_, ThreadAccessRow>(
        r#"
        SELECT
            id,
            server_id,
            channel_id,
            parent_message_id,
            creator_id,
            title,
            is_archived,
            is_locked
        FROM threads
        WHERE id = $1
        "#,
    )
    .bind(thread_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy luồng thảo luận yêu cầu.".to_string()))?;

    let (_channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, thread.channel_id, user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền truy cập luồng thảo luận này.".to_string(),
        ));
    }

    Ok((thread, ctx, ch_perms))
}

pub async fn create_thread(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Json(payload): Json<CreateThreadRequest>,
) -> AppResult<(StatusCode, Json<ThreadResponse>)> {
    let title = validate_thread_title(&payload.title)?;
    let initial_message = match payload.initial_message {
        None => None,
        Some(raw) if raw.trim().is_empty() => None,
        Some(raw) => Some(validate_thread_message_content(&raw)?),
    };

    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền truy cập kênh này.".to_string(),
        ));
    }
    if channel.kind != "text" {
        return Err(AppError::BadRequest(
            "Chỉ có thể mở luồng thảo luận trong kênh văn bản.".to_string(),
        ));
    }
    if !has_permission(ch_perms, perm::SEND_MESSAGES) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền tạo luồng thảo luận trong kênh này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;

    state.check_ip_rate_limit(
        &format!("thread_create:{}", auth_user.user_id),
        THREAD_CREATE_RATE_MAX,
        THREAD_CREATE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    let parent_message_type = sqlx::query_scalar::<_, String>(
        r#"
        SELECT message_type
        FROM messages
        WHERE id = $1 AND channel_id = $2
        FOR KEY SHARE
        "#,
    )
    .bind(payload.parent_message_id)
    .bind(channel.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::NotFound("Không tìm thấy tin nhắn gốc trong kênh này.".to_string())
    })?;

    if parent_message_type == "system" || parent_message_type == "call" {
        return Err(AppError::BadRequest(
            "Không thể mở luồng thảo luận trên tin nhắn hệ thống.".to_string(),
        ));
    }

    let already_exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM threads WHERE parent_message_id = $1)",
    )
    .bind(payload.parent_message_id)
    .fetch_one(&mut *tx)
    .await?;

    if already_exists {
        return Err(AppError::Conflict(
            "Tin nhắn gốc này đã có luồng thảo luận.".to_string(),
        ));
    }

    let init_count: i32 = i32::from(initial_message.is_some());

    let inserted_thread_id = match sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO threads (
            server_id,
            channel_id,
            parent_message_id,
            creator_id,
            title,
            message_count,
            last_message_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        RETURNING id
        "#,
    )
    .bind(channel.server_id)
    .bind(channel.id)
    .bind(payload.parent_message_id)
    .bind(auth_user.user_id)
    .bind(&title)
    .bind(init_count)
    .fetch_one(&mut *tx)
    .await
    {
        Ok(id) => id,
        Err(sqlx::Error::Database(db_err)) if db_err.code().as_deref() == Some("23505") => {
            return Err(AppError::Conflict(
                "Tin nhắn gốc này đã có luồng thảo luận.".to_string(),
            ));
        }
        Err(err) => return Err(AppError::from(err)),
    };

    let created_initial_msg = if let Some(ref content) = initial_message {
        let msg_id = sqlx::query_scalar::<_, Uuid>(
            r#"
            INSERT INTO thread_messages (thread_id, author_id, content)
            VALUES ($1, $2, $3)
            RETURNING id
            "#,
        )
        .bind(inserted_thread_id)
        .bind(auth_user.user_id)
        .bind(content)
        .fetch_one(&mut *tx)
        .await?;

        let msg_sql = format!("{THREAD_MESSAGE_SELECT_SQL} WHERE tm.id = $1");
        let msg = sqlx::query_as::<_, ThreadMessageResponse>(&msg_sql)
            .bind(msg_id)
            .fetch_one(&mut *tx)
            .await?;
        Some(msg)
    } else {
        None
    };

    let thread_sql = format!("{THREAD_SELECT_SQL} WHERE t.id = $1");
    let thread = sqlx::query_as::<_, ThreadResponse>(&thread_sql)
        .bind(inserted_thread_id)
        .fetch_one(&mut *tx)
        .await?;

    tx.commit().await?;

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id: channel.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "thread.create",
            target_type: "thread",
            target_id: Some(thread.id.to_string()),
            target_name: Some(thread.title.clone()),
            reason: None,
            metadata: serde_json::json!({
                "title": thread.title,
                "channel_id": channel.id,
                "parent_message_id": thread.parent_message_id,
            }),
        },
    )
    .await;

    let viewer_ids = get_channel_viewer_ids(&state.pool, channel.server_id, channel.id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadCreated {
                server_id: channel.server_id,
                channel_id: channel.id,
                thread: thread.clone(),
            },
        );
        if let Some(initial_msg) = created_initial_msg {
            state.ws_hub.broadcast_to_users(
                &viewer_ids,
                &ServerWsEvent::ThreadMessageCreated {
                    server_id: channel.server_id,
                    channel_id: channel.id,
                    thread_id: thread.id,
                    parent_message_id: thread.parent_message_id,
                    message_count: thread.message_count,
                    last_message_at: thread.last_message_at,
                    message: initial_msg,
                },
            );
        }
    }

    Ok((StatusCode::CREATED, Json(thread)))
}

pub async fn list_channel_threads(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Query(query): Query<ListThreadsQuery>,
) -> AppResult<Json<Vec<ThreadResponse>>> {
    let status_filter = parse_thread_status_filter(query.status.as_deref())?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);

    let (_channel, _ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền truy cập kênh này.".to_string(),
        ));
    }

    let archived_filter: Option<bool> = match status_filter {
        ThreadStatusFilter::Active => Some(false),
        ThreadStatusFilter::Archived => Some(true),
        ThreadStatusFilter::All => None,
    };

    let sql = format!(
        r#"
        {THREAD_SELECT_SQL}
        WHERE t.channel_id = $1
          AND ($2::boolean IS NULL OR t.is_archived = $2)
        ORDER BY t.last_message_at DESC, t.created_at DESC
        LIMIT $3
        "#
    );

    let threads = sqlx::query_as::<_, ThreadResponse>(&sql)
        .bind(channel_id)
        .bind(archived_filter)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;

    Ok(Json(threads))
}

pub async fn get_thread(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(thread_id): Path<Uuid>,
) -> AppResult<Json<ThreadResponse>> {
    let _ = load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;

    let sql = format!("{THREAD_SELECT_SQL} WHERE t.id = $1");
    let thread = sqlx::query_as::<_, ThreadResponse>(&sql)
        .bind(thread_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy luồng thảo luận yêu cầu.".to_string()))?;

    Ok(Json(thread))
}

pub async fn update_thread(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(thread_id): Path<Uuid>,
    Json(payload): Json<UpdateThreadRequest>,
) -> AppResult<Json<ThreadResponse>> {
    let (existing, ctx, ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let is_moderator = can_moderate_threads(&ctx, ch_perms);
    let is_creator = existing.creator_id == Some(auth_user.user_id);

    if payload.is_locked.is_some() && !is_moderator {
        return Err(AppError::Forbidden(
            "Chỉ quản trị viên hoặc người kiểm duyệt mới có quyền khóa hoặc mở khóa luồng thảo luận."
                .to_string(),
        ));
    }

    if !is_creator && !is_moderator {
        return Err(AppError::Forbidden(
            "Bạn không có quyền chỉnh sửa luồng thảo luận này.".to_string(),
        ));
    }

    let next_title = match payload.title {
        Some(ref raw) => validate_thread_title(raw)?,
        None => existing.title.clone(),
    };
    let next_archived = payload.is_archived.unwrap_or(existing.is_archived);
    let next_locked = payload.is_locked.unwrap_or(existing.is_locked);

    sqlx::query(
        r#"
        UPDATE threads
        SET title = $2,
            is_archived = $3,
            is_locked = $4,
            archived_at = CASE
                WHEN $3 = TRUE THEN COALESCE(archived_at, NOW())
                ELSE NULL
            END
        WHERE id = $1
        "#,
    )
    .bind(thread_id)
    .bind(&next_title)
    .bind(next_archived)
    .bind(next_locked)
    .execute(&state.pool)
    .await?;

    let sql = format!("{THREAD_SELECT_SQL} WHERE t.id = $1");
    let updated = sqlx::query_as::<_, ThreadResponse>(&sql)
        .bind(thread_id)
        .fetch_one(&state.pool)
        .await?;

    let mut changes = serde_json::Map::new();
    changes.insert(
        "channel_id".to_string(),
        serde_json::json!(updated.channel_id),
    );
    if updated.title != existing.title {
        changes.insert("old_title".to_string(), serde_json::json!(existing.title));
        changes.insert("title".to_string(), serde_json::json!(updated.title));
    }
    if updated.is_archived != existing.is_archived {
        changes.insert(
            "is_archived".to_string(),
            serde_json::json!(updated.is_archived),
        );
    }
    if updated.is_locked != existing.is_locked {
        changes.insert(
            "is_locked".to_string(),
            serde_json::json!(updated.is_locked),
        );
    }

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id: updated.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "thread.update",
            target_type: "thread",
            target_id: Some(updated.id.to_string()),
            target_name: Some(updated.title.clone()),
            reason: None,
            metadata: serde_json::Value::Object(changes),
        },
    )
    .await;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, updated.server_id, updated.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadUpdated {
                server_id: updated.server_id,
                channel_id: updated.channel_id,
                thread: updated.clone(),
            },
        );
    }

    Ok(Json(updated))
}

pub async fn delete_thread(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(thread_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (existing, ctx, ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let is_moderator = can_moderate_threads(&ctx, ch_perms);
    let is_creator = existing.creator_id == Some(auth_user.user_id);
    if !is_creator && !is_moderator {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xóa luồng thảo luận này.".to_string(),
        ));
    }

    let deleted = sqlx::query("DELETE FROM threads WHERE id = $1")
        .bind(existing.id)
        .execute(&state.pool)
        .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy luồng thảo luận cần xóa.".to_string(),
        ));
    }

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id: existing.server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "thread.delete",
            target_type: "thread",
            target_id: Some(existing.id.to_string()),
            target_name: Some(existing.title.clone()),
            reason: None,
            metadata: serde_json::json!({
                "title": existing.title,
                "channel_id": existing.channel_id,
                "parent_message_id": existing.parent_message_id,
            }),
        },
    )
    .await;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, existing.server_id, existing.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadDeleted {
                server_id: existing.server_id,
                channel_id: existing.channel_id,
                thread_id: existing.id,
                parent_message_id: existing.parent_message_id,
            },
        );
    }

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": existing.id,
    })))
}

pub async fn list_thread_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(thread_id): Path<Uuid>,
    Query(query): Query<ListThreadMessagesQuery>,
) -> AppResult<Json<Vec<ThreadMessageResponse>>> {
    let (_thread, _ctx, ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::READ_MESSAGE_HISTORY) {
        if query.before.is_some() {
            return Err(AppError::Forbidden(
                "Bạn không có quyền xem lịch sử tin nhắn trong kênh này.".to_string(),
            ));
        }
        return Ok(Json(Vec::new()));
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 100);

    let mut rows = if let Some(before_id) = query.before {
        let cursor_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM thread_messages WHERE id = $1 AND thread_id = $2",
        )
        .bind(before_id)
        .bind(thread_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(
                "Không tìm thấy tin nhắn mốc phân trang trong luồng này.".to_string(),
            )
        })?;

        let sql = format!(
            r#"
            {THREAD_MESSAGE_SELECT_SQL}
            WHERE tm.thread_id = $1
              AND (tm.created_at, tm.id) < ($2, $3)
            ORDER BY tm.created_at DESC, tm.id DESC
            LIMIT $4
            "#
        );

        sqlx::query_as::<_, ThreadMessageResponse>(&sql)
            .bind(thread_id)
            .bind(cursor_created_at)
            .bind(before_id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
    } else {
        let sql = format!(
            r#"
            {THREAD_MESSAGE_SELECT_SQL}
            WHERE tm.thread_id = $1
            ORDER BY tm.created_at DESC, tm.id DESC
            LIMIT $2
            "#
        );

        sqlx::query_as::<_, ThreadMessageResponse>(&sql)
            .bind(thread_id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
    };

    rows.reverse();
    Ok(Json(rows))
}

#[derive(Debug, sqlx::FromRow)]
struct LockedThreadWriteRow {
    server_id: Uuid,
    channel_id: Uuid,
    parent_message_id: Uuid,
    is_archived: bool,
    is_locked: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct UpdatedThreadCountersRow {
    message_count: i32,
    last_message_at: DateTime<Utc>,
}

pub async fn create_thread_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(thread_id): Path<Uuid>,
    Json(payload): Json<ThreadMessageContentRequest>,
) -> AppResult<(StatusCode, Json<ThreadMessageResponse>)> {
    let content = validate_thread_message_content(&payload.content)?;

    let (thread, ctx, ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::SEND_MESSAGES) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền gửi tin nhắn trong luồng thảo luận này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;

    if thread.is_archived {
        return Err(AppError::Forbidden(
            "Luồng đã được lưu trữ, không thể gửi thêm tin nhắn.".to_string(),
        ));
    }
    if thread.is_locked {
        return Err(AppError::Forbidden(
            "Luồng đã bị khóa, không thể gửi thêm tin nhắn.".to_string(),
        ));
    }

    state.check_ip_rate_limit(
        &format!("thread_msg:{}", auth_user.user_id),
        THREAD_MESSAGE_RATE_MAX,
        THREAD_MESSAGE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    let locked = sqlx::query_as::<_, LockedThreadWriteRow>(
        r#"
        SELECT server_id, channel_id, parent_message_id, is_archived, is_locked
        FROM threads
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(thread_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy luồng thảo luận yêu cầu.".to_string()))?;

    if locked.is_archived {
        return Err(AppError::Forbidden(
            "Luồng đã được lưu trữ, không thể gửi thêm tin nhắn.".to_string(),
        ));
    }
    if locked.is_locked {
        return Err(AppError::Forbidden(
            "Luồng đã bị khóa, không thể gửi thêm tin nhắn.".to_string(),
        ));
    }

    let inserted_msg_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO thread_messages (thread_id, author_id, content)
        VALUES ($1, $2, $3)
        RETURNING id
        "#,
    )
    .bind(thread_id)
    .bind(auth_user.user_id)
    .bind(&content)
    .fetch_one(&mut *tx)
    .await?;

    let counters = sqlx::query_as::<_, UpdatedThreadCountersRow>(
        r#"
        UPDATE threads
        SET message_count = message_count + 1,
            last_message_at = NOW()
        WHERE id = $1
        RETURNING message_count, last_message_at
        "#,
    )
    .bind(thread_id)
    .fetch_one(&mut *tx)
    .await?;

    let msg_sql = format!("{THREAD_MESSAGE_SELECT_SQL} WHERE tm.id = $1");
    let message = sqlx::query_as::<_, ThreadMessageResponse>(&msg_sql)
        .bind(inserted_msg_id)
        .fetch_one(&mut *tx)
        .await?;

    tx.commit().await?;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, locked.server_id, locked.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadMessageCreated {
                server_id: locked.server_id,
                channel_id: locked.channel_id,
                thread_id,
                parent_message_id: locked.parent_message_id,
                message_count: counters.message_count,
                last_message_at: counters.last_message_at,
                message: message.clone(),
            },
        );
    }

    Ok((StatusCode::CREATED, Json(message)))
}

pub async fn update_thread_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((thread_id, message_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<ThreadMessageContentRequest>,
) -> AppResult<Json<ThreadMessageResponse>> {
    let content = validate_thread_message_content(&payload.content)?;

    let (thread, ctx, _ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;

    if thread.is_archived {
        return Err(AppError::Forbidden(
            "Luồng đã được lưu trữ, không thể chỉnh sửa tin nhắn.".to_string(),
        ));
    }
    if thread.is_locked {
        return Err(AppError::Forbidden(
            "Luồng đã bị khóa, không thể chỉnh sửa tin nhắn.".to_string(),
        ));
    }

    let author_opt = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT author_id FROM thread_messages WHERE id = $1 AND thread_id = $2",
    )
    .bind(message_id)
    .bind(thread_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn trong luồng này.".to_string()))?;

    if author_opt != Some(auth_user.user_id) {
        return Err(AppError::Forbidden(
            "Bạn chỉ có thể chỉnh sửa tin nhắn của chính mình.".to_string(),
        ));
    }

    let updated_rows = sqlx::query(
        r#"
        UPDATE thread_messages
        SET content = $1,
            edited_at = NOW()
        WHERE id = $2 AND thread_id = $3
        "#,
    )
    .bind(&content)
    .bind(message_id)
    .bind(thread_id)
    .execute(&state.pool)
    .await?;

    if updated_rows.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy tin nhắn trong luồng này.".to_string(),
        ));
    }

    let msg_sql = format!("{THREAD_MESSAGE_SELECT_SQL} WHERE tm.id = $1");
    let updated = sqlx::query_as::<_, ThreadMessageResponse>(&msg_sql)
        .bind(message_id)
        .fetch_one(&state.pool)
        .await?;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, thread.server_id, thread.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadMessageUpdated {
                server_id: thread.server_id,
                channel_id: thread.channel_id,
                thread_id,
                message: updated.clone(),
            },
        );
    }

    Ok(Json(updated))
}

pub async fn delete_thread_message(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((thread_id, message_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let (_thread, ctx, ch_perms) =
        load_thread_and_verify_view(&state, thread_id, auth_user.user_id).await?;
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let can_moderate_messages = ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ch_perms, perm::MANAGE_MESSAGES);

    let mut tx = state.pool.begin().await?;

    let locked = sqlx::query_as::<_, LockedThreadWriteRow>(
        r#"
        SELECT server_id, channel_id, parent_message_id, is_archived, is_locked
        FROM threads
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(thread_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy luồng thảo luận yêu cầu.".to_string()))?;

    let author_opt = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT author_id FROM thread_messages WHERE id = $1 AND thread_id = $2 FOR UPDATE",
    )
    .bind(message_id)
    .bind(thread_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy tin nhắn trong luồng này.".to_string()))?;

    if author_opt != Some(auth_user.user_id) && !can_moderate_messages {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xóa tin nhắn này.".to_string(),
        ));
    }

    sqlx::query("DELETE FROM thread_messages WHERE id = $1 AND thread_id = $2")
        .bind(message_id)
        .bind(thread_id)
        .execute(&mut *tx)
        .await?;

    let next_count = sqlx::query_scalar::<_, i32>(
        r#"
        UPDATE threads
        SET message_count = GREATEST(0, message_count - 1)
        WHERE id = $1
        RETURNING message_count
        "#,
    )
    .bind(thread_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, locked.server_id, locked.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ThreadMessageDeleted {
                server_id: locked.server_id,
                channel_id: locked.channel_id,
                thread_id,
                parent_message_id: locked.parent_message_id,
                message_id,
                message_count: next_count,
            },
        );
    }

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": message_id,
        "thread_id": thread_id,
        "message_count": next_count,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_thread_title_accepts_valid_utf8_and_trims() {
        let single = validate_thread_title("  Đ  ").expect("1 UTF-8 char");
        assert_eq!(single, "Đ");

        let exact_100 = "Ử".repeat(100);
        let cleaned =
            validate_thread_title(&format!("   {exact_100}   ")).expect("100 UTF-8 chars");
        assert_eq!(cleaned.chars().count(), 100);

        let with_emoji =
            validate_thread_title("  Bàn chiến thuật xếp hạng tối nay 🦊🔥  ").expect("emoji title");
        assert_eq!(with_emoji, "Bàn chiến thuật xếp hạng tối nay 🦊🔥");
    }

    #[test]
    fn validate_thread_title_rejects_empty_too_long_and_control_chars() {
        for empty in ["", "   ", "\t\n "] {
            assert!(
                matches!(validate_thread_title(empty), Err(AppError::BadRequest(_))),
                "expected BadRequest for empty title {empty:?}"
            );
        }

        let too_long = "Đ".repeat(101);
        assert!(matches!(
            validate_thread_title(&too_long),
            Err(AppError::BadRequest(_))
        ));

        for with_ctrl in ["Tiêu đề\n xuống dòng", "Tiêu đề\t tab", "Ký tự\u{0007}ẩn", "Null\0byte"]
        {
            assert!(
                matches!(validate_thread_title(with_ctrl), Err(AppError::BadRequest(_))),
                "expected BadRequest for control char in {with_ctrl:?}"
            );
        }
    }

    #[test]
    fn validate_thread_message_content_enforces_utf8_1_to_2000_bounds() {
        let min_ok = validate_thread_message_content("  🎯  ").expect("1 emoji char");
        assert_eq!(min_ok, "🎯");

        let exact_2000 = "Ấ".repeat(2000);
        let max_ok = validate_thread_message_content(&format!("  {exact_2000}  "))
            .expect("2000 Vietnamese UTF-8 chars");
        assert_eq!(max_ok.chars().count(), 2000);

        let multiline_ok = validate_thread_message_content("Dòng 1\nDòng 2 hợp lệ")
            .expect("multiline thread message");
        assert_eq!(multiline_ok, "Dòng 1\nDòng 2 hợp lệ");

        for invalid in ["", "    ", "\n\t  "] {
            assert!(matches!(
                validate_thread_message_content(invalid),
                Err(AppError::BadRequest(_))
            ));
        }

        let over_2000 = "Ấ".repeat(2001);
        assert!(matches!(
            validate_thread_message_content(&over_2000),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn parse_thread_status_filter_handles_defaults_and_rejects_unknown() {
        assert_eq!(
            parse_thread_status_filter(None).unwrap(),
            ThreadStatusFilter::Active
        );
        assert_eq!(
            parse_thread_status_filter(Some("  ACTIVE ")).unwrap(),
            ThreadStatusFilter::Active
        );
        assert_eq!(
            parse_thread_status_filter(Some("archived")).unwrap(),
            ThreadStatusFilter::Archived
        );
        assert_eq!(
            parse_thread_status_filter(Some("all")).unwrap(),
            ThreadStatusFilter::All
        );
        assert!(matches!(
            parse_thread_status_filter(Some("deleted")),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn thread_ws_events_serialize_exact_snake_case_contracts() {
        let now = Utc::now();
        let server_id = Uuid::new_v4();
        let channel_id = Uuid::new_v4();
        let thread_id = Uuid::new_v4();
        let parent_message_id = Uuid::new_v4();
        let message_id = Uuid::new_v4();

        let sample_thread = ThreadResponse {
            id: thread_id,
            server_id,
            channel_id,
            parent_message_id,
            creator_id: Some(Uuid::nil()),
            creator_username: Some("user_a".to_string()),
            creator_display_name: Some("User A".to_string()),
            creator_nickname: Some("Thủ lĩnh".to_string()),
            creator_avatar_url: None,
            title: "Luồng test".to_string(),
            is_archived: false,
            is_locked: false,
            message_count: 1,
            last_message_at: now,
            created_at: now,
            archived_at: None,
        };

        let sample_msg = ThreadMessageResponse {
            id: message_id,
            thread_id,
            author_id: Some(Uuid::nil()),
            author_username: Some("user_a".to_string()),
            author_display_name: Some("User A".to_string()),
            author_nickname: Some("Thủ lĩnh".to_string()),
            author_avatar_url: None,
            content: "Tin đầu tiên".to_string(),
            created_at: now,
            edited_at: None,
        };

        let created_json = serde_json::to_value(ServerWsEvent::ThreadCreated {
            server_id,
            channel_id,
            thread: sample_thread.clone(),
        })
        .unwrap();
        assert_eq!(created_json["type"], "thread_created");
        assert_eq!(created_json["thread"]["id"], thread_id.to_string());

        let updated_json = serde_json::to_value(ServerWsEvent::ThreadUpdated {
            server_id,
            channel_id,
            thread: sample_thread,
        })
        .unwrap();
        assert_eq!(updated_json["type"], "thread_updated");

        let deleted_json = serde_json::to_value(ServerWsEvent::ThreadDeleted {
            server_id,
            channel_id,
            thread_id,
            parent_message_id,
        })
        .unwrap();
        assert_eq!(deleted_json["type"], "thread_deleted");
        assert_eq!(
            deleted_json["parent_message_id"],
            parent_message_id.to_string()
        );

        let msg_created_json = serde_json::to_value(ServerWsEvent::ThreadMessageCreated {
            server_id,
            channel_id,
            thread_id,
            parent_message_id,
            message_count: 2,
            last_message_at: now,
            message: sample_msg.clone(),
        })
        .unwrap();
        assert_eq!(msg_created_json["type"], "thread_message_created");
        assert_eq!(msg_created_json["message_count"], 2);
        assert_eq!(msg_created_json["message"]["id"], message_id.to_string());

        let msg_updated_json = serde_json::to_value(ServerWsEvent::ThreadMessageUpdated {
            server_id,
            channel_id,
            thread_id,
            message: sample_msg,
        })
        .unwrap();
        assert_eq!(msg_updated_json["type"], "thread_message_updated");

        let msg_deleted_json = serde_json::to_value(ServerWsEvent::ThreadMessageDeleted {
            server_id,
            channel_id,
            thread_id,
            parent_message_id,
            message_id,
            message_count: 1,
        })
        .unwrap();
        assert_eq!(msg_deleted_json["type"], "thread_message_deleted");
        assert_eq!(msg_deleted_json["message_count"], 1);
    }
}
