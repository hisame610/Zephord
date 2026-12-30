use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::models::{
    attachment::Attachment,
    message::MessageReactionSummary,
    user::PublicUserProfile,
};

#[derive(Debug, Clone, Serialize)]
pub struct FriendshipItemResponse {
    pub id: Uuid,
    pub peer: PublicUserProfile,
    pub requester_id: Uuid,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BlockedUserResponse {
    pub user: PublicUserProfile,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FriendsOverviewResponse {
    pub friends: Vec<FriendshipItemResponse>,
    pub incoming_requests: Vec<FriendshipItemResponse>,
    pub outgoing_requests: Vec<FriendshipItemResponse>,
    pub blocked_users: Vec<BlockedUserResponse>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveDmCallView {
    pub call_id: Uuid,
    pub dm_channel_id: Uuid,
    pub caller_id: Uuid,
    pub callee_id: Uuid,
    pub status: String,
    pub started_at: DateTime<Utc>,
    pub accepted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DmChannelResponse {
    pub id: Uuid,
    pub is_group: bool,
    pub name: Option<String>,
    pub owner_id: Option<Uuid>,
    pub icon_url: Option<String>,
    pub peer: Option<PublicUserProfile>,
    pub members: Vec<PublicUserProfile>,
    pub last_message_at: DateTime<Utc>,
    pub last_message_preview: Option<String>,
    pub unread_count: i64,
    pub is_blocked_by_me: bool,
    pub is_blocked_by_peer: bool,
    pub active_call: Option<ActiveDmCallView>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoveGroupDmMemberResponse {
    pub dm_channel_id: Uuid,
    pub user_id: Uuid,
    pub new_owner_id: Option<Uuid>,
    pub removed_by: Uuid,
    pub channel_deleted: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DmMessageReplyPreview {
    pub id: Uuid,
    pub sender_display_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DmMessageResponse {
    pub id: Uuid,
    pub dm_channel_id: Uuid,
    pub sender_id: Uuid,
    pub content: String,
    pub attachment_url: Option<String>,
    pub attachment_name: Option<String>,
    pub attachment_type: Option<String>,
    pub edited_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub pinned_at: Option<DateTime<Utc>>,
    pub pinned_by: Option<Uuid>,
    pub message_type: String,
    pub call_metadata: Option<serde_json::Value>,
    pub reply_to: Option<DmMessageReplyPreview>,
    pub reactions: Vec<MessageReactionSummary>,
    pub attachments: Vec<Attachment>,
}
