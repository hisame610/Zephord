use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

use crate::{
    auth::{extractor::AuthUser, jwt, password},
    email,
    error::{AppError, AppResult},
    models::user::{User, UserResponse},
    state::{AppState, LoginAttemptEntry, PasswordResetOtp, PendingRegistration},
};

const OTP_TTL_SECS: u64 = 300;
const OTP_RESEND_COOLDOWN_SECS: u64 = 45;
const OTP_MAX_ATTEMPTS: u8 = 5;
const MAX_PENDING_REGISTRATIONS: usize = 2_000;
const MAX_RESET_OTPS: usize = 2_000;

const LOGIN_WINDOW_SECS: u64 = 15 * 60;
const LOGIN_LOCK_SECS: u64 = 5 * 60;
const LOGIN_PAIR_MAX_FAILURES: u8 = 5;
const LOGIN_ID_MAX_FAILURES: u8 = 8;
const MAX_LOGIN_ATTEMPTS: usize = 5_000;
const OTP_IP_RATE_MAX_REQUESTS: u32 = 5;
const OTP_IP_RATE_WINDOW: Duration = Duration::from_secs(10 * 60);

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
pub struct ForgotPasswordRequestOtpRequest {
    pub email: String,
}

#[derive(Debug, Deserialize)]
pub struct ForgotPasswordResetRequest {
    pub email: String,
    #[serde(alias = "code")]
    pub otp: String,
    pub new_password: String,
}

#[derive(Debug, Serialize)]
pub struct MessageResponse {
    pub message: String,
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

fn prune_expired_reset_otps(map: &mut HashMap<String, PasswordResetOtp>, now: Instant) {
    map.retain(|_, entry| entry.expires_at > now);
}

pub(crate) fn validate_username_format(raw: &str) -> AppResult<String> {
    let normalized = raw.trim().to_ascii_lowercase();
    let char_count = normalized.chars().count();
    if !(3..=24).contains(&char_count)
        || !normalized
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
    {
        return Err(AppError::BadRequest(
            "Tên đăng nhập phải từ 3–24 ký tự, chỉ gồm chữ thường không dấu (a-z), số (0-9), dấu gạch dưới (_) và dấu chấm (.)."
                .to_string(),
        ));
    }
    Ok(normalized)
}

pub(crate) fn extract_client_ip(headers: &HeaderMap, remote_addr: SocketAddr) -> String {
    if let Some(forwarded) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(rightmost_ip) = forwarded
            .rsplit(',')
            .map(str::trim)
            .find(|part| !part.is_empty())
        {
            return rightmost_ip.to_string();
        }
    }
    if let Some(real_ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = real_ip.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    remote_addr.ip().to_string()
}

fn format_wait_duration_vi(seconds: u64) -> String {
    let safe = seconds.max(1);
    let mins = safe / 60;
    let secs = safe % 60;
    if mins > 0 && secs > 0 {
        format!("{mins} phút {secs} giây")
    } else if mins > 0 {
        format!("{mins} phút")
    } else {
        format!("{secs} giây")
    }
}

fn check_login_rate_limit(attempts: &DashMap<String, LoginAttemptEntry>, key: &str, now: Instant) -> AppResult<()> {
    if let Some(entry) = attempts.get(key) {
        if let Some(locked_until) = entry.locked_until {
            if locked_until > now {
                let remain = locked_until.duration_since(now).as_secs().max(1);
                return Err(AppError::TooManyRequests(format!(
                    "Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau {}.",
                    format_wait_duration_vi(remain)
                )));
            }
        }
    }
    Ok(())
}

fn record_login_failure(
    attempts: &DashMap<String, LoginAttemptEntry>,
    key: &str,
    max_failures: u8,
    now: Instant,
) -> Option<u64> {
    if attempts.len() >= MAX_LOGIN_ATTEMPTS {
        attempts.retain(|_, entry| {
            let lock_active = entry.locked_until.is_some_and(|u| u > now);
            let window_active =
                now.duration_since(entry.first_failed_at).as_secs() < LOGIN_WINDOW_SECS;
            lock_active || window_active
        });
    }

    if !attempts.contains_key(key) && attempts.len() >= MAX_LOGIN_ATTEMPTS {
        return None;
    }

    let mut entry = attempts
        .entry(key.to_string())
        .or_insert_with(|| LoginAttemptEntry {
            failures: 0,
            first_failed_at: now,
            locked_until: None,
        });

    let window_expired = now.duration_since(entry.first_failed_at).as_secs() >= LOGIN_WINDOW_SECS;
    let lock_expired = entry.locked_until.is_some_and(|u| u <= now);
    if window_expired || lock_expired {
        entry.failures = 1;
        entry.first_failed_at = now;
        entry.locked_until = None;
        return None;
    }

    entry.failures = entry.failures.saturating_add(1);
    if entry.failures >= max_failures {
        entry.locked_until = Some(now + Duration::from_secs(LOGIN_LOCK_SECS));
        return Some(LOGIN_LOCK_SECS);
    }

    None
}

pub async fn register() -> AppResult<(StatusCode, Json<AuthResponse>)> {
    Err(AppError::BadRequest(
        "Vui lòng sử dụng quy trình xác thực email bằng mã OTP để đăng ký tài khoản.".to_string(),
    ))
}

pub async fn request_register_otp(
    State(state): State<AppState>,
    headers: HeaderMap,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<RegisterRequest>,
) -> AppResult<Json<OtpActionResponse>> {
    let client_ip = extract_client_ip(&headers, remote_addr);
    state.check_ip_rate_limit(
        &format!("reg_otp:{client_ip}"),
        OTP_IP_RATE_MAX_REQUESTS,
        OTP_IP_RATE_WINDOW,
    )?;

    let username = validate_username_format(&payload.username)?;
    let email = payload.email.trim().to_lowercase();
    let display_name = payload
        .display_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());

    if let Some(ref name) = display_name {
        if name.chars().count() > 32 {
            return Err(AppError::BadRequest(
                "Tên hiển thị không được vượt quá 32 ký tự.".to_string(),
            ));
        }
    }

    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    let password_len = payload.password.chars().count();
    if !(8..=128).contains(&password_len) {
        return Err(AppError::BadRequest(
            "Mật khẩu phải từ 8 đến 128 ký tự.".to_string(),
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

pub async fn request_forgot_password_otp(
    State(state): State<AppState>,
    headers: HeaderMap,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<ForgotPasswordRequestOtpRequest>,
) -> AppResult<Json<OtpActionResponse>> {
    let client_ip = extract_client_ip(&headers, remote_addr);
    state.check_ip_rate_limit(
        &format!("forgot_otp:{client_ip}"),
        OTP_IP_RATE_MAX_REQUESTS,
        OTP_IP_RATE_WINDOW,
    )?;

    let email = payload.email.trim().to_lowercase();
    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    {
        let now = Instant::now();
        let mut otps = state.password_reset_otps.write().await;
        prune_expired_reset_otps(&mut otps, now);
        if !otps.contains_key(&email) && otps.len() >= MAX_RESET_OTPS {
            return Err(AppError::TooManyRequests(
                "Hệ thống đang bận, vui lòng thử lại sau giây lát.".to_string(),
            ));
        }
        if let Some(existing) = otps.get(&email) {
            let elapsed = now.duration_since(existing.last_sent_at).as_secs();
            if elapsed < OTP_RESEND_COOLDOWN_SECS {
                let remain = OTP_RESEND_COOLDOWN_SECS - elapsed;
                return Err(AppError::TooManyRequests(format!(
                    "Vui lòng đợi {remain} giây trước khi gửi lại mã xác thực."
                )));
            }
        }
    }

    #[derive(sqlx::FromRow)]
    struct ResetUserRow {
        username: String,
        display_name: Option<String>,
    }

    let user_row = sqlx::query_as::<_, ResetUserRow>(
        "SELECT username, display_name FROM users WHERE LOWER(email) = LOWER($1)",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?;

    let email_exists = user_row.is_some();
    let otp_code = if email_exists {
        generate_otp_code()
    } else {
        String::new()
    };

    let now = Instant::now();
    {
        let mut otps = state.password_reset_otps.write().await;
        prune_expired_reset_otps(&mut otps, now);
        if !otps.contains_key(&email) && otps.len() >= MAX_RESET_OTPS {
            return Err(AppError::TooManyRequests(
                "Hệ thống đang bận, vui lòng thử lại sau giây lát.".to_string(),
            ));
        }
        otps.insert(
            email.clone(),
            PasswordResetOtp {
                email_exists,
                otp_code: otp_code.clone(),
                expires_at: now + Duration::from_secs(OTP_TTL_SECS),
                attempts: 0,
                last_sent_at: now,
            },
        );
    }

    if let Some(user) = user_row {
        let mail_client = state.mail_http_client.clone();
        let config = Arc::clone(&state.config);
        let recipient_name = user
            .display_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(user.username);
        tokio::spawn(async move {
            if let Err(err) = email::send_password_reset_otp_email(
                &mail_client,
                &config,
                &email,
                &recipient_name,
                &otp_code,
            )
            .await
            {
                tracing::error!(error = ?err, "Không thể gửi email OTP đặt lại mật khẩu");
            }
        });
    }

    Ok(Json(OtpActionResponse {
        message: "Nếu email tồn tại trong hệ thống, mã xác thực đã được gửi.".to_string(),
        expires_in: OTP_TTL_SECS,
        resend_after: OTP_RESEND_COOLDOWN_SECS,
    }))
}

pub async fn reset_forgot_password(
    State(state): State<AppState>,
    Json(payload): Json<ForgotPasswordResetRequest>,
) -> AppResult<Json<MessageResponse>> {
    let email = payload.email.trim().to_lowercase();
    let otp = payload.otp.trim();

    if !is_valid_email(&email) {
        return Err(AppError::BadRequest(
            "Địa chỉ email không hợp lệ.".to_string(),
        ));
    }

    if otp.len() != 6 || !otp.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::BadRequest(
            "Mã xác thực phải gồm đúng 6 chữ số.".to_string(),
        ));
    }

    let new_pw_len = payload.new_password.chars().count();
    if !(8..=128).contains(&new_pw_len) {
        return Err(AppError::BadRequest(
            "Mật khẩu mới phải từ 8 đến 128 ký tự.".to_string(),
        ));
    }

    {
        let now = Instant::now();
        let mut otps = state.password_reset_otps.write().await;
        prune_expired_reset_otps(&mut otps, now);

        let Some(entry) = otps.get_mut(&email) else {
            return Err(AppError::BadRequest(
                "Mã xác thực đã hết hạn hoặc không tồn tại. Vui lòng yêu cầu gửi lại mã."
                    .to_string(),
            ));
        };

        if !entry.email_exists {
            return Err(AppError::BadRequest(
                "Mã xác thực đã hết hạn hoặc không tồn tại. Vui lòng yêu cầu gửi lại mã."
                    .to_string(),
            ));
        }

        if entry.attempts >= OTP_MAX_ATTEMPTS {
            otps.remove(&email);
            return Err(AppError::BadRequest(
                "Bạn đã nhập sai mã quá 5 lần. Vui lòng yêu cầu mã mới.".to_string(),
            ));
        }

        if entry.otp_code != otp {
            entry.attempts += 1;
            if entry.attempts >= OTP_MAX_ATTEMPTS {
                otps.remove(&email);
                return Err(AppError::BadRequest(
                    "Bạn đã nhập sai mã quá 5 lần. Vui lòng yêu cầu mã mới.".to_string(),
                ));
            }
            let remaining = OTP_MAX_ATTEMPTS - entry.attempts;
            return Err(AppError::BadRequest(format!(
                "Mã xác thực không chính xác. Bạn còn {remaining} lần thử."
            )));
        }
    }

    let password_hash = password::hash_password(payload.new_password).await?;
    let updated_user_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        UPDATE users
        SET password_hash = $2,
            updated_at = NOW()
        WHERE LOWER(email) = LOWER($1)
        RETURNING id
        "#,
    )
    .bind(&email)
    .bind(&password_hash)
    .fetch_optional(&state.pool)
    .await?;

    state.password_reset_otps.write().await.remove(&email);

    let Some(user_id) = updated_user_id else {
        return Err(AppError::BadRequest(
            "Không tìm thấy tài khoản tương ứng với email này.".to_string(),
        ));
    };

    state.invalidate_user_tokens(user_id);

    Ok(Json(MessageResponse {
        message: "Đặt lại mật khẩu thành công. Bạn có thể đăng nhập bằng mật khẩu mới."
            .to_string(),
    }))
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<LoginRequest>,
) -> AppResult<Json<AuthResponse>> {
    let identifier = payload.identifier.trim();
    if identifier.is_empty() || payload.password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập email/tên đăng nhập và mật khẩu.".to_string(),
        ));
    }

    if payload.password.chars().count() > 128 {
        return Err(AppError::BadRequest(
            "Mật khẩu không được vượt quá 128 ký tự.".to_string(),
        ));
    }

    let client_ip = extract_client_ip(&headers, remote_addr);
    let id_lower = identifier.to_lowercase();
    let pair_key = format!("pair:{id_lower}:{client_ip}");
    let id_key = format!("id:{id_lower}");

    let now = Instant::now();
    check_login_rate_limit(&state.login_attempts, &pair_key, now)?;
    check_login_rate_limit(&state.login_attempts, &id_key, now)?;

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
    .await?;

    let Some(user) = user else {
        let lock_pair = record_login_failure(
            &state.login_attempts,
            &pair_key,
            LOGIN_PAIR_MAX_FAILURES,
            now,
        );
        let lock_id = record_login_failure(
            &state.login_attempts,
            &id_key,
            LOGIN_ID_MAX_FAILURES,
            now,
        );
        if let Some(lock_secs) = lock_pair.or(lock_id) {
            return Err(AppError::TooManyRequests(format!(
                "Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau {}.",
                format_wait_duration_vi(lock_secs)
            )));
        }
        return Err(AppError::Unauthorized(
            "Email/tên đăng nhập hoặc mật khẩu không chính xác.".to_string(),
        ));
    };

    let is_valid = password::verify_password(payload.password, user.password_hash.clone()).await?;
    if !is_valid {
        let lock_pair = record_login_failure(
            &state.login_attempts,
            &pair_key,
            LOGIN_PAIR_MAX_FAILURES,
            now,
        );
        let lock_id = record_login_failure(
            &state.login_attempts,
            &id_key,
            LOGIN_ID_MAX_FAILURES,
            now,
        );
        if let Some(lock_secs) = lock_pair.or(lock_id) {
            return Err(AppError::TooManyRequests(format!(
                "Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau {}.",
                format_wait_duration_vi(lock_secs)
            )));
        }
        return Err(AppError::Unauthorized(
            "Email/tên đăng nhập hoặc mật khẩu không chính xác.".to_string(),
        ));
    }

    state.login_attempts.remove(&pair_key);
    state.login_attempts.remove(&id_key);

    let min_iat = state.min_valid_token_iat(user.id);
    let token = jwt::create_token_with_min_iat(
        user.id,
        &user.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
        min_iat,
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
