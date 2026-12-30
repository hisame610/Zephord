use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::models::{channel::ChannelWithMeta, user::UserActivity};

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
    pub nickname: Option<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub banner_color: String,
    pub bio: String,
    pub pronouns: String,
    pub role: String,
    pub status: String,
    pub custom_status_text: String,
    pub custom_status_emoji: String,
    pub custom_status_expires_at: Option<DateTime<Utc>>,
    pub profile_accent_color: String,
    pub activity: Option<UserActivity>,
    pub created_at: DateTime<Utc>,
    pub role_ids: Vec<Uuid>,
    pub role_color: Option<String>,
    pub timeout_until: Option<DateTime<Utc>>,
    pub server_muted: bool,
    pub server_deafened: bool,
}
