use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{extract::State, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use crate::{
    auth::{extractor::AuthUser, jwt, password},
    email,
    error::{AppError, AppResult},
    models::user::{User, UserResponse},
    state::{AppState, PendingRegistration},
};

const OTP_TTL_SECS: u64 = 300;
const OTP_RESEND_COOLDOWN_SECS: u64 = 45;
const OTP_MAX_ATTEMPTS: u8 = 5;
const MAX_PENDING_REGISTRATIONS: usize = 2_000;

#[derive(Debug, Deserialize)]
pub struct RegisterRequest {
    pub username: String,
    pub email: String,
    pub password: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VerifyOtpRequest {
    pub email: String,
    pub code: String,
}

#[derive(Debug, Deserialize)]
pub struct ResendOtpRequest {
    pub email: String,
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
pub struct OtpActionResponse {
    pub message: String,
    pub expires_in: u64,
    pub resend_after: u64,
}

#[derive(Debug, Serialize)]
pub struct MeResponse {
    #[serde(flatten)]
    pub user: UserResponse,
    pub livekit_url: String,
}

fn generate_otp_code() -> String {
    const UPPER_BOUND: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let candidate = OsRng.next_u32();
        if candidate < UPPER_BOUND {
            return format!("{:06}", candidate % 1_000_000);
        }
    }
}

fn is_valid_email(email: &str) -> bool {
    if email.is_empty() || email.len() > 255 || email.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    if local.is_empty() || domain.is_empty() || domain.contains('@') {
        return false;
    }
    domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.')
}

fn prune_expired_registrations(map: &mut HashMap<String, PendingRegistration>, now: Instant) {
    map.retain(|_, pending| pending.expires_at > now);
}

pub async fn register() -> AppResult<(StatusCode, Json<AuthResponse>)> {
    Err(AppError::BadRequest(
        "Vui lòng sử dụng quy trình xác thực email bằng mã OTP để đăng ký tài khoản.".to_string(),
    ))
}

pub async fn request_register_otp(
    State(state): State<AppState>,
    Json(payload): Json<RegisterRequest>,
) -> AppResult<Json<OtpActionResponse>> {
    let username = payload.username.trim().to_string();
    let email = payload.email.trim().to_lowercase();
    let display_name = payload
        .display_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());

    if username.chars().count() < 3
        || username.chars().count() > 24
        || username.chars().any(char::is_whitespace)
    {
        return Err(AppError::BadRequest(
            "Vui lòng nhập tên đăng nhập (từ 3–24 ký tự, không dấu cách).".to_string(),
        ));
    }

    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    if payload.password.chars().count() < 6 {
        return Err(AppError::BadRequest(
            "Mật khẩu phải có ít nhất 6 ký tự.".to_string(),
        ));
    }

    {
        let now = Instant::now();
        let mut pending = state.pending_registrations.write().await;
        prune_expired_registrations(&mut pending, now);
        if !pending.contains_key(&email) && pending.len() >= MAX_PENDING_REGISTRATIONS {
            return Err(AppError::TooManyRequests(
                "Hệ thống đang bận, vui lòng thử lại sau giây lát.".to_string(),
            ));
        }
        if let Some(existing) = pending.get(&email) {
            let elapsed = now.duration_since(existing.last_sent_at).as_secs();
            if elapsed < OTP_RESEND_COOLDOWN_SECS {
                let remain = OTP_RESEND_COOLDOWN_SECS - elapsed;
                return Err(AppError::TooManyRequests(format!(
                    "Vui lòng đợi {remain} giây trước khi gửi lại mã xác thực."
                )));
            }
        }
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
    let otp_code = generate_otp_code();
    let recipient_name = display_name.as_deref().unwrap_or(&username);

    email::send_registration_otp_email(
        &state.mail_http_client,
        &state.config,
        &email,
        recipient_name,
        &otp_code,
    )
    .await?;

    let now = Instant::now();
    {
        let mut pending = state.pending_registrations.write().await;
        prune_expired_registrations(&mut pending, now);
        if !pending.contains_key(&email) && pending.len() >= MAX_PENDING_REGISTRATIONS {
            return Err(AppError::TooManyRequests(
                "Hệ thống đang bận, vui lòng thử lại sau giây lát.".to_string(),
            ));
        }
        pending.insert(
            email,
            PendingRegistration {
                username,
                display_name,
                email: payload.email.trim().to_lowercase(),
                password_hash,
                otp_code,
                expires_at: now + Duration::from_secs(OTP_TTL_SECS),
                attempts: 0,
                last_sent_at: now,
            },
        );
    }

    Ok(Json(OtpActionResponse {
        message: "Đã gửi mã xác thực 6 chữ số tới email của bạn.".to_string(),
        expires_in: OTP_TTL_SECS,
        resend_after: OTP_RESEND_COOLDOWN_SECS,
    }))
}

pub async fn verify_register_otp(
    State(state): State<AppState>,
    Json(payload): Json<VerifyOtpRequest>,
) -> AppResult<(StatusCode, Json<AuthResponse>)> {
    let email = payload.email.trim().to_lowercase();
    let code = payload.code.trim();

    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::BadRequest(
            "Mã xác thực phải gồm đúng 6 chữ số.".to_string(),
        ));
    }

    let registration = {
        let now = Instant::now();
        let mut pending = state.pending_registrations.write().await;
        prune_expired_registrations(&mut pending, now);

        let Some(entry) = pending.get_mut(&email) else {
            return Err(AppError::BadRequest(
                "Mã xác thực đã hết hạn hoặc không tồn tại. Vui lòng yêu cầu gửi lại mã."
                    .to_string(),
            ));
        };

        if entry.attempts >= OTP_MAX_ATTEMPTS {
            pending.remove(&email);
            return Err(AppError::BadRequest(
                "Bạn đã nhập sai mã quá 5 lần. Vui lòng yêu cầu mã mới.".to_string(),
            ));
        }

        if entry.otp_code != code {
            entry.attempts += 1;
            if entry.attempts >= OTP_MAX_ATTEMPTS {
                pending.remove(&email);
                return Err(AppError::BadRequest(
                    "Bạn đã nhập sai mã quá 5 lần. Vui lòng yêu cầu mã mới.".to_string(),
                ));
            }
            let remaining = OTP_MAX_ATTEMPTS - entry.attempts;
            return Err(AppError::BadRequest(format!(
                "Mã xác thực không chính xác. Bạn còn {remaining} lần thử."
            )));
        }

        entry.clone()
    };

    let conflict = sqlx::query_as::<_, RegisterConflictRow>(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM users WHERE LOWER(email) = LOWER($1)) AS email_exists,
            EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER($2)) AS username_exists
        "#,
    )
    .bind(&registration.email)
    .bind(&registration.username)
    .fetch_one(&state.pool)
    .await?;

    if conflict.email_exists {
        state.pending_registrations.write().await.remove(&email);
        return Err(AppError::Conflict(
            "Email này đã được đăng ký.".to_string(),
        ));
    }

    if conflict.username_exists {
        state.pending_registrations.write().await.remove(&email);
        return Err(AppError::Conflict(
            "Tên đăng nhập này đã có người sử dụng.".to_string(),
        ));
    }

    let user = sqlx::query_as::<_, User>(
        r#"
        INSERT INTO users (username, email, password_hash, display_name)
        VALUES ($1, $2, $3, $4)
        RETURNING
            id, username, email, password_hash, display_name, avatar_url,
            banner_url, banner_color, bio, pronouns, status,
            custom_status_text, custom_status_emoji, custom_status_expires_at,
            profile_accent_color, created_at, updated_at
        "#,
    )
    .bind(&registration.username)
    .bind(&registration.email)
    .bind(&registration.password_hash)
    .bind(&registration.display_name)
    .fetch_one(&state.pool)
    .await?;

    state.pending_registrations.write().await.remove(&email);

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

pub async fn resend_register_otp(
    State(state): State<AppState>,
    Json(payload): Json<ResendOtpRequest>,
) -> AppResult<Json<OtpActionResponse>> {
    let email = payload.email.trim().to_lowercase();
    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    let recipient_name = {
        let now = Instant::now();
        let mut pending = state.pending_registrations.write().await;
        prune_expired_registrations(&mut pending, now);

        let Some(entry) = pending.get(&email) else {
            return Err(AppError::BadRequest(
                "Phiên đăng ký đã hết hạn. Vui lòng quay lại điền thông tin đăng ký.".to_string(),
            ));
        };

        let elapsed = now.duration_since(entry.last_sent_at).as_secs();
        if elapsed < OTP_RESEND_COOLDOWN_SECS {
            let remain = OTP_RESEND_COOLDOWN_SECS - elapsed;
            return Err(AppError::TooManyRequests(format!(
                "Vui lòng đợi {remain} giây trước khi gửi lại mã xác thực."
            )));
        }

        entry
            .display_name
            .clone()
            .unwrap_or_else(|| entry.username.clone())
    };

    let otp_code = generate_otp_code();
    email::send_registration_otp_email(
        &state.mail_http_client,
        &state.config,
        &email,
        &recipient_name,
        &otp_code,
    )
    .await?;

    let now = Instant::now();
    {
        let mut pending = state.pending_registrations.write().await;
        prune_expired_registrations(&mut pending, now);
        let Some(entry) = pending.get_mut(&email) else {
            return Err(AppError::BadRequest(
                "Phiên đăng ký đã hết hạn. Vui lòng quay lại điền thông tin đăng ký.".to_string(),
            ));
        };
        entry.otp_code = otp_code;
        entry.expires_at = now + Duration::from_secs(OTP_TTL_SECS);
        entry.last_sent_at = now;
        entry.attempts = 0;
    }

    Ok(Json(OtpActionResponse {
        message: "Đã gửi lại mã xác thực mới tới email của bạn.".to_string(),
        expires_in: OTP_TTL_SECS,
        resend_after: OTP_RESEND_COOLDOWN_SECS,
    }))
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
        SELECT
            id, username, email, password_hash, display_name, avatar_url,
            banner_url, banner_color, bio, pronouns, status,
            custom_status_text, custom_status_emoji, custom_status_expires_at,
            profile_accent_color, created_at, updated_at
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

    Ok(Json(MeResponse {
        user: user.into(),
        livekit_url: state.config.livekit_url.clone(),
    }))
}
