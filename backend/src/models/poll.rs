use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
pub struct PollOptionSummary {
    pub id: Uuid,
    pub label: String,
    pub position: i16,
    pub vote_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PollSummary {
    pub id: Uuid,
    pub message_id: Uuid,
    pub channel_id: Uuid,
    pub server_id: Uuid,
    pub creator_id: Option<Uuid>,
    pub question: String,
    pub allow_multiple: bool,
    pub expires_at: Option<DateTime<Utc>>,
    pub closed_at: Option<DateTime<Utc>>,
    pub is_closed: bool,
    pub total_votes: i64,
    pub options: Vec<PollOptionSummary>,
    pub my_option_ids: Vec<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PollOptionCount {
    pub id: Uuid,
    pub vote_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PollVoteResponse {
    pub poll_id: Uuid,
    pub channel_id: Uuid,
    pub message_id: Uuid,
    pub total_votes: i64,
    pub options: Vec<PollOptionCount>,
    pub my_option_ids: Vec<Uuid>,
    pub closed_at: Option<DateTime<Utc>>,
    pub is_closed: bool,
}

pub fn is_poll_closed(
    closed_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> bool {
    closed_at.is_some() || expires_at.is_some_and(|exp| exp <= now)
}
