use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        channel::Channel,
        message::{MessageResponse, MessageRow},
        role::ChannelPermissionOverwrite,
    },
    permissions::{
        compute_channel_permissions, has_permission, load_member_perm_context, perm,
    },
    routes::permissions::{hydrate_messages, MESSAGE_SELECT_SQL},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ServerMessageSearchQuery {
    pub q: Option<String>,
    pub channel_id: Option<Uuid>,
    pub author_id: Option<Uuid>,
    pub has: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchAuthorSummary {
    pub id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerMessageSearchItem {
    #[serde(flatten)]
    pub message: MessageResponse,
    pub channel_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessageSearchResponse<T> {
    pub total: i64,
    pub items: Vec<T>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchHasFilter {
    Image,
    File,
    Link,
}

pub fn normalize_search_query(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

pub fn parse_has_filter(raw: Option<&str>) -> AppResult<Option<SearchHasFilter>> {
    let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };

    match value.to_ascii_lowercase().as_str() {
        "image" => Ok(Some(SearchHasFilter::Image)),
        "file" => Ok(Some(SearchHasFilter::File)),
        "link" => Ok(Some(SearchHasFilter::Link)),
        _ => Err(AppError::BadRequest(
            "Giá trị bộ lọc 'has' chỉ chấp nhận 'image', 'file' hoặc 'link'.".to_string(),
        )),
    }
}

fn parse_rfc3339_utc_param(
    raw: Option<&str>,
    param_name: &str,
) -> AppResult<Option<DateTime<Utc>>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };

    DateTime::parse_from_rfc3339(trimmed)
        .map(|dt| Some(dt.with_timezone(&Utc)))
        .map_err(|_| {
            AppError::BadRequest(format!(
                "Tham số '{param_name}' phải đúng định dạng thời gian RFC3339 (ISO-8601)."
            ))
        })
}

pub type SearchDateRange = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

pub fn parse_search_date_range(
    raw_from: Option<&str>,
    raw_to: Option<&str>,
) -> AppResult<SearchDateRange> {
    let date_from = parse_rfc3339_utc_param(raw_from, "date_from")?;
    let date_to = parse_rfc3339_utc_param(raw_to, "date_to")?;

    if let (Some(from), Some(to)) = (date_from, date_to) {
        if from > to {
            return Err(AppError::BadRequest(
                "Khoảng thời gian không hợp lệ: 'date_from' không được lớn hơn 'date_to'."
                    .to_string(),
            ));
        }
    }

    Ok((date_from, date_to))
}

pub fn escape_ilike_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    format!("%{escaped}%")
}

fn push_server_search_where<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    target_channel_ids: &'a [Uuid],
    q_pattern: Option<&'a str>,
    author_id: Option<Uuid>,
    has_filter: Option<SearchHasFilter>,
    date_from: Option<DateTime<Utc>>,
    date_to: Option<DateTime<Utc>>,
) {
    qb.push(" WHERE m.channel_id = ANY(")
        .push_bind(target_channel_ids)
        .push(")");

    if let Some(pattern) = q_pattern {
        qb.push(" AND m.content ILIKE ")
            .push_bind(pattern)
            .push(r#" ESCAPE '\'"#);
    }

    if let Some(author_id) = author_id {
        qb.push(" AND m.author_id = ").push_bind(author_id);
    }

    if let Some(has) = has_filter {
        match has {
            SearchHasFilter::Link => {
                qb.push(" AND m.content ~* 'https?://'");
            }
            SearchHasFilter::File => {
                qb.push(
                    r#" AND EXISTS (
                        SELECT 1 FROM attachments a
                        WHERE a.message_id = m.id
                          AND a.url IS NOT NULL
                    )"#,
                );
            }
            SearchHasFilter::Image => {
                qb.push(
                    r#" AND EXISTS (
                        SELECT 1 FROM attachments a
                        WHERE a.message_id = m.id
                          AND (
                              a.content_type LIKE 'image/%'
                              OR a.url ~* '\.(png|jpe?g|webp|gif)(\?.*)?$'
                              OR a.filename ~* '\.(png|jpe?g|webp|gif)$'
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

pub async fn search_server_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Query(query): Query<ServerMessageSearchQuery>,
) -> AppResult<Json<MessageSearchResponse<ServerMessageSearchItem>>> {
    let q_text = normalize_search_query(query.q.as_deref());
    let has_filter = parse_has_filter(query.has.as_deref())?;
    let (date_from, date_to) =
        parse_search_date_range(query.date_from.as_deref(), query.date_to.as_deref())?;

    if q_text.is_none()
        && query.channel_id.is_none()
        && query.author_id.is_none()
        && has_filter.is_none()
        && date_from.is_none()
        && date_to.is_none()
    {
        return Err(AppError::BadRequest(
            "Vui lòng nhập từ khóa hoặc chọn ít nhất một bộ lọc tìm kiếm.".to_string(),
        ));
    }

    let perm_ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let (channels, overwrites) = tokio::try_join!(
        sqlx::query_as::<_, Channel>(
            r#"
            SELECT id, server_id, category_id, name, kind, topic, position, slowmode_seconds, created_at, updated_at
            FROM channels
            WHERE server_id = $1
            ORDER BY position ASC, created_at ASC
            "#,
        )
        .bind(server_id)
        .fetch_all(&state.pool),
        sqlx::query_as::<_, ChannelPermissionOverwrite>(
            r#"
            SELECT o.channel_id, o.role_id, o.allow_bits, o.deny_bits
            FROM channel_permission_overwrites o
            INNER JOIN channels c ON c.id = o.channel_id
            WHERE c.server_id = $1
            "#,
        )
        .bind(server_id)
        .fetch_all(&state.pool),
    )?;

    let mut overwrites_by_channel: HashMap<Uuid, Vec<ChannelPermissionOverwrite>> = HashMap::new();
    for ow in overwrites {
        overwrites_by_channel
            .entry(ow.channel_id)
            .or_default()
            .push(ow);
    }

    let mut channel_names: HashMap<Uuid, String> = HashMap::with_capacity(channels.len());
    let mut readable_channel_ids: Vec<Uuid> = Vec::with_capacity(channels.len());

    for ch in &channels {
        channel_names.insert(ch.id, ch.name.clone());
        let ch_overwrites = overwrites_by_channel
            .get(&ch.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ch_perms = compute_channel_permissions(
            perm_ctx.is_owner(),
            perm_ctx.base_permissions,
            perm_ctx.default_role_id,
            &perm_ctx.member_role_ids,
            ch_overwrites,
        );
        if has_permission(ch_perms, perm::VIEW_CHANNEL)
            && has_permission(ch_perms, perm::READ_MESSAGE_HISTORY)
        {
            readable_channel_ids.push(ch.id);
        }
    }

    let target_channel_ids: Vec<Uuid> = if let Some(target_channel_id) = query.channel_id {
        if !channel_names.contains_key(&target_channel_id) {
            return Err(AppError::NotFound(
                "Không tìm thấy kênh này trong máy chủ.".to_string(),
            ));
        }
        if !readable_channel_ids.contains(&target_channel_id) {
            return Ok(Json(MessageSearchResponse {
                total: 0,
                items: Vec::new(),
            }));
        }
        vec![target_channel_id]
    } else {
        readable_channel_ids
    };

    if target_channel_ids.is_empty() {
        return Ok(Json(MessageSearchResponse {
            total: 0,
            items: Vec::new(),
        }));
    }

    let limit = query.limit.unwrap_or(25).clamp(1, 50);
    let raw_offset = query.offset.unwrap_or(0);
    if !(0..=5000).contains(&raw_offset) {
        return Err(AppError::BadRequest(
            "Tham số phân trang offset không được vượt quá 5000.".to_string(),
        ));
    }
    let offset = raw_offset;
    let q_pattern = q_text.as_deref().map(escape_ilike_pattern);

    let mut count_qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM messages m");
    push_server_search_where(
        &mut count_qb,
        &target_channel_ids,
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

    let mut items_qb = QueryBuilder::<Postgres>::new(MESSAGE_SELECT_SQL);
    push_server_search_where(
        &mut items_qb,
        &target_channel_ids,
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
        .build_query_as::<MessageRow>()
        .fetch_all(&state.pool)
        .await?;

    let hydrated = hydrate_messages(&state.pool, server_id, rows, Some(auth_user.user_id)).await?;
    let items = hydrated
        .into_iter()
        .map(|message| {
            let channel_name = channel_names
                .get(&message.channel_id)
                .cloned()
                .unwrap_or_default();
            ServerMessageSearchItem {
                message,
                channel_name,
            }
        })
        .collect();

    Ok(Json(MessageSearchResponse { total, items }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn parse_search_date_range_accepts_valid_rfc3339_and_converts_to_utc() {
        let (from, to) = parse_search_date_range(
            Some("2026-10-04T17:00:00.000Z"),
            Some("2026-10-05T16:59:59.999Z"),
        )
        .expect("valid UTC RFC3339 range");

        assert_eq!(
            from,
            Some(Utc.with_ymd_and_hms(2026, 10, 4, 17, 0, 0).unwrap())
        );
        assert_eq!(to.unwrap().timestamp_millis(), 1_791_219_599_999);

        let (offset_from, only_to) =
            parse_search_date_range(Some(" 2026-10-05T00:00:00+07:00 "), Some("   "))
                .expect("offset RFC3339 + blank date_to");
        assert_eq!(
            offset_from,
            Some(Utc.with_ymd_and_hms(2026, 10, 4, 17, 0, 0).unwrap())
        );
        assert_eq!(only_to, None);

        let (empty_from, empty_to) = parse_search_date_range(None, Some("")).expect("empty range");
        assert_eq!(empty_from, None);
        assert_eq!(empty_to, None);

        let (eq_from, eq_to) = parse_search_date_range(
            Some("2026-10-05T12:00:00Z"),
            Some("2026-10-05T12:00:00Z"),
        )
        .expect("equal timestamps are valid");
        assert_eq!(eq_from, eq_to);
    }

    #[test]
    fn parse_search_date_range_rejects_malformed_rfc3339() {
        for bad in ["2026-10-05", "not-a-date", "2026/10/05T00:00:00Z", "2026-13-40T00:00:00Z"] {
            assert!(
                matches!(
                    parse_search_date_range(Some(bad), None),
                    Err(AppError::BadRequest(_))
                ),
                "expected 400 BadRequest for date_from={bad}"
            );
            assert!(
                matches!(
                    parse_search_date_range(None, Some(bad)),
                    Err(AppError::BadRequest(_))
                ),
                "expected 400 BadRequest for date_to={bad}"
            );
        }
    }

    #[test]
    fn parse_search_date_range_rejects_inverted_bounds() {
        let err = parse_search_date_range(
            Some("2026-10-05T17:00:00.000Z"),
            Some("2026-10-05T16:59:59.999Z"),
        );
        assert!(matches!(err, Err(AppError::BadRequest(_))));

        // Cross-timezone comparison: 2026-10-05T01:00:00+07:00 == 18:00Z > 17:00Z
        let tz_err = parse_search_date_range(
            Some("2026-10-05T01:00:00+07:00"),
            Some("2026-10-04T17:00:00Z"),
        );
        assert!(matches!(tz_err, Err(AppError::BadRequest(_))));
    }

    #[test]
    fn server_search_where_omits_ilike_when_query_is_empty() {
        let channels = [Uuid::nil()];
        let from = Utc.with_ymd_and_hms(2026, 10, 4, 17, 0, 0).unwrap();
        let to = Utc.with_ymd_and_hms(2026, 10, 5, 16, 59, 59).unwrap();

        let mut qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM messages m");
        push_server_search_where(&mut qb, &channels, None, None, None, Some(from), Some(to));
        let sql = qb.sql();

        assert!(!sql.contains("ILIKE"));
        assert!(sql.contains("m.created_at >="));
        assert!(sql.contains("m.created_at <="));
    }
}
