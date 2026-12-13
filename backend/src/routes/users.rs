use anyhow::anyhow;
use axum::{
    extract::{Multipart, Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::PgPool;
use std::sync::Arc;
use uuid::Uuid;

use crate::{
    auth::{extractor::AuthUser, jwt, password},
    error::{AppError, AppResult},
    models::user::{resolve_effective_custom_status, PublicUserProfile, User, UserResponse},
    state::AppState,
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

const MAX_BANNER_BYTES: usize = 5 * 1024 * 1024;

const USER_SELECT_COLUMNS: &str = "id, username, email, password_hash, display_name, avatar_url, \
    banner_url, banner_color, bio, pronouns, status, custom_status_text, custom_status_emoji, \
    custom_status_expires_at, profile_accent_color, created_at, updated_at";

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
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub banner_url: Option<Option<String>>,
    pub banner_color: Option<String>,
    pub bio: Option<String>,
    pub pronouns: Option<String>,
    pub status: Option<String>,
    pub custom_status_text: Option<String>,
    pub custom_status_emoji: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub custom_status_expires_at: Option<Option<DateTime<Utc>>>,
    pub profile_accent_color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangeUsernameRequest {
    pub new_username: String,
    pub current_password: String,
}

#[derive(Debug, Deserialize)]
pub struct DeleteAccountRequest {
    pub current_password: String,
    pub confirm_username: String,
}

#[derive(Debug, Serialize)]
pub struct ActionMessageResponse {
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct UsernameUpdateResponse {
    pub user: UserResponse,
    pub token: String,
}

fn validate_image_url(raw: &str, field_name: &str) -> AppResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 1024 || (!trimmed.starts_with("https://") && !trimmed.starts_with("http://"))
    {
        return Err(AppError::BadRequest(format!(
            "Đường dẫn {field_name} không hợp lệ."
        )));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_hex_color(raw: &str, field_name: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let hex_body = trimmed.strip_prefix('#').unwrap_or("");
    let is_valid_len = hex_body.len() == 3 || hex_body.len() == 6;
    if !trimmed.starts_with('#')
        || !is_valid_len
        || !hex_body.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err(AppError::BadRequest(format!(
            "Mã màu {field_name} không hợp lệ (cần dạng #RGB hoặc #RRGGBB)."
        )));
    }
    Ok(trimmed.to_ascii_lowercase())
}

fn validate_username_format(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let char_count = trimmed.chars().count();
    if !(3..=24).contains(&char_count) {
        return Err(AppError::BadRequest(
            "Tên đăng nhập phải từ 3 đến 24 ký tự.".to_string(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
    {
        return Err(AppError::BadRequest(
            "Tên đăng nhập chỉ được chứa chữ thường (a-z), số (0-9), dấu gạch dưới (_) và dấu chấm (.)."
                .to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn resolve_banner_extension(content_type: &str, filename: &str) -> Option<&'static str> {
    let mime = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match mime.as_str() {
        "image/png" => return Some("png"),
        "image/jpeg" | "image/jpg" => return Some("jpg"),
        "image/webp" => return Some("webp"),
        "image/gif" => return Some("gif"),
        _ => {}
    }

    let ext = filename.rsplit('.').next()?.trim().to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("png"),
        "jpg" | "jpeg" => Some("jpg"),
        "webp" => Some("webp"),
        "gif" => Some("gif"),
        _ => None,
    }
}

fn spawn_profile_updated_broadcast(pool: PgPool, ws_hub: Arc<WsHub>, user: &User) {
    let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
        resolve_effective_custom_status(
            user.custom_status_text.clone(),
            user.custom_status_emoji.clone(),
            user.custom_status_expires_at,
        );

    let event = ServerWsEvent::UserProfileUpdated {
        user_id: user.id,
        username: user.username.clone(),
        display_name: user.display_name.clone(),
        avatar_url: user.avatar_url.clone(),
        banner_url: user.banner_url.clone(),
        banner_color: user.banner_color.clone(),
        bio: user.bio.clone(),
        pronouns: user.pronouns.clone(),
        status: user.status.clone(),
        custom_status_text,
        custom_status_emoji,
        custom_status_expires_at,
        profile_accent_color: user.profile_accent_color.clone(),
    };

    let updated_id = user.id;
    tokio::spawn(async move {
        match sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT DISTINCT sm2.user_id
            FROM server_members sm1
            INNER JOIN server_members sm2 ON sm2.server_id = sm1.server_id
            WHERE sm1.user_id = $1
            UNION
            SELECT CASE
                WHEN user_low_id = $1 THEN user_high_id
                ELSE user_low_id
            END AS peer_id
            FROM friendships
            WHERE status = 'accepted'
              AND (user_low_id = $1 OR user_high_id = $1)
            UNION
            SELECT $1::uuid
            "#,
        )
        .bind(updated_id)
        .fetch_all(&pool)
        .await
        {
            Ok(recipient_ids) => {
                ws_hub.broadcast_to_users(&recipient_ids, &event);
            }
            Err(err) => {
                tracing::warn!(
                    user_id = %updated_id,
                    error = %err,
                    "Async UserProfileUpdated broadcast failed"
                );
            }
        }
    });
}

async fn load_user_by_id(pool: &PgPool, user_id: Uuid) -> AppResult<User> {
    let query_sql = format!("SELECT {USER_SELECT_COLUMNS} FROM users WHERE id = $1");
    sqlx::query_as::<_, User>(&query_sql)
        .bind(user_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy người dùng.".to_string()))
}

pub async fn get_user_profile(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(target_user_id): Path<Uuid>,
) -> AppResult<Json<PublicUserProfile>> {
    let user = load_user_by_id(&state.pool, target_user_id).await?;
    let effective_status = if user.id == auth_user.user_id
        || (state.ws_hub.is_user_online(user.id) && user.status != "offline")
    {
        user.status.clone()
    } else {
        "offline".to_string()
    };

    Ok(Json(PublicUserProfile::from_user(user, effective_status)))
}

pub async fn update_me(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<UpdateProfileRequest>,
) -> AppResult<Json<UserResponse>> {
    let existing = load_user_by_id(&state.pool, auth_user.user_id).await?;

    let next_display_name = match payload.display_name {
        None => existing.display_name,
        Some(None) => None,
        Some(Some(raw)) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > 32 {
                return Err(AppError::BadRequest(
                    "Tên hiển thị phải từ 1 đến 32 ký tự.".to_string(),
                ));
            } else {
                Some(trimmed)
            }
        }
    };

    let next_avatar_url = match payload.avatar_url {
        None => existing.avatar_url,
        Some(None) => None,
        Some(Some(raw)) => validate_image_url(&raw, "ảnh đại diện")?,
    };

    let next_banner_url = match payload.banner_url {
        None => existing.banner_url,
        Some(None) => None,
        Some(Some(raw)) => validate_image_url(&raw, "ảnh bìa")?,
    };

    let next_banner_color = match payload.banner_color {
        None => existing.banner_color,
        Some(raw) => validate_hex_color(&raw, "ảnh bìa")?,
    };

    let next_profile_accent_color = match payload.profile_accent_color {
        None => existing.profile_accent_color,
        Some(raw) => validate_hex_color(&raw, "nhấn hồ sơ")?,
    };

    let next_bio = match payload.bio {
        None => existing.bio,
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 190 {
                return Err(AppError::BadRequest(
                    "Giới thiệu bản thân không được vượt quá 190 ký tự.".to_string(),
                ));
            }
            trimmed
        }
    };

    let next_pronouns = match payload.pronouns {
        None => existing.pronouns,
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 40 {
                return Err(AppError::BadRequest(
                    "Danh xưng không được vượt quá 40 ký tự.".to_string(),
                ));
            }
            trimmed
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

    let next_custom_status_text = match payload.custom_status_text {
        None => existing.custom_status_text,
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 128 {
                return Err(AppError::BadRequest(
                    "Trạng thái tùy chỉnh không được vượt quá 128 ký tự.".to_string(),
                ));
            }
            trimmed
        }
    };

    let next_custom_status_emoji = match payload.custom_status_emoji {
        None => existing.custom_status_emoji,
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 16 {
                return Err(AppError::BadRequest(
                    "Biểu tượng trạng thái không được vượt quá 16 ký tự.".to_string(),
                ));
            }
            trimmed
        }
    };

    let next_custom_status_expires_at =
        if next_custom_status_text.is_empty() && next_custom_status_emoji.is_empty() {
            None
        } else {
            match payload.custom_status_expires_at {
                None => existing.custom_status_expires_at,
                Some(explicit) => explicit,
            }
        };

    let update_sql = format!(
        r#"
        UPDATE users
        SET display_name = $2,
            avatar_url = $3,
            banner_url = $4,
            banner_color = $5,
            bio = $6,
            pronouns = $7,
            status = $8,
            custom_status_text = $9,
            custom_status_emoji = $10,
            custom_status_expires_at = $11,
            profile_accent_color = $12,
            updated_at = NOW()
        WHERE id = $1
        RETURNING {USER_SELECT_COLUMNS}
        "#
    );

    let updated = sqlx::query_as::<_, User>(&update_sql)
        .bind(auth_user.user_id)
        .bind(&next_display_name)
        .bind(&next_avatar_url)
        .bind(&next_banner_url)
        .bind(&next_banner_color)
        .bind(&next_bio)
        .bind(&next_pronouns)
        .bind(&next_status)
        .bind(&next_custom_status_text)
        .bind(&next_custom_status_emoji)
        .bind(next_custom_status_expires_at)
        .bind(&next_profile_accent_color)
        .fetch_one(&state.pool)
        .await?;

    state.ws_hub.update_voice_profile(
        updated.id,
        updated.display_name.clone(),
        updated.avatar_url.clone(),
    );
    spawn_profile_updated_broadcast(state.pool.clone(), state.ws_hub.clone(), &updated);

    Ok(Json(updated.into()))
}

pub async fn upload_banner(
    State(state): State<AppState>,
    auth_user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<UserResponse>> {
    let supabase_url = state
        .config
        .supabase_url
        .as_deref()
        .ok_or_else(|| AppError::Internal(anyhow!("SUPABASE_URL is not configured")))?;
    let service_key = state
        .config
        .supabase_service_key
        .as_deref()
        .ok_or_else(|| AppError::Internal(anyhow!("SUPABASE_SERVICE_KEY is not configured")))?;

    let mut file_data: Option<(String, String, axum::body::Bytes)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| AppError::BadRequest(format!("Dữ liệu ảnh bìa không hợp lệ: {err}")))?
    {
        if field.name() == Some("file") {
            let original_name = field.file_name().unwrap_or("banner.png").to_string();
            let content_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            let bytes = field
                .bytes()
                .await
                .map_err(|err| AppError::BadRequest(format!("Không thể đọc tệp ảnh bìa: {err}")))?;
            file_data = Some((original_name, content_type, bytes));
            break;
        }
    }

    let (original_name, content_type, bytes) = file_data
        .ok_or_else(|| AppError::BadRequest("Vui lòng chọn tệp ảnh bìa để tải lên.".to_string()))?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest(
            "Tệp ảnh bìa không được để trống.".to_string(),
        ));
    }
    if bytes.len() > MAX_BANNER_BYTES {
        return Err(AppError::BadRequest(
            "Ảnh bìa không được vượt quá 5MB.".to_string(),
        ));
    }

    let ext = resolve_banner_extension(&content_type, &original_name).ok_or_else(|| {
        AppError::BadRequest("Ảnh bìa chỉ hỗ trợ định dạng PNG, JPG, WEBP hoặc GIF.".to_string())
    })?;
    let canonical_mime = match ext {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    };

    let object_path = format!("banners/{}/{}.{}", auth_user.user_id, Uuid::new_v4(), ext);
    let bucket = &state.config.supabase_bucket;
    let upload_url = format!("{supabase_url}/storage/v1/object/{bucket}/{object_path}");
    let public_url = format!("{supabase_url}/storage/v1/object/public/{bucket}/{object_path}");

    let response = state
        .http_client
        .post(&upload_url)
        .header("apikey", service_key)
        .header("Authorization", format!("Bearer {service_key}"))
        .header("Content-Type", canonical_mime)
        .header("x-upsert", "true")
        .body(bytes)
        .send()
        .await
        .map_err(|err| AppError::Internal(anyhow!("Failed to connect to storage: {err}")))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        tracing::error!(status = %status, body = %body, "Supabase Storage banner upload failed");
        return Err(AppError::Internal(anyhow!(
            "Failed to upload banner to storage (status {status})"
        )));
    }

    let update_sql = format!(
        r#"
        UPDATE users
        SET banner_url = $2,
            updated_at = NOW()
        WHERE id = $1
        RETURNING {USER_SELECT_COLUMNS}
        "#
    );
    let updated = sqlx::query_as::<_, User>(&update_sql)
        .bind(auth_user.user_id)
        .bind(&public_url)
        .fetch_one(&state.pool)
        .await?;

    spawn_profile_updated_broadcast(state.pool.clone(), state.ws_hub.clone(), &updated);
    Ok(Json(updated.into()))
}

pub async fn change_password(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ChangePasswordRequest>,
) -> AppResult<Json<ActionMessageResponse>> {
    if payload.current_password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập mật khẩu hiện tại.".to_string(),
        ));
    }
    if payload.new_password.chars().count() < 8 {
        return Err(AppError::BadRequest(
            "Mật khẩu mới phải có ít nhất 8 ký tự.".to_string(),
        ));
    }

    let user = load_user_by_id(&state.pool, auth_user.user_id).await?;
    let valid = password::verify_password(payload.current_password, user.password_hash).await?;
    if !valid {
        return Err(AppError::BadRequest(
            "Mật khẩu hiện tại không chính xác.".to_string(),
        ));
    }

    let new_hash = password::hash_password(payload.new_password).await?;
    sqlx::query(
        r#"
        UPDATE users
        SET password_hash = $2,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(auth_user.user_id)
    .bind(&new_hash)
    .execute(&state.pool)
    .await?;

    Ok(Json(ActionMessageResponse {
        message: "Đã đổi mật khẩu thành công.".to_string(),
    }))
}

pub async fn change_username(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ChangeUsernameRequest>,
) -> AppResult<Json<UsernameUpdateResponse>> {
    if payload.current_password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập mật khẩu hiện tại.".to_string(),
        ));
    }

    let next_username = validate_username_format(&payload.new_username)?;
    let user = load_user_by_id(&state.pool, auth_user.user_id).await?;
    let valid = password::verify_password(payload.current_password, user.password_hash).await?;
    if !valid {
        return Err(AppError::BadRequest(
            "Mật khẩu hiện tại không chính xác.".to_string(),
        ));
    }

    let duplicate_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2)",
    )
    .bind(&next_username)
    .bind(auth_user.user_id)
    .fetch_one(&state.pool)
    .await?;

    if duplicate_exists {
        return Err(AppError::Conflict(
            "Tên đăng nhập này đã có người sử dụng.".to_string(),
        ));
    }

    let update_sql = format!(
        r#"
        UPDATE users
        SET username = $2,
            updated_at = NOW()
        WHERE id = $1
        RETURNING {USER_SELECT_COLUMNS}
        "#
    );
    let updated = sqlx::query_as::<_, User>(&update_sql)
        .bind(auth_user.user_id)
        .bind(&next_username)
        .fetch_one(&state.pool)
        .await?;

    let token = jwt::create_token(
        updated.id,
        &updated.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
    )?;

    spawn_profile_updated_broadcast(state.pool.clone(), state.ws_hub.clone(), &updated);

    Ok(Json(UsernameUpdateResponse {
        user: updated.into(),
        token,
    }))
}

pub async fn delete_account(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<DeleteAccountRequest>,
) -> AppResult<Json<ActionMessageResponse>> {
    if payload.current_password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập mật khẩu hiện tại để xác nhận.".to_string(),
        ));
    }

    let user = load_user_by_id(&state.pool, auth_user.user_id).await?;
    if payload.confirm_username.trim() != user.username {
        return Err(AppError::BadRequest(
            "Tên đăng nhập xác nhận không khớp với tài khoản hiện tại.".to_string(),
        ));
    }

    let valid = password::verify_password(payload.current_password, user.password_hash).await?;
    if !valid {
        return Err(AppError::BadRequest(
            "Mật khẩu hiện tại không chính xác.".to_string(),
        ));
    }

    let owns_server: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM servers WHERE owner_id = $1)")
            .bind(auth_user.user_id)
            .fetch_one(&state.pool)
            .await?;

    if owns_server {
        return Err(AppError::BadRequest(
            "Bạn đang là chủ sở hữu của ít nhất một máy chủ. Vui lòng xóa hoặc chuyển quyền sở hữu máy chủ trước khi xóa tài khoản."
                .to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    let owns_server_tx: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM servers WHERE owner_id = $1)")
            .bind(auth_user.user_id)
            .fetch_one(&mut *tx)
            .await?;

    if owns_server_tx {
        return Err(AppError::BadRequest(
            "Bạn đang là chủ sở hữu của ít nhất một máy chủ. Vui lòng xóa hoặc chuyển quyền sở hữu máy chủ trước khi xóa tài khoản."
                .to_string(),
        ));
    }

    let result = sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy tài khoản cần xóa.".to_string(),
        ));
    }

    tx.commit().await?;
    let _ = state.ws_hub.remove_voice_state(auth_user.user_id);

    Ok(Json(ActionMessageResponse {
        message: "Tài khoản của bạn đã được xóa vĩnh viễn.".to_string(),
    }))
}
