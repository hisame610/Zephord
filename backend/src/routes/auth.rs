use axum::{extract::State, http::StatusCode, Json};
use serde::{Deserialize, Serialize};

use crate::{
    auth::{extractor::AuthUser, jwt, password},
    error::{AppError, AppResult},
    models::user::{User, UserResponse},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct RegisterRequest {
    pub username: String,
    pub email: String,
    pub password: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    #[serde(alias = "email", alias = "username")]
    pub identifier: String,
    pub password: String,
}

#[derive(Debug, sqlx::FromRow)]
struct RegisterConflictRow {
    email_exists: bool,
    username_exists: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: UserResponse,
    pub livekit_url: String,
}

#[derive(Debug, Serialize)]
pub struct MeResponse {
    #[serde(flatten)]
    pub user: UserResponse,
    pub livekit_url: String,
}

pub async fn register(
    State(state): State<AppState>,
    Json(payload): Json<RegisterRequest>,
) -> AppResult<(StatusCode, Json<AuthResponse>)> {
    let username = payload.username.trim().to_string();
    let email = payload.email.trim().to_lowercase();
    let display_name = payload
        .display_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());

    if username.len() < 3 || username.len() > 24 || username.chars().any(char::is_whitespace) {
        return Err(AppError::BadRequest(
            "Vui lòng nhập tên đăng nhập (từ 3–24 ký tự, không dấu cách).".to_string(),
        ));
    }

    if email.len() > 255 || !email.contains('@') || email.starts_with('@') || email.ends_with('@') {
        return Err(AppError::BadRequest("Địa chỉ email không hợp lệ.".to_string()));
    }

    if payload.password.len() < 6 {
        return Err(AppError::BadRequest(
            "Mật khẩu phải có ít nhất 6 ký tự.".to_string(),
        ));
    }

    let conflict = sqlx::query_as::<_, RegisterConflictRow>(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM users WHERE LOWER(email) = LOWER($1)) AS email_exists,
            EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER($2)) AS username_exists
        "#,
    )
    .bind(&email)
    .bind(&username)
    .fetch_one(&state.pool)
    .await?;

    if conflict.email_exists {
        return Err(AppError::Conflict(
            "Email này đã được đăng ký.".to_string(),
        ));
    }

    if conflict.username_exists {
        return Err(AppError::Conflict(
            "Tên đăng nhập này đã có người sử dụng.".to_string(),
        ));
    }

    let password_hash = password::hash_password(payload.password).await?;

    let user = sqlx::query_as::<_, User>(
        r#"
        INSERT INTO users (username, email, password_hash, display_name)
        VALUES ($1, $2, $3, $4)
        RETURNING id, username, email, password_hash, display_name, avatar_url, status, created_at, updated_at
        "#,
    )
    .bind(&username)
    .bind(&email)
    .bind(&password_hash)
    .bind(&display_name)
    .fetch_one(&state.pool)
    .await?;

    let token = jwt::create_token(
        user.id,
        &user.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
    )?;

    Ok((
        StatusCode::CREATED,
        Json(AuthResponse {
            token,
            user: user.into(),
            livekit_url: state.config.livekit_url.clone(),
        }),
    ))
}

pub async fn login(
    State(state): State<AppState>,
    Json(payload): Json<LoginRequest>,
) -> AppResult<Json<AuthResponse>> {
    let identifier = payload.identifier.trim();
    if identifier.is_empty() || payload.password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập email/tên đăng nhập và mật khẩu.".to_string(),
        ));
    }

    let user = sqlx::query_as::<_, User>(
        r#"
        SELECT id, username, email, password_hash, display_name, avatar_url, status, created_at, updated_at
        FROM users
        WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($1)
        "#,
    )
    .bind(identifier)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::Unauthorized("Email/tên đăng nhập hoặc mật khẩu không chính xác.".to_string())
    })?;

    let is_valid = password::verify_password(payload.password, user.password_hash.clone()).await?;
    if !is_valid {
        return Err(AppError::Unauthorized(
            "Email/tên đăng nhập hoặc mật khẩu không chính xác.".to_string(),
        ));
    }

    let token = jwt::create_token(
        user.id,
        &user.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
    )?;

    Ok(Json(AuthResponse {
        token,
        user: user.into(),
        livekit_url: state.config.livekit_url.clone(),
    }))
}

pub async fn me(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<MeResponse>> {
    let user = sqlx::query_as::<_, User>(
        r#"
        SELECT id, username, email, password_hash, display_name, avatar_url, status, created_at, updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    Ok(Json(MeResponse {
        user: user.into(),
        livekit_url: state.config.livekit_url.clone(),
    }))
}
