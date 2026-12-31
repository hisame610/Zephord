use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        message::{MessageResponse, MessageRow},
        poll::{
            is_poll_closed, PollOptionCount, PollOptionSummary, PollSummary, PollVoteResponse,
        },
    },
    permissions::{
        has_permission, highest_role_color, is_exempt_from_slowmode, load_channel_perm_context,
        perm,
    },
    routes::permissions::get_channel_viewer_ids,
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const MAX_POLL_QUESTION_CHARS: usize = 200;
const MIN_POLL_OPTIONS: usize = 2;
const MAX_POLL_OPTIONS: usize = 10;
const MAX_POLL_OPTION_CHARS: usize = 80;
const MIN_POLL_DURATION_HOURS: i64 = 1;
const MAX_POLL_DURATION_HOURS: i64 = 720;
const POLL_CREATE_RATE_MAX: u32 = 10;
const POLL_CREATE_RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug, Deserialize)]
pub struct CreatePollRequest {
    pub question: String,
    pub options: Vec<String>,
    #[serde(default)]
    pub allow_multiple: bool,
    #[serde(default)]
    pub duration_hours: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct VotePollRequest {
    pub option_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ValidatedPollInput {
    pub question: String,
    pub options: Vec<String>,
    pub allow_multiple: bool,
    pub expires_at: Option<DateTime<Utc>>,
}

pub(crate) fn validate_create_poll_input(
    payload: CreatePollRequest,
    now: DateTime<Utc>,
) -> AppResult<ValidatedPollInput> {
    let question = payload.question.trim().to_string();
    let q_chars = question.chars().count();
    if q_chars == 0 || q_chars > MAX_POLL_QUESTION_CHARS {
        return Err(AppError::BadRequest(
            "Câu hỏi bình chọn phải từ 1 đến 200 ký tự.".to_string(),
        ));
    }

    if !(MIN_POLL_OPTIONS..=MAX_POLL_OPTIONS).contains(&payload.options.len()) {
        return Err(AppError::BadRequest(
            "Bình chọn phải có từ 2 đến 10 lựa chọn.".to_string(),
        ));
    }

    let mut cleaned_options = Vec::with_capacity(payload.options.len());
    let mut seen_lower = HashSet::with_capacity(payload.options.len());
    for raw_opt in payload.options {
        let label = raw_opt.trim().to_string();
        let opt_chars = label.chars().count();
        if opt_chars == 0 || opt_chars > MAX_POLL_OPTION_CHARS {
            return Err(AppError::BadRequest(
                "Mỗi lựa chọn phải từ 1 đến 80 ký tự.".to_string(),
            ));
        }
        if !seen_lower.insert(label.to_lowercase()) {
            return Err(AppError::BadRequest(
                "Các lựa chọn trong bình chọn không được trùng nhau.".to_string(),
            ));
        }
        cleaned_options.push(label);
    }

    let expires_at = match payload.duration_hours {
        None => None,
        Some(hours) => {
            if !(MIN_POLL_DURATION_HOURS..=MAX_POLL_DURATION_HOURS).contains(&hours) {
                return Err(AppError::BadRequest(
                    "Thời hạn bình chọn phải từ 1 đến 720 giờ (tối đa 30 ngày).".to_string(),
                ));
            }
            Some(now + ChronoDuration::hours(hours))
        }
    };

    Ok(ValidatedPollInput {
        question,
        options: cleaned_options,
        allow_multiple: payload.allow_multiple,
        expires_at,
    })
}

#[derive(Debug, sqlx::FromRow)]
struct InsertedPollMetaRow {
    id: Uuid,
    created_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct InsertedPollOptionRow {
    id: Uuid,
    label: String,
    position: i16,
}

#[derive(Debug, sqlx::FromRow)]
struct PollAccessLookupRow {
    channel_id: Uuid,
    creator_id: Option<Uuid>,
}

#[derive(Debug, sqlx::FromRow)]
struct LockedPollRow {
    message_id: Uuid,
    channel_id: Uuid,
    server_id: Uuid,
    allow_multiple: bool,
    expires_at: Option<DateTime<Utc>>,
    closed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, sqlx::FromRow)]
struct ClosedPollRow {
    message_id: Uuid,
    channel_id: Uuid,
    server_id: Uuid,
    closed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, sqlx::FromRow)]
struct OptionAggregateRow {
    id: Uuid,
    vote_count: i64,
    me_voted: bool,
}

async fn fetch_poll_option_counts_tx(
    tx: &mut Transaction<'_, Postgres>,
    poll_id: Uuid,
    user_id: Uuid,
) -> AppResult<(Vec<PollOptionCount>, i64, Vec<Uuid>)> {
    let rows = sqlx::query_as::<_, OptionAggregateRow>(
        r#"
        SELECT
            po.id,
            COUNT(pv.user_id)::bigint AS vote_count,
            COALESCE(BOOL_OR(pv.user_id = $2), FALSE) AS me_voted
        FROM poll_options po
        LEFT JOIN poll_votes pv ON pv.option_id = po.id
        WHERE po.poll_id = $1
        GROUP BY po.id, po.position
        ORDER BY po.position ASC
        "#,
    )
    .bind(poll_id)
    .bind(user_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut options = Vec::with_capacity(rows.len());
    let mut my_option_ids = Vec::new();
    let mut total_votes: i64 = 0;

    for row in rows {
        total_votes = total_votes.saturating_add(row.vote_count);
        if row.me_voted {
            my_option_ids.push(row.id);
        }
        options.push(PollOptionCount {
            id: row.id,
            vote_count: row.vote_count,
        });
    }

    Ok((options, total_votes, my_option_ids))
}

pub async fn create_poll(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(channel_id): Path<Uuid>,
    Json(payload): Json<CreatePollRequest>,
) -> AppResult<(StatusCode, Json<MessageResponse>)> {
    let now = Utc::now();
    let input = validate_create_poll_input(payload, now)?;

    let (channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, channel_id, auth_user.user_id).await?;
    if channel.kind != "text" {
        return Err(AppError::BadRequest(
            "Chỉ có thể tạo bình chọn trong kênh văn bản.".to_string(),
        ));
    }
    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || !has_permission(ch_perms, perm::SEND_MESSAGES)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền tạo bình chọn trong kênh này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;

    state.check_ip_rate_limit(
        &format!("poll_create:{}", auth_user.user_id),
        POLL_CREATE_RATE_MAX,
        POLL_CREATE_RATE_WINDOW,
    )?;

    if channel.slowmode_seconds > 0 && !is_exempt_from_slowmode(&ctx, ch_perms) {
        state.check_and_record_slowmode(channel.id, auth_user.user_id, channel.slowmode_seconds)?;
    }

    let positions: Vec<i16> = (0..input.options.len())
        .map(|idx| idx as i16)
        .collect();

    let mut tx = state.pool.begin().await?;

    let msg_row = sqlx::query_as::<_, MessageRow>(
        r#"
        WITH inserted AS (
            INSERT INTO messages (channel_id, author_id, content, message_type)
            VALUES ($1, $2, $3, 'poll')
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
            NULL::text AS reply_to_author_display_name,
            NULL::text AS reply_to_content,
            NULL::text AS reply_to_message_type
        FROM inserted m
        INNER JOIN users u ON u.id = m.author_id
        "#,
    )
    .bind(channel.id)
    .bind(auth_user.user_id)
    .bind(&input.question)
    .fetch_one(&mut *tx)
    .await?;

    let poll_meta = sqlx::query_as::<_, InsertedPollMetaRow>(
        r#"
        INSERT INTO polls (message_id, channel_id, server_id, creator_id, question, allow_multiple, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, created_at
        "#,
    )
    .bind(msg_row.id)
    .bind(channel.id)
    .bind(channel.server_id)
    .bind(auth_user.user_id)
    .bind(&input.question)
    .bind(input.allow_multiple)
    .bind(input.expires_at)
    .fetch_one(&mut *tx)
    .await?;

    let inserted_options = sqlx::query_as::<_, InsertedPollOptionRow>(
        r#"
        INSERT INTO poll_options (poll_id, label, position)
        SELECT $1, lbl, pos
        FROM UNNEST($2::text[], $3::smallint[]) AS t(lbl, pos)
        ORDER BY pos ASC
        RETURNING id, label, position
        "#,
    )
    .bind(poll_meta.id)
    .bind(&input.options)
    .bind(&positions)
    .fetch_all(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO channel_read_states (user_id, channel_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, channel_id)
        DO UPDATE SET last_read_at = NOW()
        "#,
    )
    .bind(auth_user.user_id)
    .bind(channel.id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let poll_summary = PollSummary {
        id: poll_meta.id,
        message_id: msg_row.id,
        channel_id: channel.id,
        server_id: channel.server_id,
        creator_id: Some(auth_user.user_id),
        question: input.question,
        allow_multiple: input.allow_multiple,
        expires_at: input.expires_at,
        closed_at: None,
        is_closed: false,
        total_votes: 0,
        options: inserted_options
            .into_iter()
            .map(|opt| PollOptionSummary {
                id: opt.id,
                label: opt.label,
                position: opt.position,
                vote_count: 0,
            })
            .collect(),
        my_option_ids: Vec::new(),
        created_at: poll_meta.created_at,
    };

    let role_color = highest_role_color(&ctx.server_roles, &ctx.member_role_ids);
    let message =
        msg_row.into_response(Vec::new(), Vec::new(), role_color, Some(poll_summary), None);

    let viewer_ids = get_channel_viewer_ids(&state.pool, channel.server_id, channel.id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::MessageCreated {
                server_id: channel.server_id,
                message: message.clone(),
                client_temp_id: None,
            },
        );
    }

    Ok((StatusCode::CREATED, Json(message)))
}

pub async fn vote_poll(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(poll_id): Path<Uuid>,
    Json(payload): Json<VotePollRequest>,
) -> AppResult<Json<PollVoteResponse>> {
    let access = sqlx::query_as::<_, PollAccessLookupRow>(
        "SELECT channel_id, creator_id FROM polls WHERE id = $1",
    )
    .bind(poll_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bình chọn yêu cầu.".to_string()))?;

    let (_channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, access.channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL)
        || !has_permission(ch_perms, perm::READ_MESSAGE_HISTORY)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền tham gia bình chọn trong kênh này.".to_string(),
        ));
    }
    ctx.ensure_not_timed_out()?;

    let mut tx = state.pool.begin().await?;

    let locked = sqlx::query_as::<_, LockedPollRow>(
        r#"
        SELECT message_id, channel_id, server_id, allow_multiple, expires_at, closed_at
        FROM polls
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(poll_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bình chọn yêu cầu.".to_string()))?;

    let now = Utc::now();
    if is_poll_closed(locked.closed_at, locked.expires_at, now) {
        return Err(AppError::Conflict(
            "Bình chọn này đã kết thúc, không thể bỏ phiếu thêm.".to_string(),
        ));
    }

    let option_belongs = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM poll_options WHERE id = $1 AND poll_id = $2)",
    )
    .bind(payload.option_id)
    .bind(poll_id)
    .fetch_one(&mut *tx)
    .await?;

    if !option_belongs {
        return Err(AppError::BadRequest(
            "Lựa chọn không hợp lệ hoặc không thuộc bình chọn này.".to_string(),
        ));
    }

    if locked.allow_multiple {
        sqlx::query(
            r#"
            WITH deleted AS (
                DELETE FROM poll_votes
                WHERE poll_id = $1 AND option_id = $2 AND user_id = $3
                RETURNING option_id
            )
            INSERT INTO poll_votes (poll_id, option_id, user_id)
            SELECT $1, $2, $3
            WHERE NOT EXISTS (SELECT 1 FROM deleted)
            ON CONFLICT (option_id, user_id) DO NOTHING
            "#,
        )
        .bind(poll_id)
        .bind(payload.option_id)
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;
    } else {
        let already_selected = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM poll_votes WHERE poll_id = $1 AND option_id = $2 AND user_id = $3)",
        )
        .bind(poll_id)
        .bind(payload.option_id)
        .bind(auth_user.user_id)
        .fetch_one(&mut *tx)
        .await?;

        sqlx::query("DELETE FROM poll_votes WHERE poll_id = $1 AND user_id = $2")
            .bind(poll_id)
            .bind(auth_user.user_id)
            .execute(&mut *tx)
            .await?;

        if !already_selected {
            sqlx::query(
                r#"
                INSERT INTO poll_votes (poll_id, option_id, user_id)
                VALUES ($1, $2, $3)
                ON CONFLICT (option_id, user_id) DO NOTHING
                "#,
            )
            .bind(poll_id)
            .bind(payload.option_id)
            .bind(auth_user.user_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    let (options, total_votes, my_option_ids) =
        fetch_poll_option_counts_tx(&mut tx, poll_id, auth_user.user_id).await?;

    tx.commit().await?;

    let is_closed = is_poll_closed(locked.closed_at, locked.expires_at, Utc::now());

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, locked.server_id, locked.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::PollUpdated {
                server_id: locked.server_id,
                channel_id: locked.channel_id,
                message_id: locked.message_id,
                poll_id,
                total_votes,
                closed_at: locked.closed_at,
                is_closed,
                options: options.clone(),
            },
        );
    }

    Ok(Json(PollVoteResponse {
        poll_id,
        channel_id: locked.channel_id,
        message_id: locked.message_id,
        total_votes,
        options,
        my_option_ids,
        closed_at: locked.closed_at,
        is_closed,
    }))
}

pub async fn close_poll(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(poll_id): Path<Uuid>,
) -> AppResult<Json<PollVoteResponse>> {
    let access = sqlx::query_as::<_, PollAccessLookupRow>(
        "SELECT channel_id, creator_id FROM polls WHERE id = $1",
    )
    .bind(poll_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bình chọn yêu cầu.".to_string()))?;

    let (_channel, ctx, ch_perms) =
        load_channel_perm_context(&state.pool, access.channel_id, auth_user.user_id).await?;
    if !has_permission(ch_perms, perm::VIEW_CHANNEL) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let is_creator = access.creator_id == Some(auth_user.user_id);
    let can_manage = ctx.is_owner() || has_permission(ch_perms, perm::MANAGE_MESSAGES);
    if !is_creator && !can_manage {
        return Err(AppError::Forbidden(
            "Chỉ người tạo bình chọn hoặc quản trị viên mới có quyền đóng bình chọn này."
                .to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;

    let closed = sqlx::query_as::<_, ClosedPollRow>(
        r#"
        UPDATE polls
        SET closed_at = COALESCE(closed_at, NOW())
        WHERE id = $1
        RETURNING message_id, channel_id, server_id, closed_at
        "#,
    )
    .bind(poll_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bình chọn yêu cầu.".to_string()))?;

    let (options, total_votes, my_option_ids) =
        fetch_poll_option_counts_tx(&mut tx, poll_id, auth_user.user_id).await?;

    tx.commit().await?;

    let viewer_ids =
        get_channel_viewer_ids(&state.pool, closed.server_id, closed.channel_id).await?;
    if !viewer_ids.is_empty() {
        state.ws_hub.broadcast_to_users(
            &viewer_ids,
            &ServerWsEvent::PollUpdated {
                server_id: closed.server_id,
                channel_id: closed.channel_id,
                message_id: closed.message_id,
                poll_id,
                total_votes,
                closed_at: closed.closed_at,
                is_closed: true,
                options: options.clone(),
            },
        );
    }

    Ok(Json(PollVoteResponse {
        poll_id,
        channel_id: closed.channel_id,
        message_id: closed.message_id,
        total_votes,
        options,
        my_option_ids,
        closed_at: closed.closed_at,
        is_closed: true,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn sample_now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 29, 8, 0, 0).unwrap()
    }

    #[test]
    fn validate_poll_accepts_valid_utf8_trims_and_computes_expiry() {
        let now = sample_now();
        let exact_200_q = "Đ".repeat(200);
        let exact_80_opt = "Ă".repeat(80);

        let validated = validate_create_poll_input(
            CreatePollRequest {
                question: format!("  {exact_200_q}  "),
                options: vec![
                    format!("  {exact_80_opt} "),
                    "  Lựa chọn thứ hai 🎯  ".to_string(),
                ],
                allow_multiple: true,
                duration_hours: Some(24),
            },
            now,
        )
        .expect("valid UTF-8 poll");

        assert_eq!(validated.question.chars().count(), 200);
        assert_eq!(validated.options[0].chars().count(), 80);
        assert_eq!(validated.options[1], "Lựa chọn thứ hai 🎯");
        assert!(validated.allow_multiple);
        assert_eq!(validated.expires_at, Some(now + ChronoDuration::hours(24)));

        let no_expiry = validate_create_poll_input(
            CreatePollRequest {
                question: "Tối nay chơi gì?".to_string(),
                options: (1..=10).map(|i| format!("Game {i}")).collect(),
                allow_multiple: false,
                duration_hours: None,
            },
            now,
        )
        .expect("10 options without expiry");
        assert_eq!(no_expiry.options.len(), 10);
        assert_eq!(no_expiry.expires_at, None);
    }

    #[test]
    fn validate_poll_rejects_invalid_question_lengths() {
        let now = sample_now();
        for bad_q in ["   ".to_string(), "Đ".repeat(201)] {
            let err = validate_create_poll_input(
                CreatePollRequest {
                    question: bad_q,
                    options: vec!["Có".to_string(), "Không".to_string()],
                    allow_multiple: false,
                    duration_hours: None,
                },
                now,
            )
            .unwrap_err();
            assert!(matches!(err, AppError::BadRequest(_)));
        }
    }

    #[test]
    fn validate_poll_rejects_option_count_empty_long_and_duplicate_labels() {
        let now = sample_now();

        // < 2 options
        let one_opt = validate_create_poll_input(
            CreatePollRequest {
                question: "Câu hỏi?".to_string(),
                options: vec!["Chỉ một".to_string()],
                allow_multiple: false,
                duration_hours: None,
            },
            now,
        );
        assert!(matches!(one_opt, Err(AppError::BadRequest(_))));

        // > 10 options
        let eleven_opts = validate_create_poll_input(
            CreatePollRequest {
                question: "Câu hỏi?".to_string(),
                options: (1..=11).map(|i| format!("Opt {i}")).collect(),
                allow_multiple: false,
                duration_hours: None,
            },
            now,
        );
        assert!(matches!(eleven_opts, Err(AppError::BadRequest(_))));

        // Empty option after trim & > 80 UTF-8 chars
        for bad_opt in ["   ".to_string(), "Ư".repeat(81)] {
            let res = validate_create_poll_input(
                CreatePollRequest {
                    question: "Câu hỏi?".to_string(),
                    options: vec!["Hợp lệ".to_string(), bad_opt],
                    allow_multiple: false,
                    duration_hours: None,
                },
                now,
            );
            assert!(matches!(res, Err(AppError::BadRequest(_))));
        }

        // Duplicate labels (trimmed + Unicode case-insensitive)
        let dup = validate_create_poll_input(
            CreatePollRequest {
                question: "Ăn món gì?".to_string(),
                options: vec!["Phở Bò".to_string(), "  phở bò  ".to_string()],
                allow_multiple: false,
                duration_hours: None,
            },
            now,
        );
        assert!(matches!(dup, Err(AppError::BadRequest(_))));
    }

    #[test]
    fn validate_poll_enforces_duration_hours_bounds() {
        let now = sample_now();

        for valid_h in [1_i64, 720_i64] {
            let ok = validate_create_poll_input(
                CreatePollRequest {
                    question: "Hợp lệ?".to_string(),
                    options: vec!["A".to_string(), "B".to_string()],
                    allow_multiple: false,
                    duration_hours: Some(valid_h),
                },
                now,
            )
            .expect("boundary duration valid");
            assert_eq!(ok.expires_at, Some(now + ChronoDuration::hours(valid_h)));
        }

        for invalid_h in [-5_i64, 0, 721, 9999] {
            let err = validate_create_poll_input(
                CreatePollRequest {
                    question: "Sai hạn?".to_string(),
                    options: vec!["A".to_string(), "B".to_string()],
                    allow_multiple: false,
                    duration_hours: Some(invalid_h),
                },
                now,
            );
            assert!(
                matches!(err, Err(AppError::BadRequest(_))),
                "expected BadRequest for duration_hours={invalid_h}"
            );
        }
    }

    #[test]
    fn poll_updated_ws_payload_never_contains_my_option_ids_or_voter_ids() {
        let ev = ServerWsEvent::PollUpdated {
            server_id: Uuid::nil(),
            channel_id: Uuid::nil(),
            message_id: Uuid::nil(),
            poll_id: Uuid::nil(),
            total_votes: 3,
            closed_at: None,
            is_closed: false,
            options: vec![
                PollOptionCount {
                    id: Uuid::nil(),
                    vote_count: 2,
                },
                PollOptionCount {
                    id: Uuid::nil(),
                    vote_count: 1,
                },
            ],
        };
        let json = serde_json::to_value(&ev).expect("serialize poll_updated");
        assert_eq!(json["type"], "poll_updated");
        assert!(json.get("my_option_ids").is_none());
        assert!(json.get("user_id").is_none());
        assert!(json.get("user_ids").is_none());
    }
}
