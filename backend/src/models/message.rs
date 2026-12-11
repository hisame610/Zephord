use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::models::attachment::Attachment;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct MessageRow {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub author_id: Uuid,
    pub content: String,
    pub edited_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub reply_to_id: Option<Uuid>,
    pub is_pinned: bool,
    pub pinned_at: Option<DateTime<Utc>>,
    pub pinned_by: Option<Uuid>,
    pub author_username: String,
    pub author_display_name: Option<String>,
    pub author_avatar_url: Option<String>,
    pub reply_to_author_display_name: Option<String>,
    pub reply_to_content: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessageAuthor {
    pub id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub role_color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessageReplyPreview {
    pub id: Uuid,
    pub author_display_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessageReactionSummary {
    pub emoji: String,
    pub count: i64,
    pub me_reacted: bool,
    pub user_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessageResponse {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub author_id: Uuid,
    pub content: String,
    pub edited_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub author: MessageAuthor,
    pub reply_to: Option<MessageReplyPreview>,
    pub is_pinned: bool,
    pub pinned_at: Option<DateTime<Utc>>,
    pub pinned_by: Option<Uuid>,
    pub reactions: Vec<MessageReactionSummary>,
    pub attachments: Vec<Attachment>,
}

impl MessageRow {
    pub fn into_response(
        self,
        reactions: Vec<MessageReactionSummary>,
        attachments: Vec<Attachment>,
        author_role_color: Option<String>,
    ) -> MessageResponse {
        let reply_to = match (
            self.reply_to_id,
            self.reply_to_author_display_name,
            self.reply_to_content,
        ) {
            (Some(id), Some(author_display_name), Some(content)) => Some(MessageReplyPreview {
                id,
                author_display_name,
                content,
            }),
            _ => None,
        };

        MessageResponse {
            id: self.id,
            channel_id: self.channel_id,
            author_id: self.author_id,
            content: self.content,
            edited_at: self.edited_at,
            created_at: self.created_at,
            author: MessageAuthor {
                id: self.author_id,
                username: self.author_username,
                display_name: self.author_display_name,
                avatar_url: self.author_avatar_url,
                role_color: author_role_color,
            },
            reply_to,
            is_pinned: self.is_pinned,
            pinned_at: self.pinned_at,
            pinned_by: self.pinned_by,
            reactions,
            attachments,
        }
    }
}
