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

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub ws_hub: Arc<WsHub>,
    pub http_client: reqwest::Client,
    pub qr_sessions: Arc<RwLock<HashMap<String, QrSession>>>,
}
