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
    routes::{
        auth::validate_username_format,
        dms::end_dm_calls_for_user,
        friends::check_block_relationship,
        uploads::{
            spawn_delete_supabase_object_if_owned, upload_object_to_supabase,
            validate_project_storage_url, validate_strict_image_bytes,
        },
    },
    state::AppState,
    ws::{handler::broadcast_activity_to_peers, hub::WsHub, protocol::ServerWsEvent},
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
pub struct ChangePasswordResponse {
    pub message: String,
    pub token: String,
}

#[derive(Debug, Serialize)]
pub struct UsernameUpdateResponse {
    pub user: UserResponse,
    pub token: String,
}

fn validate_image_url(
    config: &crate::config::Config,
    raw: &str,
    field_name: &str,
) -> AppResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let validated = validate_project_storage_url(config, trimmed, field_name)?;
    Ok(Some(validated))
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
            SELECT DISTINCT dcm2.user_id
            FROM dm_channel_members dcm1
            INNER JOIN dm_channel_members dcm2 ON dcm2.dm_channel_id = dcm1.dm_channel_id
            WHERE dcm1.user_id = $1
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
    let (user, blocked_by_me, blocked_by_target) = if target_user_id == auth_user.user_id {
        (load_user_by_id(&state.pool, target_user_id).await?, false, false)
    } else {
        let (user, (blocked_by_me, blocked_by_target)) = tokio::try_join!(
            load_user_by_id(&state.pool, target_user_id),
            check_block_relationship(&state.pool, auth_user.user_id, target_user_id),
        )?;
        (user, blocked_by_me, blocked_by_target)
    };

    let effective_status = if blocked_by_target {
        "offline".to_string()
    } else if user.id == auth_user.user_id
        || (state.ws_hub.is_user_online(user.id) && user.status != "offline")
    {
        user.status.clone()
    } else {
        "offline".to_string()
    };

    let activity = if blocked_by_target || blocked_by_me {
        None
    } else {
        state.ws_hub.get_visible_activity(user.id, &effective_status)
    };

    Ok(Json(PublicUserProfile::from_user(
        user,
        effective_status,
        activity,
    )))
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

    let old_avatar_url = existing.avatar_url.clone();
    let old_banner_url = existing.banner_url.clone();

    let next_avatar_url = match payload.avatar_url {
        None => existing.avatar_url,
        Some(None) => None,
        Some(Some(raw)) => validate_image_url(&state.config, &raw, "ảnh đại diện")?,
    };

    let next_banner_url = match payload.banner_url {
        None => existing.banner_url,
        Some(None) => None,
        Some(Some(raw)) => validate_image_url(&state.config, &raw, "ảnh bìa")?,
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

    let old_status = existing.status.clone();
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

    let uploads_prefix = format!("uploads/{}/", auth_user.user_id);
    let avatars_prefix = format!("avatars/{}/", auth_user.user_id);
    let banners_prefix = format!("banners/{}/", auth_user.user_id);

    if let Some(ref prev_avatar) = old_avatar_url {
        if updated.avatar_url.as_deref() != Some(prev_avatar.as_str()) {
            spawn_delete_supabase_object_if_owned(
                &state,
                prev_avatar,
                &[&uploads_prefix, &avatars_prefix],
            );
        }
    }
    if let Some(ref prev_banner) = old_banner_url {
        if updated.banner_url.as_deref() != Some(prev_banner.as_str()) {
            spawn_delete_supabase_object_if_owned(
                &state,
                prev_banner,
                &[&banners_prefix, &uploads_prefix],
            );
        }
    }

    state.ws_hub.update_voice_profile(
        updated.id,
        updated.display_name.clone(),
        updated.avatar_url.clone(),
    );
    spawn_profile_updated_broadcast(state.pool.clone(), state.ws_hub.clone(), &updated);

    let was_invisible = old_status == "offline";
    let is_invisible = updated.status == "offline";
    if was_invisible != is_invisible && state.ws_hub.is_user_online(updated.id) {
        if let Some(current_activity) = state.ws_hub.get_activity(updated.id) {
            let broadcast_activity = if is_invisible {
                None
            } else {
                Some(current_activity)
            };
            broadcast_activity_to_peers(
                &state.pool,
                &state.ws_hub,
                updated.id,
                broadcast_activity,
            )
            .await;
        }
    }

    Ok(Json(updated.into()))
}

pub async fn upload_banner(
    State(state): State<AppState>,
    auth_user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<UserResponse>> {
    if state.config.supabase_url.is_none() || state.config.supabase_service_key.is_none() {
        return Err(AppError::Internal(anyhow!(
            "Supabase Storage is not configured"
        )));
    }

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

    let (canonical_mime, ext, _) =
        validate_strict_image_bytes(&bytes, &original_name, &content_type, "Ảnh bìa")?;

    let old_banner_url: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT banner_url FROM users WHERE id = $1")
            .bind(auth_user.user_id)
            .fetch_optional(&state.pool)
            .await?
            .flatten();

    let object_path = format!("banners/{}/{}.{}", auth_user.user_id, Uuid::new_v4(), ext);
    let public_url = upload_object_to_supabase(&state, &object_path, canonical_mime, bytes).await?;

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

    if let Some(prev_banner) = old_banner_url {
        if prev_banner != public_url {
            let banners_prefix = format!("banners/{}/", auth_user.user_id);
            let uploads_prefix = format!("uploads/{}/", auth_user.user_id);
            spawn_delete_supabase_object_if_owned(
                &state,
                &prev_banner,
                &[&banners_prefix, &uploads_prefix],
            );
        }
    }

    spawn_profile_updated_broadcast(state.pool.clone(), state.ws_hub.clone(), &updated);
    Ok(Json(updated.into()))
}

pub async fn change_password(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ChangePasswordRequest>,
) -> AppResult<Json<ChangePasswordResponse>> {
    if payload.current_password.is_empty() {
        return Err(AppError::BadRequest(
            "Vui lòng nhập mật khẩu hiện tại.".to_string(),
        ));
    }
    let new_pw_len = payload.new_password.chars().count();
    if !(8..=128).contains(&new_pw_len) {
        return Err(AppError::BadRequest(
            "Mật khẩu mới phải từ 8 đến 128 ký tự.".to_string(),
        ));
    }

    let user = load_user_by_id(&state.pool, auth_user.user_id).await?;
    let valid = password::verify_password(payload.current_password.clone(), user.password_hash).await?;
    if !valid {
        return Err(AppError::BadRequest(
            "Mật khẩu hiện tại không chính xác.".to_string(),
        ));
    }
    if payload.new_password == payload.current_password {
        return Err(AppError::BadRequest(
            "Mật khẩu mới không được trùng mật khẩu hiện tại.".to_string(),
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

    state.invalidate_user_tokens(auth_user.user_id);

    let token = jwt::create_token_with_min_iat(
        user.id,
        &user.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
        state.min_valid_token_iat(user.id),
    )?;

    Ok(Json(ChangePasswordResponse {
        message: "Đã đổi mật khẩu thành công.".to_string(),
        token,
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

    let min_iat = state.min_valid_token_iat(updated.id);
    let token = jwt::create_token_with_min_iat(
        updated.id,
        &updated.username,
        &state.config.jwt_secret,
        state.config.jwt_expiration_hours,
        min_iat,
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

    sqlx::query(
        r#"
        DELETE FROM dm_channels dc
        WHERE dc.is_group = TRUE
          AND NOT EXISTS (
              SELECT 1 FROM dm_channel_members dcm WHERE dcm.dm_channel_id = dc.id
          )
        "#,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE dm_channels dc
        SET owner_id = (
            SELECT dcm.user_id
            FROM dm_channel_members dcm
            WHERE dcm.dm_channel_id = dc.id
            ORDER BY dcm.joined_at ASC, dcm.user_id ASC
            LIMIT 1
        )
        WHERE dc.is_group = TRUE
          AND dc.owner_id IS NULL
        "#,
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    state.invalidate_user_tokens_permanently(auth_user.user_id);
    state.ws_hub.disconnect_user(auth_user.user_id);
    let _ = state.ws_hub.remove_voice_state(auth_user.user_id);
    end_dm_calls_for_user(&state, auth_user.user_id).await;

    let uploads_prefix = format!("uploads/{}/", auth_user.user_id);
    let avatars_prefix = format!("avatars/{}/", auth_user.user_id);
    let banners_prefix = format!("banners/{}/", auth_user.user_id);
    if let Some(ref prev_avatar) = user.avatar_url {
        spawn_delete_supabase_object_if_owned(
            &state,
            prev_avatar,
            &[&uploads_prefix, &avatars_prefix],
        );
    }
    if let Some(ref prev_banner) = user.banner_url {
        spawn_delete_supabase_object_if_owned(
            &state,
            prev_banner,
            &[&banners_prefix, &uploads_prefix],
        );
    }

    Ok(Json(ActionMessageResponse {
        message: "Tài khoản của bạn đã được xóa vĩnh viễn.".to_string(),
    }))
}
