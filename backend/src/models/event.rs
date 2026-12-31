use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerEventResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub channel_id: Option<Uuid>,
    pub channel_name: Option<String>,
    pub channel_kind: Option<String>,
    pub creator_id: Option<Uuid>,
    pub creator_username: Option<String>,
    pub creator_display_name: Option<String>,
    pub creator_nickname: Option<String>,
    pub creator_avatar_url: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub status: String,
    pub rsvp_count: i64,
    pub user_rsvped: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerEventRsvpUser {
    pub user_id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub nickname: Option<String>,
    pub avatar_url: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerEventRsvpStatusResponse {
    pub event_id: Uuid,
    pub rsvp_count: i64,
    pub user_rsvped: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteServerEventResponse {
    pub deleted: bool,
    pub id: Uuid,
}
