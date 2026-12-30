use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ServerEmoji {
    pub id: Uuid,
    pub server_id: Uuid,
    pub name: String,
    pub image_url: String,
    #[allow(dead_code)]
    pub storage_path: Option<String>,
    pub animated: bool,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerEmojiResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub name: String,
    pub image_url: String,
    pub animated: bool,
    pub is_animated: bool,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

impl From<ServerEmoji> for ServerEmojiResponse {
    fn from(emoji: ServerEmoji) -> Self {
        Self {
            id: emoji.id,
            server_id: emoji.server_id,
            name: emoji.name,
            image_url: emoji.image_url,
            animated: emoji.animated,
            is_animated: emoji.animated,
            uploaded_by: emoji.uploaded_by,
            created_at: emoji.created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MyServerEmoji {
    pub id: Uuid,
    pub server_id: Uuid,
    pub server_name: String,
    pub server_icon_url: Option<String>,
    pub name: String,
    pub image_url: String,
    pub animated: bool,
    pub is_animated: bool,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}
