use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Deserializer};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        invite::{Invite, InviteResponse, ServerInviteDetailResponse},
        server::ServerWithChannels,
    },
    permissions::{build_member_response, has_permission, load_member_perm_context, perm},
    routes::{permissions::get_server_member_ids, servers::load_server_with_channels},
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const PERMANENT_THRESHOLD_SECS: i64 = 100 * 3600;

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize, Default)]
pub struct CreateInviteRequest {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub max_uses: Option<Option<i32>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub expires_in_hours: Option<Option<f64>>,
    #[serde(default)]
    pub force_new: bool,
}

fn generate_invite_code(length: usize) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut bytes = vec![0u8; length];
    OsRng.fill_bytes(&mut bytes);
    bytes
        .into_iter()
        .map(|b| ALPHABET[(b as usize) % ALPHABET.len()] as char)
        .collect()
}

fn resolve_invite_max_uses(raw: Option<Option<i32>>) -> AppResult<Option<i32>> {
    match raw {
        None | Some(None) => Ok(None),
        Some(Some(0)) => Ok(None),
        Some(Some(n)) if (1..=1000).contains(&n) => Ok(Some(n)),
        Some(Some(_)) => Err(AppError::BadRequest(
            "Số lượt dùng tối đa không hợp lệ (chỉ chấp nhận từ 1 đến 1000 hoặc không giới hạn)."
                .to_string(),
        )),
    }
}

fn resolve_invite_expires_at(
    raw: Option<Option<f64>>,
    can_create_permanent: bool,
    now: DateTime<Utc>,
) -> AppResult<Option<DateTime<Utc>>> {
    match raw {
        None => Ok(Some(now + Duration::hours(24))),
        Some(None) => {
            if can_create_permanent {
                Ok(None)
            } else {
                Ok(Some(now + Duration::hours(24)))
            }
        }
        Some(Some(hours)) => {
            if !hours.is_finite() || hours < 0.0 {
                return Err(AppError::BadRequest(
                    "Thời hạn mã mời không hợp lệ.".to_string(),
                ));
            }
            let approx = |target: f64| (hours - target).abs() < 1e-4;
            if approx(0.0) {
                if can_create_permanent {
                    Ok(None)
                } else {
                    Ok(Some(now + Duration::hours(24)))
                }
            } else if approx(0.5) {
                Ok(Some(now + Duration::minutes(30)))
            } else if approx(1.0) {
                Ok(Some(now + Duration::hours(1)))
            } else if approx(6.0) {
                Ok(Some(now + Duration::hours(6)))
            } else if approx(24.0) {
                Ok(Some(now + Duration::hours(24)))
            } else if approx(168.0) {
                Ok(Some(now + Duration::hours(168)))
            } else {
                Err(AppError::BadRequest(
                    "Thời hạn mã mời không hợp lệ (hỗ trợ 30 phút, 1 giờ, 6 giờ, 24 giờ, 7 ngày hoặc vĩnh viễn)."
                        .to_string(),
                ))
            }
        }
    }
}

async fn insert_unique_invite(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    server_id: Uuid,
    creator_id: Uuid,
    max_uses: Option<i32>,
    expires_at: Option<DateTime<Utc>>,
) -> AppResult<Invite> {
    for _ in 0..6 {
        let code = generate_invite_code(8);
        let inserted = sqlx::query_as::<_, Invite>(
            r#"
            INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (code) DO NOTHING
            RETURNING code, server_id, creator_id, max_uses, uses, expires_at, created_at
            "#,
        )
        .bind(&code)
        .bind(server_id)
        .bind(creator_id)
        .bind(max_uses)
        .bind(expires_at)
        .fetch_optional(&mut **tx)
        .await?;

        if let Some(invite) = inserted {
            return Ok(invite);
        }
    }

    Err(AppError::Conflict(
        "Không thể sinh mã mời mới, vui lòng thử lại.".to_string(),
    ))
}

pub async fn create_or_get_invite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    payload: Option<Json<CreateInviteRequest>>,
) -> AppResult<Json<InviteResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_base_perm(
        perm::CREATE_INVITE,
        "Bạn không có quyền xem hoặc tạo mã mời cho máy chủ này.",
    )?;
    ctx.ensure_not_timed_out()?;

    let req = payload.map(|Json(p)| p).unwrap_or_default();
    let has_custom_options =
        req.force_new || req.max_uses.is_some() || req.expires_in_hours.is_some();

    let mut tx = state.pool.begin().await?;

    let server_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
        "SELECT created_at FROM servers WHERE id = $1 FOR UPDATE",
    )
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ yêu cầu.".to_string()))?;

    let now = Utc::now();
    let elapsed_secs = (now - server_created_at).num_seconds().max(0);
    let server_permanent_eligible = elapsed_secs >= PERMANENT_THRESHOLD_SECS;
    let hours_until_permanent = if server_permanent_eligible {
        0
    } else {
        ((PERMANENT_THRESHOLD_SECS - elapsed_secs + 3599) / 3600).max(1)
    };

    let can_create_permanent = ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::MANAGE_SERVER)
        || server_permanent_eligible;

    sqlx::query(
        r#"
        DELETE FROM invites
        WHERE server_id = $1
          AND (
              (expires_at IS NOT NULL AND expires_at <= NOW())
              OR (max_uses IS NOT NULL AND uses >= max_uses)
          )
        "#,
    )
    .bind(server_id)
    .execute(&mut *tx)
    .await?;

    if has_custom_options {
        let active_count = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COUNT(*)
            FROM invites
            WHERE server_id = $1
              AND (expires_at IS NULL OR expires_at > NOW())
              AND (max_uses IS NULL OR uses < max_uses)
            "#,
        )
        .bind(server_id)
        .fetch_one(&mut *tx)
        .await?;

        if active_count >= 25 {
            return Err(AppError::BadRequest(
                "Máy chủ đã đạt giới hạn tối đa 25 mã mời đang còn hạn. Vui lòng thu hồi bớt mã mời cũ trước khi tạo mới."
                    .to_string(),
            ));
        }

        let max_uses = resolve_invite_max_uses(req.max_uses)?;
        let expires_at =
            resolve_invite_expires_at(req.expires_in_hours, can_create_permanent, now)?;

        let created = insert_unique_invite(
            &mut tx,
            server_id,
            auth_user.user_id,
            max_uses,
            expires_at,
        )
        .await?;

        tx.commit().await?;
        return Ok(Json(InviteResponse::from_invite(
            created,
            hours_until_permanent,
        )));
    }

    if server_permanent_eligible {
        let existing_permanent = sqlx::query_as::<_, Invite>(
            r#"
            SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
            FROM invites
            WHERE server_id = $1
              AND expires_at IS NULL
              AND max_uses IS NULL
            ORDER BY created_at ASC
            LIMIT 1
            "#,
        )
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?;

        if let Some(invite) = existing_permanent {
            tx.commit().await?;
            return Ok(Json(InviteResponse::from_invite(invite, 0)));
        }

        let permanent_invite =
            insert_unique_invite(&mut tx, server_id, auth_user.user_id, None, None).await?;

        tx.commit().await?;
        return Ok(Json(InviteResponse::from_invite(permanent_invite, 0)));
    }

    let active_invite = sqlx::query_as::<_, Invite>(
        r#"
        SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
        FROM invites
        WHERE server_id = $1
          AND (expires_at IS NULL OR expires_at > NOW())
          AND (max_uses IS NULL OR uses < max_uses)
        ORDER BY expires_at DESC NULLS FIRST, created_at DESC
        LIMIT 1
        "#,
    )
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?;

    if let Some(invite) = active_invite {
        tx.commit().await?;
        return Ok(Json(InviteResponse::from_invite(
            invite,
            hours_until_permanent,
        )));
    }

    let expires_at = Some(now + Duration::hours(24));
    let created =
        insert_unique_invite(&mut tx, server_id, auth_user.user_id, None, expires_at).await?;

    tx.commit().await?;
    Ok(Json(InviteResponse::from_invite(
        created,
        hours_until_permanent,
    )))
}

pub async fn list_server_invites(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ServerInviteDetailResponse>>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền quản lý mã mời của máy chủ này.".to_string(),
        ));
    }

    let invites = sqlx::query_as::<_, ServerInviteDetailResponse>(
        r#"
        SELECT
            i.code,
            i.server_id,
            i.creator_id,
            u.username AS creator_username,
            u.display_name AS creator_display_name,
            u.avatar_url AS creator_avatar_url,
            i.max_uses,
            i.uses,
            i.expires_at,
            i.created_at,
            (i.expires_at IS NULL) AS is_permanent
        FROM invites i
        INNER JOIN users u ON u.id = i.creator_id
        WHERE i.server_id = $1
          AND (i.expires_at IS NULL OR i.expires_at > NOW())
          AND (i.max_uses IS NULL OR i.uses < i.max_uses)
        ORDER BY i.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(invites))
}

pub async fn revoke_server_invite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, code)): Path<(Uuid, String)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thu hồi mã mời của máy chủ này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let clean_code = code.trim();
    if clean_code.is_empty() {
        return Err(AppError::BadRequest("Mã mời không hợp lệ.".to_string()));
    }

    let deleted = sqlx::query("DELETE FROM invites WHERE server_id = $1 AND code = $2")
        .bind(server_id)
        .bind(clean_code)
        .execute(&state.pool)
        .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy mã mời cần thu hồi.".to_string(),
        ));
    }

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "invite.revoke",
            target_type: "invite",
            target_id: Some(clean_code.to_string()),
            target_name: Some(clean_code.to_string()),
            reason: None,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "deleted": true,
        "code": clean_code,
    })))
}

pub async fn join_invite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(code): Path<String>,
) -> AppResult<Json<ServerWithChannels>> {
    let code = code.trim().to_string();
    if code.is_empty() {
        return Err(AppError::BadRequest("Vui lòng nhập mã mời.".to_string()));
    }

    let mut tx = state.pool.begin().await?;

    let invite = sqlx::query_as::<_, Invite>(
        r#"
        SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
        FROM invites
        WHERE code = $1
        FOR UPDATE
        "#,
    )
    .bind(&code)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Mã mời không hợp lệ hoặc đã hết hạn.".to_string()))?;

    if let Some(expires_at) = invite.expires_at {
        if expires_at <= Utc::now() {
            return Err(AppError::BadRequest(
                "Mã mời không hợp lệ hoặc đã hết hạn.".to_string(),
            ));
        }
    }

    let is_banned = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_bans WHERE server_id = $1 AND user_id = $2)",
    )
    .bind(invite.server_id)
    .bind(auth_user.user_id)
    .fetch_one(&mut *tx)
    .await?;

    if is_banned {
        return Err(AppError::Forbidden(
            "Bạn đã bị cấm khỏi server này.".to_string(),
        ));
    }

    let already_member = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)",
    )
    .bind(invite.server_id)
    .bind(auth_user.user_id)
    .fetch_one(&mut *tx)
    .await?;

    if !already_member {
        let updated = sqlx::query(
            r#"
            UPDATE invites
            SET uses = uses + 1
            WHERE code = $1
              AND (expires_at IS NULL OR expires_at > NOW())
              AND (max_uses IS NULL OR uses < max_uses)
            "#,
        )
        .bind(&invite.code)
        .execute(&mut *tx)
        .await?;

        if updated.rows_affected() == 0 {
            return Err(AppError::BadRequest(
                "Mã mời đã đạt giới hạn lượt sử dụng hoặc đã hết hạn.".to_string(),
            ));
        }

        sqlx::query(
            r#"
            INSERT INTO server_members (server_id, user_id, role)
            VALUES ($1, $2, 'member')
            "#,
        )
        .bind(invite.server_id)
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    if !already_member {
        let (member, member_ids) = tokio::try_join!(
            build_member_response(
                &state.pool,
                &state.ws_hub,
                invite.server_id,
                auth_user.user_id
            ),
            get_server_member_ids(&state.pool, invite.server_id),
        )?;

        let blocked_ids: std::collections::HashSet<Uuid> =
            if member.activity.is_some() && !member_ids.is_empty() {
                sqlx::query_scalar::<_, Uuid>(
                    r#"
                    SELECT DISTINCT CASE
                        WHEN blocker_id = $1 THEN blocked_id
                        ELSE blocker_id
                    END
                    FROM user_blocks
                    WHERE (blocker_id = $1 AND blocked_id = ANY($2))
                       OR (blocked_id = $1 AND blocker_id = ANY($2))
                    "#,
                )
                .bind(auth_user.user_id)
                .bind(&member_ids)
                .fetch_all(&state.pool)
                .await?
                .into_iter()
                .collect()
            } else {
                std::collections::HashSet::new()
            };

        if blocked_ids.is_empty() {
            state.ws_hub.broadcast_to_users(
                &member_ids,
                &ServerWsEvent::MemberJoined {
                    server_id: invite.server_id,
                    member,
                },
            );
        } else {
            let (blocked_recipients, visible_recipients): (Vec<Uuid>, Vec<Uuid>) = member_ids
                .into_iter()
                .partition(|id| blocked_ids.contains(id));

            let mut redacted_member = member.clone();
            redacted_member.activity = None;

            if !visible_recipients.is_empty() {
                state.ws_hub.broadcast_to_users(
                    &visible_recipients,
                    &ServerWsEvent::MemberJoined {
                        server_id: invite.server_id,
                        member,
                    },
                );
            }

            state.ws_hub.broadcast_to_users(
                &blocked_recipients,
                &ServerWsEvent::MemberJoined {
                    server_id: invite.server_id,
                    member: redacted_member,
                },
            );
        }
    }

    let server_with_channels =
        load_server_with_channels(&state.pool, invite.server_id, auth_user.user_id).await?;
    Ok(Json(server_with_channels))
}
