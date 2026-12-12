use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{invite::Invite, server::ServerWithChannels},
    permissions::build_member_response,
    routes::{
        permissions::{ensure_server_member, get_server_member_ids},
        servers::load_server_with_channels,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

#[derive(Debug, Deserialize, Default)]
pub struct CreateInviteRequest {
    pub max_uses: Option<i32>,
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

pub async fn create_invite(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    payload: Option<Json<CreateInviteRequest>>,
) -> AppResult<(StatusCode, Json<Invite>)> {
    ensure_server_member(&state.pool, server_id, auth_user.user_id).await?;

    let req = payload.map(|Json(v)| v).unwrap_or_default();

    if let Some(max_uses) = req.max_uses {
        if max_uses <= 0 {
            return Err(AppError::BadRequest(
                "Số lượt sử dụng tối đa phải lớn hơn 0.".to_string(),
            ));
        }
    }

    let expires_at = match req.expires_in_hours {
        Some(hours) => {
            if hours <= 0 {
                return Err(AppError::BadRequest(
                    "Thời hạn mã mời phải lớn hơn 0 giờ.".to_string(),
                ));
            }
            Some(Utc::now() + Duration::hours(hours))
        }
        None => None,
    };

    let code = generate_invite_code(8);

    let invite = sqlx::query_as::<_, Invite>(
        r#"
        INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING code, server_id, creator_id, max_uses, uses, expires_at, created_at
        "#,
    )
    .bind(&code)
    .bind(server_id)
    .bind(auth_user.user_id)
    .bind(req.max_uses)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(invite)))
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
