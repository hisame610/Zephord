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
pub const MAX_SLOWMODE_ENTRIES: usize = 10_000;
pub const MAX_SLOWMODE_SECONDS: u64 = 21_600;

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
    pub upload_rate_limits: Arc<DashMap<Uuid, RateLimitEntry>>,
    pub token_invalidated_before: Arc<DashMap<Uuid, i64>>,
    pub active_dm_calls: Arc<DashMap<Uuid, ActiveDmCall>>,
    pub link_preview_cache: Arc<DashMap<String, CachedLinkPreview>>,
    pub gif_cache: Arc<DashMap<String, CachedGifResult>>,
    pub slowmode_tracker: Arc<DashMap<(Uuid, Uuid), Instant>>,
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
        if !self.token_invalidated_before.contains_key(&user_id) {
            self.evict_token_invalidations_if_needed(now_ts);
        }
        self.token_invalidated_before
            .entry(user_id)
            .and_modify(|prev| {
                if *prev != i64::MAX {
                    *prev = now_ts.saturating_add(1).max(prev.saturating_add(1));
                }
            })
            .or_insert_with(|| now_ts.saturating_add(1));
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

    fn check_user_rate_limit(
        map: &DashMap<Uuid, RateLimitEntry>,
        user_id: Uuid,
        max_requests: u32,
        window: Duration,
        action_label: &str,
    ) -> AppResult<()> {
        let now = Instant::now();
        if let Some(mut existing) = map.get_mut(&user_id) {
            let elapsed = now.duration_since(existing.window_started_at);
            if elapsed >= window {
                existing.count = 1;
                existing.window_started_at = now;
                return Ok(());
            }
            if existing.count >= max_requests {
                let remain = window.saturating_sub(elapsed).as_secs().max(1);
                return Err(AppError::TooManyRequests(format!(
                    "Bạn {action_label} quá nhanh. Vui lòng thử lại sau {}.",
                    format_wait_vi(remain)
                )));
            }
            existing.count = existing.count.saturating_add(1);
            return Ok(());
        }

        if map.len() >= MAX_RATE_LIMIT_ENTRIES {
            map.retain(|_, v| now.duration_since(v.window_started_at) < window);
            while map.len() >= MAX_RATE_LIMIT_ENTRIES {
                let oldest_key = map
                    .iter()
                    .min_by_key(|entry| entry.value().window_started_at)
                    .map(|entry| *entry.key());
                let Some(old_k) = oldest_key else {
                    break;
                };
                map.remove(&old_k);
            }
        }

        map.insert(
            user_id,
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
        Self::check_user_rate_limit(
            &self.link_preview_rate_limits,
            user_id,
            max_requests,
            window,
            "yêu cầu xem trước liên kết",
        )
    }

    pub fn check_upload_rate_limit(
        &self,
        user_id: Uuid,
        max_requests: u32,
        window: Duration,
    ) -> AppResult<()> {
        Self::check_user_rate_limit(
            &self.upload_rate_limits,
            user_id,
            max_requests,
            window,
            "tải tệp lên",
        )
    }

    pub fn check_and_record_slowmode_at(
        &self,
        channel_id: Uuid,
        user_id: Uuid,
        slowmode_seconds: i32,
        now: Instant,
    ) -> AppResult<()> {
        if slowmode_seconds <= 0 {
            return Ok(());
        }

        let window = Duration::from_secs(slowmode_seconds as u64);
        let key = (channel_id, user_id);

        if let Some(mut last_sent_at) = self.slowmode_tracker.get_mut(&key) {
            let elapsed = now
                .checked_duration_since(*last_sent_at)
                .unwrap_or(Duration::ZERO);
            if elapsed < window {
                let remaining = window - elapsed;
                let retry_after_secs = if remaining.subsec_nanos() > 0 {
                    remaining.as_secs().saturating_add(1).max(1)
                } else {
                    remaining.as_secs().max(1)
                };
                return Err(AppError::SlowmodeLimited { retry_after_secs });
            }
            *last_sent_at = now;
            return Ok(());
        }

        if self.slowmode_tracker.len() >= MAX_SLOWMODE_ENTRIES {
            let max_ttl = Duration::from_secs(MAX_SLOWMODE_SECONDS);
            self.slowmode_tracker.retain(|_, ts| {
                now.checked_duration_since(*ts)
                    .unwrap_or(Duration::ZERO)
                    < max_ttl
            });
            while self.slowmode_tracker.len() >= MAX_SLOWMODE_ENTRIES {
                let oldest_key = self
                    .slowmode_tracker
                    .iter()
                    .min_by_key(|entry| *entry.value())
                    .map(|entry| *entry.key());
                let Some(old_k) = oldest_key else {
                    break;
                };
                self.slowmode_tracker.remove(&old_k);
            }
        }

        self.slowmode_tracker.insert(key, now);
        Ok(())
    }

    pub fn check_and_record_slowmode(
        &self,
        channel_id: Uuid,
        user_id: Uuid,
        slowmode_seconds: i32,
    ) -> AppResult<()> {
        self.check_and_record_slowmode_at(channel_id, user_id, slowmode_seconds, Instant::now())
    }

    pub fn clear_channel_slowmode(&self, channel_id: Uuid) {
        self.slowmode_tracker
            .retain(|(ch_id, _), _| *ch_id != channel_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    fn build_test_state() -> AppState {
        let config = Config {
            database_url: "postgres://postgres:postgres@127.0.0.1:5432/zephord_test".to_string(),
            jwt_secret: "0123456789abcdef0123456789abcdef".to_string(),
            jwt_expiration_hours: 168,
            bind_addr: "127.0.0.1:0".to_string(),
            cors_origins: None,
            livekit_url: "wss://example.livekit.cloud".to_string(),
            livekit_api_key: "key".to_string(),
            livekit_api_secret: "secret".to_string(),
            supabase_url: None,
            supabase_service_key: None,
            supabase_bucket: "attachments".to_string(),
            mail_webhook_url: None,
            mail_webhook_secret: None,
            mail_sender_name: "Zephord".to_string(),
            klipy_api_key: None,
            giphy_api_key: None,
            is_production: false,
        };

        AppState {
            pool: PgPoolOptions::new()
                .connect_lazy(&config.database_url)
                .expect("lazy pool"),
            config: Arc::new(config),
            ws_hub: Arc::new(WsHub::new()),
            http_client: reqwest::Client::new(),
            mail_http_client: reqwest::Client::new(),
            qr_sessions: Arc::new(RwLock::new(HashMap::new())),
            pending_registrations: Arc::new(RwLock::new(HashMap::new())),
            password_reset_otps: Arc::new(RwLock::new(HashMap::new())),
            login_attempts: Arc::new(DashMap::new()),
            ip_rate_limits: Arc::new(DashMap::new()),
            link_preview_rate_limits: Arc::new(DashMap::new()),
            upload_rate_limits: Arc::new(DashMap::new()),
            token_invalidated_before: Arc::new(DashMap::new()),
            active_dm_calls: Arc::new(DashMap::new()),
            link_preview_cache: Arc::new(DashMap::new()),
            gif_cache: Arc::new(DashMap::new()),
            slowmode_tracker: Arc::new(DashMap::new()),
        }
    }

    #[tokio::test]
    async fn invalidate_user_tokens_is_strictly_monotonic_and_preserves_permanent_revocation() {
        let state = build_test_state();
        let user_id = Uuid::new_v4();

        state.invalidate_user_tokens(user_id);
        let first_min_iat = state
            .min_valid_token_iat(user_id)
            .expect("first invalidation threshold");
        let first_token_iat = usize::try_from(first_min_iat).expect("positive iat");
        assert!(state
            .ensure_token_not_revoked(user_id, first_token_iat)
            .is_ok());

        state.invalidate_user_tokens(user_id);
        let second_min_iat = state
            .min_valid_token_iat(user_id)
            .expect("second invalidation threshold");
        assert!(
            second_min_iat > first_min_iat,
            "second invalidation ({second_min_iat}) must strictly exceed first ({first_min_iat})"
        );
        assert!(state
            .ensure_token_not_revoked(user_id, first_token_iat)
            .is_err());

        state.invalidate_user_tokens_permanently(user_id);
        assert_eq!(state.min_valid_token_iat(user_id), Some(i64::MAX));

        state.invalidate_user_tokens(user_id);
        assert_eq!(state.min_valid_token_iat(user_id), Some(i64::MAX));
    }

    #[tokio::test]
    async fn slowmode_allows_first_blocks_second_with_ceil_retry_and_allows_after_expiry() {
        let state = build_test_state();
        let channel_id = Uuid::new_v4();
        let user_b = Uuid::new_v4();
        let user_c = Uuid::new_v4();
        let t0 = Instant::now();

        // Disabled slowmode (0s) never blocks
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_b, 0, t0)
            .is_ok());
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_b, 0, t0)
            .is_ok());

        // First message under 5s slowmode succeeds
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_b, 5, t0)
            .is_ok());

        // Other user on same channel is independent
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_c, 5, t0)
            .is_ok());

        // Second message 1.2s later is blocked with ceil(3.8) = 4s
        let err_early = state
            .check_and_record_slowmode_at(
                channel_id,
                user_b,
                5,
                t0 + Duration::from_millis(1_200),
            )
            .unwrap_err();
        match err_early {
            AppError::SlowmodeLimited { retry_after_secs } => assert_eq!(retry_after_secs, 4),
            other => panic!("expected SlowmodeLimited, got {other:?}"),
        }

        // Near expiry (4.95s later -> 0.05s left) still blocks with retry_after_secs = 1
        let err_near = state
            .check_and_record_slowmode_at(
                channel_id,
                user_b,
                5,
                t0 + Duration::from_millis(4_950),
            )
            .unwrap_err();
        match err_near {
            AppError::SlowmodeLimited { retry_after_secs } => assert_eq!(retry_after_secs, 1),
            other => panic!("expected SlowmodeLimited(1), got {other:?}"),
        }

        // Blocked attempts did NOT reset cooldown: at t0 + 5s message goes through
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_b, 5, t0 + Duration::from_secs(5))
            .is_ok());

        // Clearing channel slowmode frees entries immediately
        state.clear_channel_slowmode(channel_id);
        assert!(state
            .check_and_record_slowmode_at(channel_id, user_b, 5, t0 + Duration::from_secs(5))
            .is_ok());
    }

    #[tokio::test]
    async fn slowmode_tracker_enforces_hard_ram_cap() {
        let state = build_test_state();
        let channel_id = Uuid::new_v4();
        let base = Instant::now();

        for idx in 0..(MAX_SLOWMODE_ENTRIES + 25) {
            let uid = Uuid::from_u128((idx + 1) as u128);
            let ts = base + Duration::from_millis(idx as u64);
            assert!(state
                .check_and_record_slowmode_at(channel_id, uid, 60, ts)
                .is_ok());
        }

        assert!(
            state.slowmode_tracker.len() <= MAX_SLOWMODE_ENTRIES,
            "slowmode_tracker exceeded MAX_SLOWMODE_ENTRIES: {}",
            state.slowmode_tracker.len()
        );
    }
}
