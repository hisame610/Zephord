use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerSound {
    pub id: Uuid,
    pub server_id: Uuid,
    pub name: String,
    pub emoji: String,
    pub audio_url: String,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}
