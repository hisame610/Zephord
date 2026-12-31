use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Deserializer};
use sqlx::PgPool;
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        event::{
            DeleteServerEventResponse, ServerEventResponse, ServerEventRsvpStatusResponse,
            ServerEventRsvpUser,
        },
        role::ChannelPermissionOverwrite,
    },
    permissions::{
        compute_channel_permissions, has_permission, load_member_perm_context, perm,
        MemberPermContext,
    },
    routes::{
        audit_logs::{record_audit_log, AuditLogEntry},
        permissions::{get_channel_viewer_ids, get_server_member_ids},
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

pub const MAX_EVENT_TITLE_CHARS: usize = 100;
pub const MAX_EVENT_DESCRIPTION_CHARS: usize = 1000;
pub const MAX_EVENT_LOCATION_CHARS: usize = 120;
pub const MAX_UPCOMING_EVENTS_PER_SERVER: i64 = 50;

const PAST_START_GRACE_MINUTES: i64 = 5;
const EVENT_MANAGE_RATE_MAX: u32 = 25;
const EVENT_MANAGE_RATE_WINDOW: Duration = Duration::from_secs(60);
const EVENT_RSVP_RATE_MAX: u32 = 40;
const EVENT_RSVP_RATE_WINDOW: Duration = Duration::from_secs(30);

const SERVER_EVENT_SELECT_SQL: &str = r#"
    SELECT
        e.id,
        e.server_id,
        e.channel_id,
        c.name AS channel_name,
        c.kind AS channel_kind,
        e.creator_id,
        u.username AS creator_username,
        u.display_name AS creator_display_name,
        sm.nickname AS creator_nickname,
        u.avatar_url AS creator_avatar_url,
        e.title,
        e.description,
        e.location,
        e.starts_at,
        e.ends_at,
        e.status,
        COALESCE(r_agg.rsvp_count, 0)::BIGINT AS rsvp_count,
        COALESCE(r_agg.user_rsvped, FALSE) AS user_rsvped,
        e.created_at,
        e.updated_at
    FROM server_events e
    LEFT JOIN channels c ON c.id = e.channel_id
    LEFT JOIN users u ON u.id = e.creator_id
    LEFT JOIN server_members sm ON sm.server_id = e.server_id AND sm.user_id = e.creator_id
    LEFT JOIN LATERAL (
        SELECT
            COUNT(*)::BIGINT AS rsvp_count,
            COALESCE(BOOL_OR(r.user_id = $2), FALSE) AS user_rsvped
        FROM server_event_rsvps r
        WHERE r.event_id = e.id
    ) r_agg ON TRUE
"#;

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct ListServerEventsQuery {
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListEventRsvpsQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateServerEventRequest {
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub channel_id: Option<Uuid>,
    #[serde(default)]
    pub location: Option<String>,
    pub starts_at: DateTime<Utc>,
    #[serde(default)]
    pub ends_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateServerEventRequest {
    pub title: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub description: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub channel_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub location: Option<Option<String>>,
    pub starts_at: Option<DateTime<Utc>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub ends_at: Option<Option<DateTime<Utc>>>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EventStatusFilter {
    Upcoming,
    Past,
    All,
}

#[derive(Debug, sqlx::FromRow)]
struct ExistingEventRow {
    id: Uuid,
    server_id: Uuid,
    channel_id: Option<Uuid>,
    title: String,
    description: Option<String>,
    location: Option<String>,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    status: String,
}

#[derive(Debug, sqlx::FromRow)]
struct ChannelLookupRow {
    server_id: Uuid,
    kind: String,
}

pub(crate) fn parse_event_status_filter(raw: Option<&str>) -> AppResult<EventStatusFilter> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(EventStatusFilter::Upcoming),
        Some(val) if val.eq_ignore_ascii_case("upcoming") => Ok(EventStatusFilter::Upcoming),
        Some(val) if val.eq_ignore_ascii_case("past") => Ok(EventStatusFilter::Past),
        Some(val) if val.eq_ignore_ascii_case("all") => Ok(EventStatusFilter::All),
        Some(_) => Err(AppError::BadRequest(
            "Tham số status không hợp lệ (chỉ chấp nhận upcoming, past hoặc all).".to_string(),
        )),
    }
}

pub(crate) fn validate_event_title(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_EVENT_TITLE_CHARS {
        return Err(AppError::BadRequest(
            "Tiêu đề sự kiện phải từ 1 đến 100 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Tiêu đề sự kiện không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_event_description(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_EVENT_DESCRIPTION_CHARS {
        return Err(AppError::BadRequest(
            "Mô tả sự kiện không được vượt quá 1000 ký tự.".to_string(),
        ));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
    {
        return Err(AppError::BadRequest(
            "Mô tả sự kiện chứa ký tự điều khiển không hợp lệ.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn validate_event_location(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_EVENT_LOCATION_CHARS {
        return Err(AppError::BadRequest(
            "Địa điểm sự kiện không được vượt quá 120 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Địa điểm sự kiện không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn validate_event_destination(
    channel_id: Option<Uuid>,
    location: Option<&str>,
) -> AppResult<()> {
    let has_location = location.is_some_and(|s| !s.trim().is_empty());
    if channel_id.is_none() && !has_location {
        return Err(AppError::BadRequest(
            "Sự kiện phải gắn với một kênh hoặc có địa điểm tổ chức.".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn validate_event_times(
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    is_create: bool,
) -> AppResult<()> {
    if is_create && starts_at < now - ChronoDuration::minutes(PAST_START_GRACE_MINUTES) {
        return Err(AppError::BadRequest(
            "Thời gian bắt đầu sự kiện không được nằm trong quá khứ.".to_string(),
        ));
    }
    if let Some(ends) = ends_at {
        if ends <= starts_at {
            return Err(AppError::BadRequest(
                "Thời gian kết thúc phải lớn hơn thời gian bắt đầu sự kiện.".to_string(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_status_transition(current: &str, next: &str) -> AppResult<String> {
    let normalized = next.trim().to_ascii_lowercase();
    if !matches!(
        normalized.as_str(),
        "scheduled" | "active" | "completed" | "cancelled"
    ) {
        return Err(AppError::BadRequest(
            "Trạng thái sự kiện không hợp lệ.".to_string(),
        ));
    }

    if current == normalized {
        return Ok(normalized);
    }

    match (current, normalized.as_str()) {
        ("scheduled", "active" | "cancelled") => Ok(normalized),
        ("active", "completed" | "cancelled") => Ok(normalized),
        ("completed" | "cancelled", _) => Err(AppError::BadRequest(
            "Không thể khôi phục hoặc chuyển tiếp sự kiện đã kết thúc hoặc đã hủy.".to_string(),
        )),
        ("scheduled", "completed") => Err(AppError::BadRequest(
            "Sự kiện chưa bắt đầu không thể chuyển thẳng sang trạng thái đã kết thúc.".to_string(),
        )),
        _ => Err(AppError::BadRequest(
            "Chuyển đổi trạng thái sự kiện không hợp lệ.".to_string(),
        )),
    }
}

pub(crate) fn ensure_event_rsvp_open(status: &str) -> AppResult<()> {
    if status == "completed" || status == "cancelled" {
        return Err(AppError::BadRequest(
            "Không thể đăng ký hoặc hủy tham gia khi sự kiện đã kết thúc hoặc đã hủy.".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn can_manage_events(ctx: &MemberPermContext) -> bool {
    if ctx.is_owner() {
        return true;
    }
    if ctx.is_timed_out() {
        return false;
    }
    has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_SERVER)
        || has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
}

fn ensure_can_manage_events(ctx: &MemberPermContext) -> AppResult<()> {
    if can_manage_events(ctx) {
        return Ok(());
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }
    Err(AppError::Forbidden(
        "Bạn không có quyền quản lý sự kiện của máy chủ này.".to_string(),
    ))
}

async fn has_view_channel_with_ctx(
    pool: &PgPool,
    ctx: &MemberPermContext,
    channel_id: Uuid,
) -> AppResult<bool> {
    if ctx.is_owner() || has_permission(ctx.base_permissions, perm::ADMINISTRATOR) {
        return Ok(true);
    }

    let overwrites = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        SELECT channel_id, role_id, allow_bits, deny_bits
        FROM channel_permission_overwrites
        WHERE channel_id = $1
        "#,
    )
    .bind(channel_id)
    .fetch_all(pool)
    .await?;

    let ch_perms = compute_channel_permissions(
        ctx.is_owner(),
        ctx.base_permissions,
        ctx.default_role_id,
        &ctx.member_role_ids,
        &overwrites,
    );
    Ok(has_permission(ch_perms, perm::VIEW_CHANNEL))
}

async fn verify_target_channel_for_event(
    pool: &PgPool,
    server_id: Uuid,
    channel_id: Uuid,
    ctx: &MemberPermContext,
) -> AppResult<()> {
    let channel_opt = sqlx::query_as::<_, ChannelLookupRow>(
        "SELECT server_id, kind FROM channels WHERE id = $1",
    )
    .bind(channel_id)
    .fetch_optional(pool)
    .await?;

    let Some(channel) = channel_opt else {
        let is_category = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM channel_categories WHERE id = $1 AND server_id = $2)",
        )
        .bind(channel_id)
        .bind(server_id)
        .fetch_one(pool)
        .await?;

        if is_category {
            return Err(AppError::BadRequest(
                "Sự kiện chỉ có thể gắn với kênh thoại hoặc kênh văn bản, không hỗ trợ danh mục kênh."
                    .to_string(),
            ));
        }

        return Err(AppError::NotFound(
            "Không tìm thấy kênh thuộc máy chủ này.".to_string(),
        ));
    };

    if channel.server_id != server_id {
        return Err(AppError::NotFound(
            "Không tìm thấy kênh thuộc máy chủ này.".to_string(),
        ));
    }

    if channel.kind != "voice" && channel.kind != "text" {
        return Err(AppError::BadRequest(
            "Sự kiện chỉ có thể gắn với kênh thoại hoặc kênh văn bản.".to_string(),
        ));
    }

    if !has_view_channel_with_ctx(pool, ctx, channel_id).await? {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xem kênh được chọn.".to_string(),
        ));
    }

    Ok(())
}

async fn ensure_can_view_event(
    pool: &PgPool,
    ctx: &MemberPermContext,
    channel_id: Option<Uuid>,
) -> AppResult<()> {
    if let Some(ch_id) = channel_id {
        if !has_view_channel_with_ctx(pool, ctx, ch_id).await? {
            return Err(AppError::Forbidden(
                "Bạn không có quyền xem sự kiện thuộc kênh riêng tư này.".to_string(),
            ));
        }
    }
    Ok(())
}

async fn load_viewable_server_channel_ids(
    pool: &PgPool,
    server_id: Uuid,
    ctx: &MemberPermContext,
) -> AppResult<HashSet<Uuid>> {
    let channel_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM channels WHERE server_id = $1",
    )
    .bind(server_id)
    .fetch_all(pool)
    .await?;

    if channel_ids.is_empty() {
        return Ok(HashSet::new());
    }

    if ctx.is_owner() || has_permission(ctx.base_permissions, perm::ADMINISTRATOR) {
        return Ok(channel_ids.into_iter().collect());
    }

    let overwrites = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        SELECT cpo.channel_id, cpo.role_id, cpo.allow_bits, cpo.deny_bits
        FROM channel_permission_overwrites cpo
        INNER JOIN channels c ON c.id = cpo.channel_id
        WHERE c.server_id = $1
        "#,
    )
    .bind(server_id)
    .fetch_all(pool)
    .await?;

    let mut overwrites_by_channel: std::collections::HashMap<
        Uuid,
        Vec<ChannelPermissionOverwrite>,
    > = std::collections::HashMap::new();
    for ow in overwrites {
        overwrites_by_channel
            .entry(ow.channel_id)
            .or_default()
            .push(ow);
    }

    let mut viewable = HashSet::with_capacity(channel_ids.len());
    for ch_id in channel_ids {
        let ch_overwrites = overwrites_by_channel
            .get(&ch_id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ch_perms = compute_channel_permissions(
            ctx.is_owner(),
            ctx.base_permissions,
            ctx.default_role_id,
            &ctx.member_role_ids,
            ch_overwrites,
        );
        if has_permission(ch_perms, perm::VIEW_CHANNEL) {
            viewable.insert(ch_id);
        }
    }

    Ok(viewable)
}

async fn resolve_event_viewer_ids(
    pool: &PgPool,
    server_id: Uuid,
    channel_id: Option<Uuid>,
) -> AppResult<Vec<Uuid>> {
    match channel_id {
        Some(ch_id) => get_channel_viewer_ids(pool, server_id, ch_id).await,
        None => get_server_member_ids(pool, server_id).await,
    }
}

async fn fetch_single_event_response(
    pool: &PgPool,
    event_id: Uuid,
    viewer_user_id: Uuid,
) -> AppResult<ServerEventResponse> {
    let sql = format!("{SERVER_EVENT_SELECT_SQL} WHERE e.id = $1");
    sqlx::query_as::<_, ServerEventResponse>(&sql)
        .bind(event_id)
        .bind(viewer_user_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy sự kiện yêu cầu.".to_string()))
}

pub async fn list_server_events(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Query(query): Query<ListServerEventsQuery>,
) -> AppResult<Json<Vec<ServerEventResponse>>> {
    let status_filter = parse_event_status_filter(query.status.as_deref())?;
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    let viewable_channels =
        load_viewable_server_channel_ids(&state.pool, server_id, &ctx).await?;
    let viewable_vec: Vec<Uuid> = viewable_channels.iter().copied().collect();

    let suffix = match status_filter {
        EventStatusFilter::Upcoming => {
            r#"
            WHERE e.server_id = $1
              AND e.status IN ('scheduled', 'active')
              AND (e.channel_id IS NULL OR e.channel_id = ANY($3))
            ORDER BY
              CASE WHEN e.status = 'active' THEN 0 ELSE 1 END ASC,
              e.starts_at ASC,
              e.created_at ASC
            LIMIT 100
            "#
        }
        EventStatusFilter::Past => {
            r#"
            WHERE e.server_id = $1
              AND e.status IN ('completed', 'cancelled')
              AND (e.channel_id IS NULL OR e.channel_id = ANY($3))
            ORDER BY e.starts_at DESC, e.created_at DESC
            LIMIT 50
            "#
        }
        EventStatusFilter::All => {
            r#"
            WHERE e.server_id = $1
              AND (e.channel_id IS NULL OR e.channel_id = ANY($3))
            ORDER BY e.created_at DESC, e.starts_at DESC
            LIMIT 100
            "#
        }
    };

    let sql = format!("{SERVER_EVENT_SELECT_SQL} {suffix}");
    let mut events = sqlx::query_as::<_, ServerEventResponse>(&sql)
        .bind(server_id)
        .bind(auth_user.user_id)
        .bind(&viewable_vec)
        .fetch_all(&state.pool)
        .await?;

    // Defense-in-depth post-filter to guarantee 0 private channel leaks
    events.retain(|ev| {
        ev.channel_id
            .is_none_or(|ch_id| viewable_channels.contains(&ch_id))
    });

    Ok(Json(events))
}

pub async fn create_server_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<CreateServerEventRequest>,
) -> AppResult<(StatusCode, Json<ServerEventResponse>)> {
    let title = validate_event_title(&payload.title)?;
    let description = validate_event_description(payload.description.as_deref())?;
    let location = validate_event_location(payload.location.as_deref())?;
    validate_event_destination(payload.channel_id, location.as_deref())?;
    validate_event_times(payload.starts_at, payload.ends_at, Utc::now(), true)?;

    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_events(&ctx)?;

    if let Some(channel_id) = payload.channel_id {
        verify_target_channel_for_event(&state.pool, server_id, channel_id, &ctx).await?;
    }

    state.check_ip_rate_limit(
        &format!("event_manage:{}", auth_user.user_id),
        EVENT_MANAGE_RATE_MAX,
        EVENT_MANAGE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    // Serialize upcoming-event quota check per server
    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE")
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ.".to_string()))?;

    let upcoming_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COUNT(*)::BIGINT
        FROM server_events
        WHERE server_id = $1
          AND status IN ('scheduled', 'active')
        "#,
    )
    .bind(server_id)
    .fetch_one(&mut *tx)
    .await?;

    if upcoming_count >= MAX_UPCOMING_EVENTS_PER_SERVER {
        return Err(AppError::BadRequest(format!(
            "Máy chủ đã đạt giới hạn tối đa {MAX_UPCOMING_EVENTS_PER_SERVER} sự kiện sắp hoặc đang diễn ra."
        )));
    }

    let inserted_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO server_events (
            server_id,
            channel_id,
            creator_id,
            title,
            description,
            location,
            starts_at,
            ends_at,
            status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'scheduled')
        RETURNING id
        "#,
    )
    .bind(server_id)
    .bind(payload.channel_id)
    .bind(auth_user.user_id)
    .bind(&title)
    .bind(&description)
    .bind(&location)
    .bind(payload.starts_at)
    .bind(payload.ends_at)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    let event = fetch_single_event_response(&state.pool, inserted_id, auth_user.user_id).await?;

    let mut audit_meta = serde_json::Map::new();
    audit_meta.insert("title".to_string(), serde_json::Value::String(event.title.clone()));
    if let Some(ch_id) = event.channel_id {
        audit_meta.insert(
            "channel_id".to_string(),
            serde_json::Value::String(ch_id.to_string()),
        );
    }
    if let Some(ref loc) = event.location {
        audit_meta.insert("location".to_string(), serde_json::Value::String(loc.clone()));
    }
    audit_meta.insert(
        "starts_at".to_string(),
        serde_json::Value::String(event.starts_at.to_rfc3339()),
    );

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "event.create",
            target_type: "event",
            target_id: Some(event.id.to_string()),
            target_name: Some(event.title.clone()),
            reason: None,
            metadata: serde_json::Value::Object(audit_meta),
        },
    )
    .await;

    let viewer_ids = resolve_event_viewer_ids(&state.pool, server_id, event.channel_id).await?;
    if !viewer_ids.is_empty() {
        let mut ws_event_payload = event.clone();
        ws_event_payload.user_rsvped = false;
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ServerEventCreated {
                server_id,
                event: ws_event_payload,
            },
        );
    }

    Ok((StatusCode::CREATED, Json(event)))
}

pub async fn update_server_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, event_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateServerEventRequest>,
) -> AppResult<Json<ServerEventResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_events(&ctx)?;

    let existing = sqlx::query_as::<_, ExistingEventRow>(
        r#"
        SELECT
            id,
            server_id,
            channel_id,
            title,
            description,
            location,
            starts_at,
            ends_at,
            status
        FROM server_events
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(event_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy sự kiện yêu cầu.".to_string()))?;

    ensure_can_view_event(&state.pool, &ctx, existing.channel_id).await?;

    let next_title = match payload.title {
        Some(ref raw) => validate_event_title(raw)?,
        None => existing.title.clone(),
    };

    let next_description = match payload.description {
        Some(opt) => validate_event_description(opt.as_deref())?,
        None => existing.description.clone(),
    };

    let next_location = match payload.location {
        Some(opt) => validate_event_location(opt.as_deref())?,
        None => existing.location.clone(),
    };

    let next_channel_id = match payload.channel_id {
        Some(opt) => opt,
        None => existing.channel_id,
    };

    if next_channel_id != existing.channel_id {
        if let Some(ch_id) = next_channel_id {
            verify_target_channel_for_event(&state.pool, server_id, ch_id, &ctx).await?;
        }
    }

    validate_event_destination(next_channel_id, next_location.as_deref())?;

    let next_starts_at = payload.starts_at.unwrap_or(existing.starts_at);
    let next_ends_at = match payload.ends_at {
        Some(opt) => opt,
        None => existing.ends_at,
    };
    validate_event_times(next_starts_at, next_ends_at, Utc::now(), false)?;

    let next_status = match payload.status {
        Some(ref raw) => validate_status_transition(&existing.status, raw)?,
        None => existing.status.clone(),
    };

    state.check_ip_rate_limit(
        &format!("event_manage:{}", auth_user.user_id),
        EVENT_MANAGE_RATE_MAX,
        EVENT_MANAGE_RATE_WINDOW,
    )?;

    let changed = next_title != existing.title
        || next_description != existing.description
        || next_location != existing.location
        || next_channel_id != existing.channel_id
        || next_starts_at != existing.starts_at
        || next_ends_at != existing.ends_at
        || next_status != existing.status;

    if changed {
        sqlx::query(
            r#"
            UPDATE server_events
            SET
                channel_id = $3,
                title = $4,
                description = $5,
                location = $6,
                starts_at = $7,
                ends_at = $8,
                status = $9,
                updated_at = NOW()
            WHERE id = $1 AND server_id = $2
            "#,
        )
        .bind(existing.id)
        .bind(existing.server_id)
        .bind(next_channel_id)
        .bind(&next_title)
        .bind(&next_description)
        .bind(&next_location)
        .bind(next_starts_at)
        .bind(next_ends_at)
        .bind(&next_status)
        .execute(&state.pool)
        .await?;
    }

    let updated = fetch_single_event_response(&state.pool, event_id, auth_user.user_id).await?;

    if changed {
        let mut audit_meta = serde_json::Map::new();
        if existing.title != updated.title {
            audit_meta.insert(
                "old_title".to_string(),
                serde_json::Value::String(existing.title.clone()),
            );
            audit_meta.insert(
                "title".to_string(),
                serde_json::Value::String(updated.title.clone()),
            );
        }
        if existing.status != updated.status {
            audit_meta.insert(
                "old_status".to_string(),
                serde_json::Value::String(existing.status.clone()),
            );
            audit_meta.insert(
                "status".to_string(),
                serde_json::Value::String(updated.status.clone()),
            );
        }
        if existing.starts_at != updated.starts_at {
            audit_meta.insert(
                "starts_at".to_string(),
                serde_json::Value::String(updated.starts_at.to_rfc3339()),
            );
        }
        if existing.channel_id != updated.channel_id {
            audit_meta.insert(
                "channel_id".to_string(),
                updated
                    .channel_id
                    .map(|id| serde_json::Value::String(id.to_string()))
                    .unwrap_or(serde_json::Value::Null),
            );
        }
        if existing.location != updated.location {
            audit_meta.insert(
                "location".to_string(),
                updated
                    .location
                    .as_ref()
                    .map(|loc| serde_json::Value::String(loc.clone()))
                    .unwrap_or(serde_json::Value::Null),
            );
        }

        record_audit_log(
            &state.pool,
            AuditLogEntry {
                server_id,
                actor_id: Some(auth_user.user_id),
                action_type: "event.update",
                target_type: "event",
                target_id: Some(updated.id.to_string()),
                target_name: Some(updated.title.clone()),
                reason: None,
                metadata: serde_json::Value::Object(audit_meta),
            },
        )
        .await;

        let new_viewer_ids =
            resolve_event_viewer_ids(&state.pool, server_id, updated.channel_id).await?;

        if existing.channel_id != updated.channel_id {
            let old_viewer_ids =
                resolve_event_viewer_ids(&state.pool, server_id, existing.channel_id).await?;
            let new_set: HashSet<Uuid> = new_viewer_ids.iter().copied().collect();
            let lost_access_ids: Vec<Uuid> = old_viewer_ids
                .into_iter()
                .filter(|uid| !new_set.contains(uid))
                .collect();
            if !lost_access_ids.is_empty() {
                state.ws_hub.broadcast_to_users(
                    &lost_access_ids,
                    &ServerWsEvent::ServerEventDeleted {
                        server_id,
                        event_id: updated.id,
                    },
                );
            }
        }

        if !new_viewer_ids.is_empty() {
            let mut ws_event_payload = updated.clone();
            ws_event_payload.user_rsvped = false;
            state.ws_hub.broadcast_to_users(
                &new_viewer_ids,
                &ServerWsEvent::ServerEventUpdated {
                    server_id,
                    event: ws_event_payload,
                },
            );
        }
    }

    Ok(Json(updated))
}

pub async fn delete_server_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, event_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<DeleteServerEventResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_events(&ctx)?;

    let existing = sqlx::query_as::<_, ExistingEventRow>(
        r#"
        SELECT
            id,
            server_id,
            channel_id,
            title,
            description,
            location,
            starts_at,
            ends_at,
            status
        FROM server_events
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(event_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy sự kiện yêu cầu.".to_string()))?;

    ensure_can_view_event(&state.pool, &ctx, existing.channel_id).await?;

    state.check_ip_rate_limit(
        &format!("event_manage:{}", auth_user.user_id),
        EVENT_MANAGE_RATE_MAX,
        EVENT_MANAGE_RATE_WINDOW,
    )?;

    let viewer_ids =
        resolve_event_viewer_ids(&state.pool, server_id, existing.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ServerEventDeleted {
                server_id,
                event_id,
            },
        );
    }

    sqlx::query("DELETE FROM server_events WHERE id = $1 AND server_id = $2")
        .bind(event_id)
        .bind(server_id)
        .execute(&state.pool)
        .await?;

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "event.delete",
            target_type: "event",
            target_id: Some(event_id.to_string()),
            target_name: Some(existing.title.clone()),
            reason: None,
            metadata: serde_json::json!({
                "title": existing.title,
            }),
        },
    )
    .await;

    Ok(Json(DeleteServerEventResponse {
        deleted: true,
        id: event_id,
    }))
}

async fn set_event_rsvp(
    state: &AppState,
    auth_user: &AuthUser,
    server_id: Uuid,
    event_id: Uuid,
    rsvped: bool,
) -> AppResult<Json<ServerEventRsvpStatusResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let mut tx = state.pool.begin().await?;

    let event_row: Option<(Option<Uuid>, String)> = sqlx::query_as(
        r#"
        SELECT channel_id, status
        FROM server_events
        WHERE id = $1 AND server_id = $2
        FOR KEY SHARE
        "#,
    )
    .bind(event_id)
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?;

    let (channel_id, status) = event_row
        .ok_or_else(|| AppError::NotFound("Không tìm thấy sự kiện yêu cầu.".to_string()))?;

    ensure_can_view_event(&state.pool, &ctx, channel_id).await?;
    ensure_event_rsvp_open(&status)?;

    state.check_ip_rate_limit(
        &format!("event_rsvp:{}", auth_user.user_id),
        EVENT_RSVP_RATE_MAX,
        EVENT_RSVP_RATE_WINDOW,
    )?;

    if rsvped {
        sqlx::query(
            r#"
            INSERT INTO server_event_rsvps (event_id, user_id)
            VALUES ($1, $2)
            ON CONFLICT (event_id, user_id) DO NOTHING
            "#,
        )
        .bind(event_id)
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("DELETE FROM server_event_rsvps WHERE event_id = $1 AND user_id = $2")
            .bind(event_id)
            .bind(auth_user.user_id)
            .execute(&mut *tx)
            .await?;
    }

    let rsvp_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*)::BIGINT FROM server_event_rsvps WHERE event_id = $1",
    )
    .bind(event_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    let viewer_ids = resolve_event_viewer_ids(&state.pool, server_id, channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::ServerEventRsvpUpdated {
                server_id,
                event_id,
                user_id: auth_user.user_id,
                rsvped,
                rsvp_count,
            },
        );
    }

    Ok(Json(ServerEventRsvpStatusResponse {
        event_id,
        rsvp_count,
        user_rsvped: rsvped,
    }))
}

pub async fn rsvp_server_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, event_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ServerEventRsvpStatusResponse>> {
    set_event_rsvp(&state, &auth_user, server_id, event_id, true).await
}

pub async fn unrsvp_server_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, event_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ServerEventRsvpStatusResponse>> {
    set_event_rsvp(&state, &auth_user, server_id, event_id, false).await
}

pub async fn list_server_event_rsvps(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, event_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<ListEventRsvpsQuery>,
) -> AppResult<Json<Vec<ServerEventRsvpUser>>> {
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let channel_id = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT channel_id FROM server_events WHERE id = $1 AND server_id = $2",
    )
    .bind(event_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy sự kiện yêu cầu.".to_string()))?;

    ensure_can_view_event(&state.pool, &ctx, channel_id).await?;

    let users = sqlx::query_as::<_, ServerEventRsvpUser>(
        r#"
        SELECT
            r.user_id,
            u.username,
            u.display_name,
            sm.nickname,
            u.avatar_url,
            r.created_at
        FROM server_event_rsvps r
        INNER JOIN users u ON u.id = r.user_id
        LEFT JOIN server_members sm ON sm.server_id = $2 AND sm.user_id = r.user_id
        WHERE r.event_id = $1
        ORDER BY r.created_at ASC, r.user_id ASC
        LIMIT $3
        "#,
    )
    .bind(event_id)
    .bind(server_id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(users))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_member_ctx(
        is_owner: bool,
        base_permissions: i64,
        timed_out: bool,
    ) -> MemberPermContext {
        let user_id = Uuid::new_v4();
        let owner_id = if is_owner { user_id } else { Uuid::new_v4() };
        MemberPermContext {
            server_id: Uuid::new_v4(),
            user_id,
            owner_id,
            base_permissions,
            highest_position: 0,
            server_roles: Vec::new(),
            member_role_ids: Vec::new(),
            default_role_id: None,
            timeout_until: if timed_out {
                Some(Utc::now() + ChronoDuration::minutes(30))
            } else {
                None
            },
            server_muted: false,
            server_deafened: false,
        }
    }

    #[test]
    fn validate_event_title_handles_utf8_limits_and_control_chars() {
        assert!(validate_event_title("").is_err());
        assert!(validate_event_title("    \t   ").is_err());

        let exact_100_vi = "Đ".repeat(100);
        assert_eq!(validate_event_title(&exact_100_vi).unwrap(), exact_100_vi);

        let too_long_101_vi = "Đ".repeat(101);
        assert!(validate_event_title(&too_long_101_vi).is_err());

        assert_eq!(
            validate_event_title("  Giải đấu Zephord mùa Đông 🏆  ").unwrap(),
            "Giải đấu Zephord mùa Đông 🏆"
        );

        assert!(validate_event_title("Sự kiện\ncó xuống dòng").is_err());
        assert!(validate_event_title("Sự kiện\0null").is_err());
        assert!(validate_event_title("Sự kiện\tTab").is_err());
    }

    #[test]
    fn validate_event_description_and_location_enforce_utf8_and_control_rules() {
        assert_eq!(validate_event_description(None).unwrap(), None);
        assert_eq!(validate_event_description(Some("   \n  ")).unwrap(), None);

        let valid_desc = "Lịch thi đấu:\n- Vòng bảng 20h00\n- Chung kết 22h00";
        assert_eq!(
            validate_event_description(Some(valid_desc)).unwrap(),
            Some(valid_desc.to_string())
        );

        let desc_1000 = "Ấ".repeat(1000);
        assert!(validate_event_description(Some(&desc_1000)).is_ok());
        let desc_1001 = "Ấ".repeat(1001);
        assert!(validate_event_description(Some(&desc_1001)).is_err());
        assert!(validate_event_description(Some("Mô tả chứa\0null")).is_err());

        assert_eq!(validate_event_location(None).unwrap(), None);
        assert_eq!(validate_event_location(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_event_location(Some("  Phòng họp Discord Stage #1  ")).unwrap(),
            Some("Phòng họp Discord Stage #1".to_string())
        );

        let loc_120 = "Ở".repeat(120);
        assert!(validate_event_location(Some(&loc_120)).is_ok());
        let loc_121 = "Ở".repeat(121);
        assert!(validate_event_location(Some(&loc_121)).is_err());
        assert!(validate_event_location(Some("Địa điểm\n2 dòng")).is_err());
        assert!(validate_event_location(Some("Địa điểm\0null")).is_err());
    }

    #[test]
    fn validate_event_destination_requires_channel_or_location() {
        assert!(validate_event_destination(None, None).is_err());
        assert!(validate_event_destination(None, Some("   ")).is_err());
        assert!(validate_event_destination(Some(Uuid::new_v4()), None).is_ok());
        assert!(validate_event_destination(None, Some("Sân khấu chính")).is_ok());
        assert!(validate_event_destination(Some(Uuid::new_v4()), Some("Sân khấu chính")).is_ok());
    }

    #[test]
    fn validate_event_times_rejects_past_start_and_invalid_end_order() {
        let now = Utc::now();

        // Within 5-minute clock-skew grace on create -> allowed
        let slight_skew = now - ChronoDuration::minutes(4);
        assert!(validate_event_times(slight_skew, None, now, true).is_ok());

        // Older than 5 minutes on create -> rejected (400)
        let past_start = now - ChronoDuration::minutes(6);
        assert!(validate_event_times(past_start, None, now, true).is_err());

        // Existing event update does not reject historical starts_at when ends_at is valid
        assert!(validate_event_times(
            past_start,
            Some(past_start + ChronoDuration::hours(1)),
            now,
            false
        )
        .is_ok());

        // ends_at <= starts_at -> rejected
        let future_start = now + ChronoDuration::hours(2);
        assert!(validate_event_times(future_start, Some(future_start), now, true).is_err());
        assert!(validate_event_times(
            future_start,
            Some(future_start - ChronoDuration::minutes(1)),
            now,
            true
        )
        .is_err());
        assert!(validate_event_times(
            future_start,
            Some(future_start + ChronoDuration::hours(1)),
            now,
            true
        )
        .is_ok());
    }

    #[test]
    fn status_transition_matrix_and_rsvp_lock_rules() {
        // Allowed forward transitions
        assert_eq!(
            validate_status_transition("scheduled", "active").unwrap(),
            "active"
        );
        assert_eq!(
            validate_status_transition("scheduled", "cancelled").unwrap(),
            "cancelled"
        );
        assert_eq!(
            validate_status_transition("active", "completed").unwrap(),
            "completed"
        );
        assert_eq!(
            validate_status_transition("active", "cancelled").unwrap(),
            "cancelled"
        );

        // Idempotent same-state update
        assert_eq!(
            validate_status_transition("active", "active").unwrap(),
            "active"
        );

        // Forbidden transitions: skip active, reverse from active/completed/cancelled, unknown status
        assert!(validate_status_transition("scheduled", "completed").is_err());
        assert!(validate_status_transition("active", "scheduled").is_err());
        assert!(validate_status_transition("completed", "active").is_err());
        assert!(validate_status_transition("completed", "scheduled").is_err());
        assert!(validate_status_transition("completed", "cancelled").is_err());
        assert!(validate_status_transition("cancelled", "scheduled").is_err());
        assert!(validate_status_transition("cancelled", "active").is_err());
        assert!(validate_status_transition("cancelled", "completed").is_err());
        assert!(validate_status_transition("scheduled", "archived").is_err());

        // RSVP allowed only on scheduled/active, blocked on completed/cancelled
        assert!(ensure_event_rsvp_open("scheduled").is_ok());
        assert!(ensure_event_rsvp_open("active").is_ok());
        assert!(ensure_event_rsvp_open("completed").is_err());
        assert!(ensure_event_rsvp_open("cancelled").is_err());
    }

    #[test]
    fn rbac_can_manage_events_and_patch_double_option_deserialization() {
        // Owner can manage even if timeout_until is set
        assert!(can_manage_events(&sample_member_ctx(true, 0, true)));
        // Non-owner managers allowed when not timed out, blocked when timed out
        assert!(can_manage_events(&sample_member_ctx(
            false,
            perm::ADMINISTRATOR,
            false
        )));
        assert!(can_manage_events(&sample_member_ctx(
            false,
            perm::MANAGE_SERVER,
            false
        )));
        assert!(can_manage_events(&sample_member_ctx(
            false,
            perm::MANAGE_CHANNELS,
            false
        )));
        assert!(!can_manage_events(&sample_member_ctx(
            false,
            perm::MANAGE_CHANNELS,
            true
        )));
        // Regular member without event management permissions -> blocked
        assert!(!can_manage_events(&sample_member_ctx(
            false,
            perm::DEFAULT_EVERYONE,
            false
        )));

        // Double-option PATCH payload: omitted -> None, null -> Some(None), value -> Some(Some(v))
        let omitted: UpdateServerEventRequest =
            serde_json::from_str(r#"{"status":"active"}"#).unwrap();
        assert!(omitted.description.is_none());
        assert!(omitted.channel_id.is_none());
        assert!(omitted.location.is_none());
        assert!(omitted.ends_at.is_none());

        let cleared: UpdateServerEventRequest = serde_json::from_str(
            r#"{"description":null,"channel_id":null,"location":null,"ends_at":null}"#,
        )
        .unwrap();
        assert_eq!(cleared.description, Some(None));
        assert_eq!(cleared.channel_id, Some(None));
        assert_eq!(cleared.location, Some(None));
        assert_eq!(cleared.ends_at, Some(None));

        // Status query filter
        assert_eq!(
            parse_event_status_filter(None).unwrap(),
            EventStatusFilter::Upcoming
        );
        assert_eq!(
            parse_event_status_filter(Some("past")).unwrap(),
            EventStatusFilter::Past
        );
        assert_eq!(
            parse_event_status_filter(Some("ALL")).unwrap(),
            EventStatusFilter::All
        );
        assert!(parse_event_status_filter(Some("invalid")).is_err());
    }
}
