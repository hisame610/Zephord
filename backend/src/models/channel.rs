use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Channel {
    pub id: Uuid,
    pub server_id: Uuid,
    #[sqlx(default)]
    pub category_id: Option<Uuid>,
    pub name: String,
    pub kind: String,
    pub topic: Option<String>,
    pub position: i32,
    #[sqlx(default)]
    pub slowmode_seconds: i32,
    #[sqlx(default)]
    pub is_private: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ChannelWithMeta {
    pub id: Uuid,
    pub server_id: Uuid,
    #[sqlx(default)]
    pub category_id: Option<Uuid>,
    pub name: String,
    pub kind: String,
    pub topic: Option<String>,
    pub position: i32,
    #[sqlx(default)]
    pub slowmode_seconds: i32,
    #[sqlx(default)]
    pub is_private: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub unread_count: i64,
    pub muted: bool,
    #[sqlx(default)]
    pub my_permissions: i64,
}

impl From<Channel> for ChannelWithMeta {
    fn from(channel: Channel) -> Self {
        Self {
            id: channel.id,
            server_id: channel.server_id,
            category_id: channel.category_id,
            name: channel.name,
            kind: channel.kind,
            topic: channel.topic,
            position: channel.position,
            slowmode_seconds: channel.slowmode_seconds,
            is_private: channel.is_private,
            created_at: channel.created_at,
            updated_at: channel.updated_at,
            unread_count: 0,
            muted: false,
            my_permissions: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CategoryResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub name: String,
    pub position: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CategoryPositionItem {
    pub id: Uuid,
    pub position: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelReorderItem {
    pub id: Uuid,
    pub position: i32,
    #[serde(default)]
    pub category_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ChannelReadStateResponse {
    pub channel_id: Uuid,
    pub last_read_at: DateTime<Utc>,
    pub muted: bool,
}
