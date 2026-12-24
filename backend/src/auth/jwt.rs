use anyhow::Context;
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub sub: Uuid,
    pub username: String,
    pub iat: usize,
    pub exp: usize,
}

pub fn create_token(
    user_id: Uuid,
    username: &str,
    secret: &str,
    expiration_hours: i64,
) -> AppResult<String> {
    create_token_with_min_iat(user_id, username, secret, expiration_hours, None)
}

pub fn create_token_with_min_iat(
    user_id: Uuid,
    username: &str,
    secret: &str,
    expiration_hours: i64,
    min_iat: Option<i64>,
) -> AppResult<String> {
    let now = Utc::now();
    let now_ts = now.timestamp();
    let issued_ts = min_iat
        .filter(|&m| m < i64::MAX)
        .map_or(now_ts, |m| now_ts.max(m));
    let exp_ts = issued_ts.saturating_add(Duration::hours(expiration_hours).num_seconds());

    let iat = usize::try_from(issued_ts)
        .context("Current timestamp cannot be represented as usize")?;
    let exp = usize::try_from(exp_ts)
        .context("Expiration timestamp cannot be represented as usize")?;

    let claims = Claims {
        sub: user_id,
        username: username.to_string(),
        iat,
        exp,
    };

    let token = encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .context("Failed to encode JWT")?;

    Ok(token)
}

pub fn verify_token(token: &str, secret: &str) -> AppResult<Claims> {
    let token_data = decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .map_err(|_| AppError::Unauthorized("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.".to_string()))?;

    Ok(token_data.claims)
}
