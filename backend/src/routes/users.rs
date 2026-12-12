use axum::{extract::State, Json};
use serde::{Deserialize, Deserializer};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::user::{User, UserResponse},
    state::AppState,
    ws::protocol::ServerWsEvent,
};

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct UpdateProfileRequest {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub display_name: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub avatar_url: Option<Option<String>>,
    pub status: Option<String>,
}

pub async fn update_me(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<UpdateProfileRequest>,
) -> AppResult<Json<UserResponse>> {
    let existing = sqlx::query_as::<_, User>(
        r#"
        SELECT id, username, email, password_hash, display_name, avatar_url, status, created_at, updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(auth_user.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let next_display_name = match payload.display_name {
        None => existing.display_name,
        Some(None) => None,
        Some(Some(raw)) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > 64 {
                return Err(AppError::BadRequest(
                    "Tên hiển thị không được vượt quá 64 ký tự.".to_string(),
                ));
            } else {
                Some(trimmed)
            }
        }
    };

    let next_avatar_url = match payload.avatar_url {
        None => existing.avatar_url,
        Some(None) => None,
        Some(Some(raw)) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                if trimmed.len() > 1024
                    || (!trimmed.starts_with("https://") && !trimmed.starts_with("http://"))
                {
                    return Err(AppError::BadRequest(
                        "Đường dẫn ảnh đại diện không hợp lệ.".to_string(),
                    ));
                }
                Some(trimmed)
            }
        }
    };

    let next_status = match payload.status {
        None => existing.status,
        Some(raw) => {
            let normalized = raw.trim().to_lowercase();
            match normalized.as_str() {
                "online" | "idle" | "dnd" | "offline" => normalized,
                _ => {
                    return Err(AppError::BadRequest(
                        "Trạng thái phải là: online, idle, dnd hoặc offline.".to_string(),
                    ));
                }
            }
        }
    };

    let updated = sqlx::query_as::<_, User>(
        r#"
        UPDATE users
        SET display_name = $2,
            avatar_url = $3,
            status = $4,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, username, email, password_hash, display_name, avatar_url, status, created_at, updated_at
        "#,
    )
    .bind(auth_user.user_id)
    .bind(&next_display_name)
    .bind(&next_avatar_url)
    .bind(&next_status)
    .fetch_one(&state.pool)
    .await?;

    state.ws_hub.update_voice_profile(
        updated.id,
        updated.display_name.clone(),
        updated.avatar_url.clone(),
    );

    let pool = state.pool.clone();
    let ws_hub = state.ws_hub.clone();
    let updated_id = updated.id;
    let display_name = updated.display_name.clone();
    let avatar_url = updated.avatar_url.clone();
    let status = updated.status.clone();

    tokio::spawn(async move {
        match sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT DISTINCT sm2.user_id
            FROM server_members sm1
            INNER JOIN server_members sm2 ON sm2.server_id = sm1.server_id
            WHERE sm1.user_id = $1
            UNION
            SELECT $1::uuid
            "#,
        )
        .bind(updated_id)
        .fetch_all(&pool)
        .await
        {
            Ok(recipient_ids) => {
                ws_hub.broadcast_to_users(
                    &recipient_ids,
                    &ServerWsEvent::UserProfileUpdated {
                        user_id: updated_id,
                        display_name,
                        avatar_url,
                        status,
                    },
                );
            }
            Err(err) => {
                tracing::warn!(user_id = %updated_id, error = %err, "Async UserProfileUpdated broadcast failed");
            }
        }
    });

    Ok(Json(updated.into()))
}
