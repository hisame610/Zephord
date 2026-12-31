use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::models::{attachment::Attachment, poll::PollSummary, thread::ThreadSummary};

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
    pub message_type: String,
    pub author_username: String,
    pub author_display_name: Option<String>,
    pub author_avatar_url: Option<String>,
    pub reply_to_author_display_name: Option<String>,
    pub reply_to_content: Option<String>,
    pub reply_to_message_type: Option<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_type: Option<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poll: Option<PollSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_summary: Option<ThreadSummary>,
}

impl MessageRow {
    pub fn into_response(
        self,
        reactions: Vec<MessageReactionSummary>,
        attachments: Vec<Attachment>,
        author_role_color: Option<String>,
        poll: Option<PollSummary>,
        thread_summary: Option<ThreadSummary>,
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
                message_type: self.reply_to_message_type.filter(|t| t != "default"),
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
            poll,
            thread_summary,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_row(reply_to_message_type: Option<&str>) -> MessageRow {
        MessageRow {
            id: Uuid::nil(),
            channel_id: Uuid::nil(),
            author_id: Uuid::nil(),
            content: "Trả lời".to_string(),
            edited_at: None,
            created_at: Utc::now(),
            reply_to_id: Some(Uuid::nil()),
            is_pinned: false,
            pinned_at: None,
            pinned_by: None,
            message_type: "default".to_string(),
            author_username: "user_a".to_string(),
            author_display_name: Some("User A".to_string()),
            author_avatar_url: None,
            reply_to_author_display_name: Some("User B".to_string()),
            reply_to_content: Some("Tối nay chơi gì?".to_string()),
            reply_to_message_type: reply_to_message_type.map(str::to_string),
        }
    }

    #[test]
    fn reply_preview_preserves_poll_message_type_and_omits_default() {
        let poll_reply =
            sample_row(Some("poll")).into_response(Vec::new(), Vec::new(), None, None, None);
        let poll_json = serde_json::to_value(&poll_reply).expect("serialize poll reply");
        assert_eq!(poll_json["reply_to"]["message_type"], "poll");
        assert!(poll_json.get("thread_summary").is_none());

        let default_reply =
            sample_row(Some("default")).into_response(Vec::new(), Vec::new(), None, None, None);
        let default_json = serde_json::to_value(&default_reply).expect("serialize normal reply");
        assert!(default_json["reply_to"].get("message_type").is_none());
        assert!(default_json.get("thread_summary").is_none());
    }

    #[test]
    fn message_response_serializes_thread_summary_when_present() {
        let now = Utc::now();
        let thread_id = Uuid::new_v4();
        let msg = sample_row(None).into_response(
            Vec::new(),
            Vec::new(),
            None,
            None,
            Some(ThreadSummary {
                id: thread_id,
                title: "Thảo luận chiến thuật".to_string(),
                message_count: 3,
                is_archived: false,
                is_locked: true,
                last_message_at: now,
            }),
        );
        let json = serde_json::to_value(&msg).expect("serialize message with thread_summary");
        assert_eq!(json["thread_summary"]["id"], thread_id.to_string());
        assert_eq!(json["thread_summary"]["title"], "Thảo luận chiến thuật");
        assert_eq!(json["thread_summary"]["message_count"], 3);
        assert_eq!(json["thread_summary"]["is_archived"], false);
        assert_eq!(json["thread_summary"]["is_locked"], true);
    }
}
