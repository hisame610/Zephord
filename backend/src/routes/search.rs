use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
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

impl SearchHasFilter {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::File => "file",
            Self::Link => "link",
        }
    }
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

pub async fn search_server_messages(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Query(query): Query<ServerMessageSearchQuery>,
) -> AppResult<Json<MessageSearchResponse<ServerMessageSearchItem>>> {
    let q_text = normalize_search_query(query.q.as_deref());
    let has_filter = parse_has_filter(query.has.as_deref())?;

    if q_text.is_none()
        && query.channel_id.is_none()
        && query.author_id.is_none()
        && has_filter.is_none()
    {
        return Err(AppError::BadRequest(
            "Vui lòng nhập từ khóa hoặc chọn ít nhất một bộ lọc tìm kiếm.".to_string(),
        ));
    }

    let perm_ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let (channels, overwrites) = tokio::try_join!(
        sqlx::query_as::<_, Channel>(
            r#"
            SELECT id, server_id, category_id, name, kind, topic, position, created_at, updated_at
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
    let has_str = has_filter.map(SearchHasFilter::as_str);

    const WHERE_SQL: &str = r#"
        WHERE m.channel_id = ANY($1)
          AND ($2::text IS NULL OR m.content ILIKE $2 ESCAPE '\')
          AND ($3::uuid IS NULL OR m.author_id = $3)
          AND (
              $4::text IS NULL
              OR ($4 = 'link' AND m.content ~* 'https?://')
              OR ($4 = 'file' AND EXISTS (
                  SELECT 1 FROM attachments a
                  WHERE a.message_id = m.id
                    AND a.url IS NOT NULL
              ))
              OR ($4 = 'image' AND EXISTS (
                  SELECT 1 FROM attachments a
                  WHERE a.message_id = m.id
                    AND (
                        a.content_type LIKE 'image/%'
                        OR a.url ~* '\.(png|jpe?g|webp|gif)(\?.*)?$'
                        OR a.filename ~* '\.(png|jpe?g|webp|gif)$'
                    )
              ))
          )
    "#;

    let count_sql = format!("SELECT COUNT(*) FROM messages m {WHERE_SQL}");
    let total = sqlx::query_scalar::<_, i64>(&count_sql)
        .bind(&target_channel_ids)
        .bind(q_pattern.as_deref())
        .bind(query.author_id)
        .bind(has_str)
        .fetch_one(&state.pool)
        .await?;

    if total == 0 {
        return Ok(Json(MessageSearchResponse {
            total: 0,
            items: Vec::new(),
        }));
    }

    let items_sql = format!(
        r#"
        {MESSAGE_SELECT_SQL}
        {WHERE_SQL}
        ORDER BY m.created_at DESC
        LIMIT $5
        OFFSET $6
        "#
    );

    let rows = sqlx::query_as::<_, MessageRow>(&items_sql)
        .bind(&target_channel_ids)
        .bind(q_pattern.as_deref())
        .bind(query.author_id)
        .bind(has_str)
        .bind(limit)
        .bind(offset)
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
