use axum::{
    extract::{Path, State},
    Json,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

use crate::{
    auth::{extractor::AuthUser, jwt},
    error::{AppError, AppResult},
    models::user::User,
    routes::auth::AuthResponse,
    state::{AppState, QrSession},
};

const QR_TTL_SECS: u64 = 120;
const MAX_QR_SESSIONS: usize = 2_000;

#[derive(Debug, Serialize)]
pub struct QrInitResponse {
    pub ticket: String,
    pub expires_in: u64,
}

#[derive(Debug, Serialize)]
pub struct QrStatusResponse {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scanned_username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scanned_avatar_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<AuthResponse>,
}

#[derive(Debug, Serialize)]
pub struct QrScanResponse {
    pub status: String,
    pub scanned_username: String,
    pub scanned_avatar_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct QrActionResponse {
    pub status: String,
}

#[derive(Debug, sqlx::FromRow)]
struct QrScannerRow {
    username: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
}

fn prune_expired(sessions: &mut HashMap<String, QrSession>, now: Instant) {
    sessions.retain(|_, session| session.expires_at > now);
}

fn validate_ticket(ticket: &str) -> AppResult<&str> {
    let trimmed = ticket.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::BadRequest("Mã QR đã hết hạn hoặc không hợp lệ.".to_string()));
    }
    Ok(trimmed)
}

pub async fn init_qr(State(state): State<AppState>) -> AppResult<Json<QrInitResponse>> {
    let ticket = Uuid::new_v4().simple().to_string();
    let now = Instant::now();
    let expires_at = now + Duration::from_secs(QR_TTL_SECS);

    let mut sessions = state.qr_sessions.write().await;
    prune_expired(&mut sessions, now);
    if sessions.len() >= MAX_QR_SESSIONS {
        return Err(AppError::TooManyRequests(
            "Hệ thống đang bận, vui lòng thử lại sau giây lát.".to_string(),
        ));
    }
    sessions.insert(
        ticket.clone(),
        QrSession {
            status: "pending".to_string(),
            expires_at,
            scanned_username: None,
            scanned_avatar_url: None,
            auth_payload: None,
        },
    );

    Ok(Json(QrInitResponse {
        ticket,
        expires_in: QR_TTL_SECS,
    }))
}

pub async fn qr_status(
    State(state): State<AppState>,
    Path(ticket): Path<String>,
) -> AppResult<Json<QrStatusResponse>> {
    let ticket = validate_ticket(&ticket)?.to_string();
    let now = Instant::now();

    let mut sessions = state.qr_sessions.write().await;
    prune_expired(&mut sessions, now);

    let Some(current_status) = sessions.get(&ticket).map(|s| s.status.clone()) else {
        return Ok(Json(QrStatusResponse {
            status: "expired".to_string(),
            scanned_username: None,
            scanned_avatar_url: None,
            auth: None,
        }));
    };

    if current_status == "approved" {
        if let Some(session) = sessions.remove(&ticket) {
            return Ok(Json(QrStatusResponse {
                status: "approved".to_string(),
                scanned_username: session.scanned_username,
                scanned_avatar_url: session.scanned_avatar_url,
                auth: session.auth_payload,
            }));
        }
    }

    if current_status == "cancelled" {
        sessions.remove(&ticket);
        return Ok(Json(QrStatusResponse {
            status: "cancelled".to_string(),
            scanned_username: None,
            scanned_avatar_url: None,
            auth: None,
        }));
    }

    if let Some(session) = sessions.get(&ticket) {
        return Ok(Json(QrStatusResponse {
            status: session.status.clone(),
            scanned_username: session.scanned_username.clone(),
            scanned_avatar_url: session.scanned_avatar_url.clone(),
            auth: None,
        }));
    }

    Ok(Json(QrStatusResponse {
        status: "expired".to_string(),
        scanned_username: None,
        scanned_avatar_url: None,
        auth: None,
    }))
}

pub async fn scan_qr(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(ticket): Path<String>,
) -> AppResult<Json<QrScanResponse>> {
    let ticket = validate_ticket(&ticket)?.to_string();

    let user = sqlx::query_as::<_, QrScannerRow>(
        "SELECT username, display_name, avatar_url FROM users WHERE id = $1",
    )
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let display = user
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| user.username.clone());

    let now = Instant::now();
    let mut sessions = state.qr_sessions.write().await;
    prune_expired(&mut sessions, now);

    let session = sessions
        .get_mut(&ticket)
        .ok_or_else(|| AppError::NotFound("Mã QR đã hết hạn hoặc không hợp lệ.".to_string()))?;

    if session.status == "approved" || session.status == "cancelled" {
        return Err(AppError::Conflict(
            "Mã QR này đã được sử dụng hoặc bị hủy.".to_string(),
        ));
    }

    session.status = "scanned".to_string();
    session.scanned_username = Some(display.clone());
    session.scanned_avatar_url = user.avatar_url.clone();

    Ok(Json(QrScanResponse {
        status: "scanned".to_string(),
        scanned_username: display,
        scanned_avatar_url: user.avatar_url,
    }))
}

pub async fn approve_qr(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(ticket): Path<String>,
) -> AppResult<Json<QrActionResponse>> {
    let ticket = validate_ticket(&ticket)?.to_string();

    let user = sqlx::query_as::<_, User>(
        r#"
        SELECT
            id, username, email, password_hash, display_name, avatar_url,
            banner_url, banner_color, bio, pronouns, status,
            custom_status_text, custom_status_emoji, custom_status_expires_at,
            profile_accent_color, created_at, updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let display = user
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| user.username.clone());
    let avatar_url = user.avatar_url.clone();

    let token = jwt::create_token(
        user.id,
        &user.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
    )?;

    let auth_response = AuthResponse {
        token,
        user: user.into(),
        livekit_url: state.config.livekit_url.clone(),
    };

    let now = Instant::now();
    let mut sessions = state.qr_sessions.write().await;
    prune_expired(&mut sessions, now);

    let session = sessions
        .get_mut(&ticket)
        .ok_or_else(|| AppError::NotFound("Mã QR đã hết hạn hoặc không hợp lệ.".to_string()))?;

    if session.status == "approved" || session.status == "cancelled" {
        return Err(AppError::Conflict(
            "Mã QR này đã được sử dụng hoặc bị hủy.".to_string(),
        ));
    }

    session.status = "approved".to_string();
    if session.scanned_username.is_none() {
        session.scanned_username = Some(display);
        session.scanned_avatar_url = avatar_url;
    }
    session.auth_payload = Some(auth_response);

    Ok(Json(QrActionResponse {
        status: "approved".to_string(),
    }))
}

pub async fn cancel_qr(
    State(state): State<AppState>,
    _auth_user: AuthUser,
    Path(ticket): Path<String>,
) -> AppResult<Json<QrActionResponse>> {
    let ticket = validate_ticket(&ticket)?.to_string();
    let now = Instant::now();

    let mut sessions = state.qr_sessions.write().await;
    prune_expired(&mut sessions, now);

    if let Some(session) = sessions.get_mut(&ticket) {
        session.status = "cancelled".to_string();
    }
    sessions.remove(&ticket);

    Ok(Json(QrActionResponse {
        status: "cancelled".to_string(),
    }))
}
