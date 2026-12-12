use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        invite::{Invite, InviteResponse},
        server::ServerWithChannels,
    },
    permissions::{build_member_response, load_member_perm_context, perm},
    routes::{
        permissions::get_server_member_ids,
        servers::load_server_with_channels,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const PERMANENT_THRESHOLD_SECS: i64 = 100 * 3600;

#[derive(Debug, Deserialize, Default)]
pub struct CreateInviteRequest {
    #[allow(dead_code)]
    pub max_uses: Option<i32>,
    #[allow(dead_code)]
    pub expires_in_hours: Option<i64>,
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

pub async fn get_or_create_invite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    _payload: Option<Json<CreateInviteRequest>>,
) -> AppResult<Json<InviteResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_base_perm(
        perm::CREATE_INVITE,
        "Bạn không có quyền xem hoặc tạo mã mời cho máy chủ này.",
    )?;
    ctx.ensure_not_timed_out()?;

    let mut tx = state.pool.begin().await?;

    let server_created_at = sqlx::query_scalar::<_, DateTime<Utc>>(
        "SELECT created_at FROM servers WHERE id = $1 FOR UPDATE",
    )
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ yêu cầu.".to_string()))?;

    let elapsed_secs = (Utc::now() - server_created_at).num_seconds().max(0);

    if elapsed_secs >= PERMANENT_THRESHOLD_SECS {
        let existing_permanent = sqlx::query_as::<_, Invite>(
            r#"
            SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
            FROM invites
            WHERE server_id = $1 AND expires_at IS NULL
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

        let latest_invite = sqlx::query_as::<_, Invite>(
            r#"
            SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
            FROM invites
            WHERE server_id = $1
            ORDER BY created_at DESC
            LIMIT 1
            "#,
        )
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?;

        let permanent_invite = if let Some(existing) = latest_invite {
            let upgraded = sqlx::query_as::<_, Invite>(
                r#"
                UPDATE invites
                SET expires_at = NULL, max_uses = NULL
                WHERE code = $1
                RETURNING code, server_id, creator_id, max_uses, uses, expires_at, created_at
                "#,
            )
            .bind(&existing.code)
            .fetch_one(&mut *tx)
            .await?;

            sqlx::query("DELETE FROM invites WHERE server_id = $1 AND code <> $2")
                .bind(server_id)
                .bind(&upgraded.code)
                .execute(&mut *tx)
                .await?;

            upgraded
        } else {
            let code = generate_invite_code(8);
            sqlx::query_as::<_, Invite>(
                r#"
                INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at)
                VALUES ($1, $2, $3, NULL, NULL)
                RETURNING code, server_id, creator_id, max_uses, uses, expires_at, created_at
                "#,
            )
            .bind(&code)
            .bind(server_id)
            .bind(auth_user.user_id)
            .fetch_one(&mut *tx)
            .await?
        };

        tx.commit().await?;
        return Ok(Json(InviteResponse::from_invite(permanent_invite, 0)));
    }

    let remaining_secs = PERMANENT_THRESHOLD_SECS - elapsed_secs;
    let hours_until_permanent = ((remaining_secs + 3599) / 3600).max(1);

    let active_invite = sqlx::query_as::<_, Invite>(
        r#"
        SELECT code, server_id, creator_id, max_uses, uses, expires_at, created_at
        FROM invites
        WHERE server_id = $1
          AND expires_at IS NOT NULL
          AND expires_at > NOW()
          AND (max_uses IS NULL OR uses < max_uses)
        ORDER BY expires_at DESC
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

    sqlx::query("DELETE FROM invites WHERE server_id = $1 AND expires_at IS NOT NULL AND expires_at <= NOW()")
        .bind(server_id)
        .execute(&mut *tx)
        .await?;

    let code = generate_invite_code(8);
    let expires_at = Utc::now() + Duration::hours(24);
    let created = sqlx::query_as::<_, Invite>(
        r#"
        INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at)
        VALUES ($1, $2, $3, NULL, $4)
        RETURNING code, server_id, creator_id, max_uses, uses, expires_at, created_at
        "#,
    )
    .bind(&code)
    .bind(server_id)
    .bind(auth_user.user_id)
    .bind(expires_at)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(InviteResponse::from_invite(
        created,
        hours_until_permanent,
    )))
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
            return Err(AppError::BadRequest("Mã mời không hợp lệ hoặc đã hết hạn.".to_string()));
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
        if let Some(max_uses) = invite.max_uses {
            if invite.uses >= max_uses {
                return Err(AppError::BadRequest(
                    "Mã mời không hợp lệ hoặc đã hết hạn.".to_string(),
                ));
            }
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

        sqlx::query("UPDATE invites SET uses = uses + 1 WHERE code = $1")
            .bind(&invite.code)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;

    if !already_member {
        let (member, member_ids) = tokio::try_join!(
            build_member_response(&state.pool, &state.ws_hub, invite.server_id, auth_user.user_id),
            get_server_member_ids(&state.pool, invite.server_id),
        )?;

        state.ws_hub.broadcast_to_users(
            &member_ids,
            &ServerWsEvent::MemberJoined {
                server_id: invite.server_id,
                member,
            },
        );
    }

    let server_with_channels =
        load_server_with_channels(&state.pool, invite.server_id, auth_user.user_id).await?;
    Ok(Json(server_with_channels))
}
