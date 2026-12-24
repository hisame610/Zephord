use chrono::{DateTime, Utc};
use dashmap::DashMap;
use serde::Serialize;
use sqlx::PgPool;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::{
    config::Config,
    error::{AppError, AppResult},
    routes::auth::AuthResponse,
    ws::hub::WsHub,
};

pub const MAX_RATE_LIMIT_ENTRIES: usize = 5_000;
pub const MAX_TOKEN_INVALIDATION_ENTRIES: usize = 5_000;

#[derive(Debug, Clone, Serialize)]
pub struct ActiveDmCall {
    pub call_id: Uuid,
    pub dm_channel_id: Uuid,
    pub caller_id: Uuid,
    pub callee_id: Uuid,
    pub status: String,
    pub started_at: DateTime<Utc>,
    pub accepted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct QrSession {
    pub status: String,
    pub expires_at: Instant,
    pub scanner_user_id: Option<Uuid>,
    pub scanned_username: Option<String>,
    pub scanned_avatar_url: Option<String>,
    pub auth_payload: Option<AuthResponse>,
}

#[derive(Debug, Clone)]
pub struct RateLimitEntry {
    pub count: u32,
    pub window_started_at: Instant,
}

#[derive(Debug, Clone)]
pub struct PendingRegistration {
    pub username: String,
    pub display_name: Option<String>,
    pub email: String,
    pub password_hash: String,
    pub otp_code: String,
    pub expires_at: Instant,
    pub attempts: u8,
    pub last_sent_at: Instant,
}

#[derive(Debug, Clone)]
pub struct PasswordResetOtp {
    pub email_exists: bool,
    pub otp_code: String,
    pub expires_at: Instant,
    pub attempts: u8,
    pub last_sent_at: Instant,
}

#[derive(Debug, Clone)]
pub struct LoginAttemptEntry {
    pub failures: u8,
    pub first_failed_at: Instant,
    pub locked_until: Option<Instant>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LinkPreviewResponse {
    pub ok: bool,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CachedLinkPreview {
    pub payload: LinkPreviewResponse,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, Serialize)]
pub struct GifItem {
    pub id: String,
    pub title: String,
    pub preview_url: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct GifSearchResponse {
    pub configured: bool,
    pub provider: String,
    pub items: Vec<GifItem>,
}

#[derive(Debug, Clone)]
pub struct CachedGifResult {
    pub payload: GifSearchResponse,
    pub expires_at: Instant,
}

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub ws_hub: Arc<WsHub>,
    pub http_client: reqwest::Client,
    pub mail_http_client: reqwest::Client,
    pub qr_sessions: Arc<RwLock<HashMap<String, QrSession>>>,
    pub pending_registrations: Arc<RwLock<HashMap<String, PendingRegistration>>>,
    pub password_reset_otps: Arc<RwLock<HashMap<String, PasswordResetOtp>>>,
    pub login_attempts: Arc<DashMap<String, LoginAttemptEntry>>,
    pub ip_rate_limits: Arc<DashMap<String, RateLimitEntry>>,
    pub link_preview_rate_limits: Arc<DashMap<Uuid, RateLimitEntry>>,
    pub token_invalidated_before: Arc<DashMap<Uuid, i64>>,
    pub active_dm_calls: Arc<DashMap<Uuid, ActiveDmCall>>,
    pub link_preview_cache: Arc<DashMap<String, CachedLinkPreview>>,
    pub gif_cache: Arc<DashMap<String, CachedGifResult>>,
}

fn format_wait_vi(seconds: u64) -> String {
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

impl AppState {
    fn evict_token_invalidations_if_needed(&self, now_ts: i64) {
        if self.token_invalidated_before.len() < MAX_TOKEN_INVALIDATION_ENTRIES {
            return;
        }
        let max_token_lifetime_secs = self
            .config
            .jwt_expiration_hours
            .saturating_mul(3600)
            .saturating_add(120);
        let cutoff = now_ts.saturating_sub(max_token_lifetime_secs);
        self.token_invalidated_before
            .retain(|_, ts| *ts == i64::MAX || *ts >= cutoff);

        while self.token_invalidated_before.len() >= MAX_TOKEN_INVALIDATION_ENTRIES {
            let oldest_key = self
                .token_invalidated_before
                .iter()
                .min_by_key(|entry| *entry.value())
                .map(|entry| *entry.key());
            let Some(key) = oldest_key else {
                break;
            };
            self.token_invalidated_before.remove(&key);
        }
    }

    pub fn invalidate_user_tokens(&self, user_id: Uuid) {
        let now_ts = Utc::now().timestamp();
        let threshold = now_ts.saturating_add(1);
        if !self.token_invalidated_before.contains_key(&user_id) {
            self.evict_token_invalidations_if_needed(now_ts);
        }
        self.token_invalidated_before.insert(user_id, threshold);
    }

    pub fn invalidate_user_tokens_permanently(&self, user_id: Uuid) {
        let now_ts = Utc::now().timestamp();
        if !self.token_invalidated_before.contains_key(&user_id) {
            self.evict_token_invalidations_if_needed(now_ts);
        }
        self.token_invalidated_before.insert(user_id, i64::MAX);
    }

    pub fn min_valid_token_iat(&self, user_id: Uuid) -> Option<i64> {
        self.token_invalidated_before
            .get(&user_id)
            .map(|entry| *entry.value())
    }

    pub fn ensure_token_not_revoked(&self, user_id: Uuid, claims_iat: usize) -> AppResult<()> {
        if let Some(min_iat) = self.token_invalidated_before.get(&user_id) {
            let iat_i64 = i64::try_from(claims_iat).unwrap_or(i64::MAX - 1);
            if iat_i64 < *min_iat.value() {
                return Err(AppError::Unauthorized(
                    "Phiên đăng nhập đã hết hiệu lực, vui lòng đăng nhập lại.".to_string(),
                ));
            }
        }
        Ok(())
    }

    pub fn check_ip_rate_limit(
        &self,
        key: &str,
        max_requests: u32,
        window: Duration,
    ) -> AppResult<()> {
        let now = Instant::now();
        if let Some(mut existing) = self.ip_rate_limits.get_mut(key) {
            let elapsed = now.duration_since(existing.window_started_at);
            if elapsed >= window {
                existing.count = 1;
                existing.window_started_at = now;
                return Ok(());
            }
            if existing.count >= max_requests {
                let remain = window.saturating_sub(elapsed).as_secs().max(1);
                return Err(AppError::TooManyRequests(format!(
                    "Bạn thao tác quá nhiều lần. Vui lòng thử lại sau {}.",
                    format_wait_vi(remain)
                )));
            }
            existing.count = existing.count.saturating_add(1);
            return Ok(());
        }

        if self.ip_rate_limits.len() >= MAX_RATE_LIMIT_ENTRIES {
            let max_ttl = window.max(Duration::from_secs(10 * 60));
            self.ip_rate_limits
                .retain(|_, v| now.duration_since(v.window_started_at) < max_ttl);
            while self.ip_rate_limits.len() >= MAX_RATE_LIMIT_ENTRIES {
                let oldest_key = self
                    .ip_rate_limits
                    .iter()
                    .min_by_key(|entry| entry.value().window_started_at)
                    .map(|entry| entry.key().clone());
                let Some(old_k) = oldest_key else {
                    break;
                };
                self.ip_rate_limits.remove(&old_k);
            }
        }

        self.ip_rate_limits.insert(
            key.to_string(),
            RateLimitEntry {
                count: 1,
                window_started_at: now,
            },
        );
        Ok(())
    }

    pub fn check_link_preview_rate_limit(
        &self,
        user_id: Uuid,
        max_requests: u32,
        window: Duration,
    ) -> AppResult<()> {
        let now = Instant::now();
        if let Some(mut existing) = self.link_preview_rate_limits.get_mut(&user_id) {
            let elapsed = now.duration_since(existing.window_started_at);
            if elapsed >= window {
                existing.count = 1;
                existing.window_started_at = now;
                return Ok(());
            }
            if existing.count >= max_requests {
                let remain = window.saturating_sub(elapsed).as_secs().max(1);
                return Err(AppError::TooManyRequests(format!(
                    "Bạn yêu cầu xem trước liên kết quá nhanh. Vui lòng thử lại sau {}.",
                    format_wait_vi(remain)
                )));
            }
            existing.count = existing.count.saturating_add(1);
            return Ok(());
        }

        if self.link_preview_rate_limits.len() >= MAX_RATE_LIMIT_ENTRIES {
            self.link_preview_rate_limits
                .retain(|_, v| now.duration_since(v.window_started_at) < window);
            while self.link_preview_rate_limits.len() >= MAX_RATE_LIMIT_ENTRIES {
                let oldest_key = self
                    .link_preview_rate_limits
                    .iter()
                    .min_by_key(|entry| entry.value().window_started_at)
                    .map(|entry| *entry.key());
                let Some(old_k) = oldest_key else {
                    break;
                };
                self.link_preview_rate_limits.remove(&old_k);
            }
        }

        self.link_preview_rate_limits.insert(
            user_id,
            RateLimitEntry {
                count: 1,
                window_started_at: now,
            },
        );
        Ok(())
    }
}
