use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    permissions::{has_permission, load_member_perm_context, perm},
    state::AppState,
};

pub struct AuditLogEntry<'a> {
    pub server_id: Uuid,
    pub actor_id: Option<Uuid>,
    pub action_type: &'a str,
    pub target_type: &'a str,
    pub target_id: Option<String>,
    pub target_name: Option<String>,
    pub reason: Option<String>,
    pub metadata: Value,
}

pub async fn record_audit_log(pool: &PgPool, entry: AuditLogEntry<'_>) {
    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO audit_logs (
            server_id,
            actor_id,
            action_type,
            target_type,
            target_id,
            target_name,
            reason,
            metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(entry.server_id)
    .bind(entry.actor_id)
    .bind(entry.action_type)
    .bind(entry.target_type)
    .bind(entry.target_id)
    .bind(entry.target_name)
    .bind(entry.reason)
    .bind(entry.metadata)
    .execute(pool)
    .await
    {
        tracing::warn!(
            error = %err,
            server_id = %entry.server_id,
            action_type = entry.action_type,
            "Không thể ghi nhật ký kiểm tra (audit log)"
        );
    }
}

#[derive(Debug, Deserialize)]
pub struct AuditLogsQuery {
    pub category: Option<String>,
    pub action_prefix: Option<String>,
    pub before: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AuditLogItem {
    pub id: Uuid,
    pub server_id: Uuid,
    pub actor_id: Option<Uuid>,
    pub actor_username: Option<String>,
    pub actor_display_name: String,
    pub actor_avatar_url: Option<String>,
    pub action_type: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub target_name: Option<String>,
    pub reason: Option<String>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct AuditLogsResponse {
    pub logs: Vec<AuditLogItem>,
    pub has_more: bool,
    pub next_before: Option<Uuid>,
}

pub async fn list_audit_logs(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(server_id): Path<Uuid>,
    Query(query): Query<AuditLogsQuery>,
) -> AppResult<Json<AuditLogsResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth.user_id).await?;
    if !ctx.is_owner()
        && !has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xem nhật ký kiểm tra của máy chủ này.".to_string(),
        ));
    }

    let limit = query.limit.unwrap_or(30).clamp(1, 50);
    let fetch_limit = limit + 1;

    let raw_action_prefix = query
        .action_prefix
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(str::to_lowercase);

    let category_key = query
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(str::to_lowercase);

    let (prefix1, prefix2, prefix3): (Option<String>, Option<String>, Option<String>) =
        if let Some(ref prefix) = raw_action_prefix {
            let pat = if prefix.contains('.') && !prefix.ends_with('.') {
                format!("{prefix}%")
            } else {
                format!("{}.%", prefix.trim_end_matches('.'))
            };
            (Some(pat), None, None)
        } else {
            match category_key.as_deref() {
                None => (None, None, None),
                Some("server") => (Some("server.%".to_string()), None, None),
                Some("channel") => (
                    Some("channel.%".to_string()),
                    Some("category.%".to_string()),
                    Some("thread.%".to_string()),
                ),
                Some("thread") => (Some("thread.%".to_string()), None, None),
                Some("event") => (Some("event.%".to_string()), None, None),
                Some("role") => (
                    Some("role.%".to_string()),
                    Some("role_menu.%".to_string()),
                    None,
                ),
                Some("role_menu") => (Some("role_menu.%".to_string()), None, None),
                Some("member") => (Some("member.%".to_string()), None, None),
                Some("resource") => (
                    Some("emoji.%".to_string()),
                    Some("sound.%".to_string()),
                    Some("server.emoji_%".to_string()),
                ),
                Some("invite") => (Some("invite.%".to_string()), None, None),
                Some(other) => {
                    let clean = other.trim_end_matches('.');
                    (Some(format!("{clean}.%")), None, None)
                }
            }
        };

    let exclude_server_emoji =
        raw_action_prefix.is_none() && category_key.as_deref() == Some("server");

    let (before_ts, before_id): (Option<DateTime<Utc>>, Option<Uuid>) =
        if let Some(raw_before) = query
            .before
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Ok(cursor_id) = Uuid::parse_str(raw_before) {
                let row: Option<(DateTime<Utc>, Uuid)> = sqlx::query_as(
                    "SELECT created_at, id FROM audit_logs WHERE server_id = $1 AND id = $2",
                )
                .bind(server_id)
                .bind(cursor_id)
                .fetch_optional(&state.pool)
                .await?;

                match row {
                    Some((ts, id)) => (Some(ts), Some(id)),
                    None => {
                        return Err(AppError::BadRequest(
                            "Con trỏ phân trang nhật ký không tồn tại.".to_string(),
                        ));
                    }
                }
            } else if let Ok(ts) = DateTime::parse_from_rfc3339(raw_before) {
                (Some(ts.with_timezone(&Utc)), None)
            } else {
                return Err(AppError::BadRequest(
                    "Tham số before không hợp lệ.".to_string(),
                ));
            }
        } else {
            (None, None)
        };

    let mut logs = sqlx::query_as::<_, AuditLogItem>(
        r#"
        SELECT
            a.id,
            a.server_id,
            a.actor_id,
            u.username AS actor_username,
            COALESCE(
                NULLIF(BTRIM(u.display_name), ''),
                u.username,
                'Người dùng đã xóa'
            ) AS actor_display_name,
            u.avatar_url AS actor_avatar_url,
            a.action_type,
            a.target_type,
            a.target_id,
            a.target_name,
            a.reason,
            a.metadata,
            a.created_at
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.server_id = $1
          AND (
              $2::TEXT IS NULL
              OR a.action_type LIKE $2
              OR ($3::TEXT IS NOT NULL AND a.action_type LIKE $3)
              OR ($7::TEXT IS NOT NULL AND a.action_type LIKE $7)
          )
          AND (NOT $8::BOOL OR a.action_type NOT LIKE 'server.emoji_%')
          AND (
              $4::TIMESTAMPTZ IS NULL
              OR (
                  $5::UUID IS NOT NULL
                  AND (a.created_at, a.id) < ($4, $5)
              )
              OR (
                  $5::UUID IS NULL
                  AND a.created_at < $4
              )
          )
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $6
        "#,
    )
    .bind(server_id)
    .bind(prefix1)
    .bind(prefix2)
    .bind(before_ts)
    .bind(before_id)
    .bind(fetch_limit)
    .bind(prefix3)
    .bind(exclude_server_emoji)
    .fetch_all(&state.pool)
    .await?;

    let has_more = logs.len() > limit as usize;
    if has_more {
        logs.truncate(limit as usize);
    }
    let next_before = if has_more {
        logs.last().map(|item| item.id)
    } else {
        None
    };

    Ok(Json(AuditLogsResponse {
        logs,
        has_more,
        next_before,
    }))
}
