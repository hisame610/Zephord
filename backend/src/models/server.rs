use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::models::channel::ChannelWithMeta;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Server {
    pub id: Uuid,
    pub name: String,
    pub icon_url: Option<String>,
    pub owner_id: Uuid,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerWithChannels {
    #[serde(flatten)]
    pub server: Server,
    pub my_permissions: i64,
    pub channels: Vec<ChannelWithMeta>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerMemberResponse {
    pub user_id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub role: String,
    pub status: String,
    pub role_ids: Vec<Uuid>,
    pub role_color: Option<String>,
    pub timeout_until: Option<DateTime<Utc>>,
    pub server_muted: bool,
    pub server_deafened: bool,
}
