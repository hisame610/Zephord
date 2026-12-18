use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerEmoji {
    pub id: Uuid,
    pub server_id: Uuid,
    pub name: String,
    pub image_url: String,
    pub is_animated: bool,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MyServerEmoji {
    pub id: Uuid,
    pub server_id: Uuid,
    pub server_name: String,
    pub server_icon_url: Option<String>,
    pub name: String,
    pub image_url: String,
    pub is_animated: bool,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}
