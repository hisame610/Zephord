use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ThreadSummary {
    pub id: Uuid,
    pub title: String,
    pub message_count: i32,
    pub is_archived: bool,
    pub is_locked: bool,
    pub last_message_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ThreadSummaryBatchRow {
    pub parent_message_id: Uuid,
    pub id: Uuid,
    pub title: String,
    pub message_count: i32,
    pub is_archived: bool,
    pub is_locked: bool,
    pub last_message_at: DateTime<Utc>,
}

impl From<ThreadSummaryBatchRow> for ThreadSummary {
    fn from(row: ThreadSummaryBatchRow) -> Self {
        Self {
            id: row.id,
            title: row.title,
            message_count: row.message_count,
            is_archived: row.is_archived,
            is_locked: row.is_locked,
            last_message_at: row.last_message_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ThreadResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub channel_id: Uuid,
    pub parent_message_id: Uuid,
    pub creator_id: Option<Uuid>,
    pub creator_username: Option<String>,
    pub creator_display_name: Option<String>,
    pub creator_nickname: Option<String>,
    pub creator_avatar_url: Option<String>,
    pub title: String,
    pub is_archived: bool,
    pub is_locked: bool,
    pub message_count: i32,
    pub last_message_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub archived_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ThreadMessageResponse {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub author_id: Option<Uuid>,
    pub author_username: Option<String>,
    pub author_display_name: Option<String>,
    pub author_nickname: Option<String>,
    pub author_avatar_url: Option<String>,
    pub content: String,
    pub created_at: DateTime<Utc>,
    pub edited_at: Option<DateTime<Utc>>,
}
