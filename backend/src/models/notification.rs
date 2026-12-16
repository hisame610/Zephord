use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
pub struct NotificationActor {
    pub id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NotificationItemResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub server_name: String,
    pub channel_id: Uuid,
    pub channel_name: String,
    pub message_id: Uuid,
    pub kind: String,
    pub content_preview: String,
    pub is_read: bool,
    pub created_at: DateTime<Utc>,
    pub actor: NotificationActor,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ChannelUnreadStateItem {
    pub channel_id: Uuid,
    pub server_id: Uuid,
    pub has_unread: bool,
    pub mention_count: i64,
}
