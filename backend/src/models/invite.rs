use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Invite {
    pub code: String,
    pub server_id: Uuid,
    pub creator_id: Uuid,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct InviteResponse {
    pub code: String,
    pub server_id: Uuid,
    pub creator_id: Uuid,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub is_permanent: bool,
    pub hours_until_permanent: i64,
}

impl InviteResponse {
    pub fn from_invite(invite: Invite, hours_until_permanent: i64) -> Self {
        let is_permanent = invite.expires_at.is_none();
        Self {
            code: invite.code,
            server_id: invite.server_id,
            creator_id: invite.creator_id,
            max_uses: invite.max_uses,
            uses: invite.uses,
            expires_at: invite.expires_at,
            created_at: invite.created_at,
            is_permanent,
            hours_until_permanent,
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ServerInviteDetailResponse {
    pub code: String,
    pub server_id: Uuid,
    pub creator_id: Uuid,
    pub creator_username: String,
    pub creator_display_name: Option<String>,
    pub creator_avatar_url: Option<String>,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub is_permanent: bool,
}
