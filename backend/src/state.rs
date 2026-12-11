use sqlx::PgPool;
use std::sync::Arc;

use crate::{config::Config, ws::hub::WsHub};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub ws_hub: Arc<WsHub>,
    pub http_client: reqwest::Client,
}
