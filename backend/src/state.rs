use sqlx::PgPool;
use std::{collections::HashMap, sync::Arc, time::Instant};
use tokio::sync::RwLock;

use crate::{config::Config, routes::auth::AuthResponse, ws::hub::WsHub};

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

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub ws_hub: Arc<WsHub>,
    pub http_client: reqwest::Client,
    pub mail_http_client: reqwest::Client,
    pub qr_sessions: Arc<RwLock<HashMap<String, QrSession>>>,
    pub pending_registrations: Arc<RwLock<HashMap<String, PendingRegistration>>>,
}
