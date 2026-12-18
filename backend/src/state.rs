use chrono::{DateTime, Utc};
use dashmap::DashMap;
use serde::Serialize;
use sqlx::PgPool;
use std::{collections::HashMap, sync::Arc, time::Instant};
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::{config::Config, routes::auth::AuthResponse, ws::hub::WsHub};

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
    pub scanned_username: Option<String>,
    pub scanned_avatar_url: Option<String>,
    pub auth_payload: Option<AuthResponse>,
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
    pub link_preview_http_client: reqwest::Client,
    pub qr_sessions: Arc<RwLock<HashMap<String, QrSession>>>,
    pub pending_registrations: Arc<RwLock<HashMap<String, PendingRegistration>>>,
    pub active_dm_calls: Arc<DashMap<Uuid, ActiveDmCall>>,
    pub link_preview_cache: Arc<DashMap<String, CachedLinkPreview>>,
    pub gif_cache: Arc<DashMap<String, CachedGifResult>>,
}
