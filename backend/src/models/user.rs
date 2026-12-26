use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

pub fn resolve_effective_custom_status(
    text: String,
    emoji: String,
    expires_at: Option<DateTime<Utc>>,
) -> (String, String, Option<DateTime<Utc>>) {
    if expires_at.is_some_and(|exp| exp < Utc::now()) {
        (String::new(), String::new(), None)
    } else {
        (text, emoji, expires_at)
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub username: String,
    pub email: String,
    pub password_hash: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub banner_color: String,
    pub bio: String,
    pub pronouns: String,
    pub status: String,
    pub custom_status_text: String,
    pub custom_status_emoji: String,
    pub custom_status_expires_at: Option<DateTime<Utc>>,
    pub profile_accent_color: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UserResponse {
    pub id: Uuid,
    pub username: String,
    pub email: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub banner_color: String,
    pub bio: String,
    pub pronouns: String,
    pub status: String,
    pub custom_status_text: String,
    pub custom_status_emoji: String,
    pub custom_status_expires_at: Option<DateTime<Utc>>,
    pub profile_accent_color: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<User> for UserResponse {
    fn from(user: User) -> Self {
        let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
            resolve_effective_custom_status(
                user.custom_status_text,
                user.custom_status_emoji,
                user.custom_status_expires_at,
            );
        Self {
            id: user.id,
            username: user.username,
            email: user.email,
            display_name: user.display_name,
            avatar_url: user.avatar_url,
            banner_url: user.banner_url,
            banner_color: user.banner_color,
            bio: user.bio,
            pronouns: user.pronouns,
            status: user.status,
            custom_status_text,
            custom_status_emoji,
            custom_status_expires_at,
            profile_accent_color: user.profile_accent_color,
            created_at: user.created_at,
            updated_at: user.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UserActivity {
    pub name: String,
    pub started_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicUserProfile {
    pub id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub banner_color: String,
    pub bio: String,
    pub pronouns: String,
    pub status: String,
    pub custom_status_text: String,
    pub custom_status_emoji: String,
    pub custom_status_expires_at: Option<DateTime<Utc>>,
    pub profile_accent_color: String,
    pub activity: Option<UserActivity>,
    pub created_at: DateTime<Utc>,
}

impl PublicUserProfile {
    pub fn from_user(
        user: User,
        effective_status: String,
        activity: Option<UserActivity>,
    ) -> Self {
        let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
            resolve_effective_custom_status(
                user.custom_status_text,
                user.custom_status_emoji,
                user.custom_status_expires_at,
            );
        Self {
            id: user.id,
            username: user.username,
            display_name: user.display_name,
            avatar_url: user.avatar_url,
            banner_url: user.banner_url,
            banner_color: user.banner_color,
            bio: user.bio,
            pronouns: user.pronouns,
            status: effective_status,
            custom_status_text,
            custom_status_emoji,
            custom_status_expires_at,
            profile_accent_color: user.profile_accent_color,
            activity,
            created_at: user.created_at,
        }
    }
}
