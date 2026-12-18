use anyhow::{anyhow, Context};
use axum::{
    extract::{Multipart, Path, State},
    http::StatusCode,
    Json,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::emoji::{MyServerEmoji, ServerEmoji},
    permissions::{has_permission, load_member_perm_context, perm},
    routes::permissions::get_server_member_ids,
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const MAX_EMOJI_BYTES: usize = 512 * 1024;
const MAX_EMOJIS_PER_SERVER: i64 = 50;

fn validate_emoji_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let len = trimmed.len();
    if !(2..=32).contains(&len)
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(AppError::BadRequest(
            "Tên emoji phải dài từ 2 đến 32 ký tự và chỉ chứa chữ cái, số hoặc dấu gạch dưới (_)."
                .to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_emoji_image_format(
    filename: &str,
    raw_content_type: &str,
) -> AppResult<(String, &'static str, bool)> {
    let lower_name = filename.to_ascii_lowercase();
    let lower_ct = raw_content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if lower_ct == "image/gif" || (lower_ct.is_empty() && lower_name.ends_with(".gif")) {
        return Ok(("image/gif".to_string(), "gif", true));
    }
    if lower_ct == "image/png" || (lower_ct.is_empty() && lower_name.ends_with(".png")) {
        return Ok(("image/png".to_string(), "png", false));
    }
    if lower_ct == "image/webp" || (lower_ct.is_empty() && lower_name.ends_with(".webp")) {
        return Ok(("image/webp".to_string(), "webp", false));
    }
    if lower_ct == "image/jpeg"
        || lower_ct == "image/jpg"
        || (lower_ct.is_empty()
            && (lower_name.ends_with(".jpg") || lower_name.ends_with(".jpeg")))
    {
        return Ok(("image/jpeg".to_string(), "jpg", false));
    }

    // Fallback: if browser sends application/octet-stream, allow by extension
    if lower_ct == "application/octet-stream" {
        if lower_name.ends_with(".gif") {
            return Ok(("image/gif".to_string(), "gif", true));
        }
        if lower_name.ends_with(".png") {
            return Ok(("image/png".to_string(), "png", false));
        }
        if lower_name.ends_with(".webp") {
            return Ok(("image/webp".to_string(), "webp", false));
        }
        if lower_name.ends_with(".jpg") || lower_name.ends_with(".jpeg") {
            return Ok(("image/jpeg".to_string(), "jpg", false));
        }
    }

    Err(AppError::BadRequest(
        "Định dạng ảnh emoji không được hỗ trợ. Chỉ chấp nhận PNG, WebP, GIF hoặc JPEG."
            .to_string(),
    ))
}

pub async fn list_my_emojis(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<MyServerEmoji>>> {
    let emojis = sqlx::query_as::<_, MyServerEmoji>(
        r#"
        SELECT
            e.id,
            e.server_id,
            s.name AS server_name,
            s.icon_url AS server_icon_url,
            e.name,
            e.image_url,
            e.is_animated,
            e.uploaded_by,
            e.created_at
        FROM server_emojis e
        INNER JOIN servers s ON s.id = e.server_id
        INNER JOIN server_members sm ON sm.server_id = e.server_id AND sm.user_id = $1
        ORDER BY s.name ASC, e.created_at DESC
        "#,
    )
    .bind(auth_user.user_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(emojis))
}

pub async fn list_server_emojis(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ServerEmoji>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let emojis = sqlx::query_as::<_, ServerEmoji>(
        r#"
        SELECT id, server_id, name, image_url, is_animated, uploaded_by, created_at
        FROM server_emojis
        WHERE server_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(emojis))
}

pub async fn create_server_emoji(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<ServerEmoji>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền quản lý emoji của máy chủ này.".to_string(),
        ));
    }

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

    let existing_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM server_emojis WHERE server_id = $1")
            .bind(server_id)
            .fetch_one(&state.pool)
            .await?;

    if existing_count >= MAX_EMOJIS_PER_SERVER {
        return Err(AppError::BadRequest(format!(
            "Máy chủ đã đạt giới hạn tối đa {MAX_EMOJIS_PER_SERVER} emoji tùy chỉnh."
        )));
    }

    let mut name: Option<String> = None;
    let mut file_data: Option<(String, String, axum::body::Bytes)> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| AppError::BadRequest(format!("Dữ liệu tải lên không hợp lệ: {err}")))?
    {
        match field.name() {
            Some("name") => {
                let text = field
                    .text()
                    .await
                    .map_err(|err| AppError::BadRequest(format!("Tên emoji không hợp lệ: {err}")))?;
                name = Some(text);
            }
            Some("file") => {
                let original_name = field.file_name().unwrap_or("emoji").to_string();
                let content_type = field
                    .content_type()
                    .unwrap_or("application/octet-stream")
                    .to_string();
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|err| AppError::BadRequest(format!("Không thể đọc tệp ảnh emoji: {err}")))?;
                file_data = Some((original_name, content_type, bytes));
            }
            _ => {}
        }
    }

    let clean_name = validate_emoji_name(name.as_deref().unwrap_or_default())?;

    let duplicate = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_emojis WHERE server_id = $1 AND LOWER(name) = LOWER($2))",
    )
    .bind(server_id)
    .bind(&clean_name)
    .fetch_one(&state.pool)
    .await?;

    if duplicate {
        return Err(AppError::Conflict(
            "Tên emoji này đã tồn tại trong máy chủ.".to_string(),
        ));
    }

    let (original_name, raw_content_type, bytes) = file_data
        .ok_or_else(|| AppError::BadRequest("Vui lòng chọn tệp ảnh emoji để tải lên.".to_string()))?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest("Tệp ảnh emoji bị rỗng.".to_string()));
    }

    if bytes.len() > MAX_EMOJI_BYTES {
        return Err(AppError::BadRequest(
            "Tệp ảnh emoji vượt quá dung lượng tối đa 512 KB.".to_string(),
        ));
    }

    let (content_type, ext, is_animated) =
        validate_emoji_image_format(&original_name, &raw_content_type)?;

    let object_path = format!(
        "emojis/{}/{}_{}.{}",
        server_id,
        Uuid::new_v4(),
        clean_name,
        ext
    );
    let bucket = &state.config.supabase_bucket;
    let upload_url = format!("{supabase_url}/storage/v1/object/{bucket}/{object_path}");
    let public_url = format!("{supabase_url}/storage/v1/object/public/{bucket}/{object_path}");

    let response = state
        .http_client
        .post(&upload_url)
        .header("apikey", service_key)
        .header("Authorization", format!("Bearer {service_key}"))
        .header("Content-Type", &content_type)
        .header("x-upsert", "true")
        .body(bytes)
        .send()
        .await
        .context("Failed to connect to Supabase Storage")?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        tracing::error!(status = %status, body = %body, "Supabase Storage emoji upload failed");
        return Err(AppError::Internal(anyhow!(
            "Không thể tải ảnh emoji lên hệ thống lưu trữ (mã {status})"
        )));
    }

    let emoji = sqlx::query_as::<_, ServerEmoji>(
        r#"
        INSERT INTO server_emojis (server_id, name, image_url, is_animated, uploaded_by)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, server_id, name, image_url, is_animated, uploaded_by, created_at
        "#,
    )
    .bind(server_id)
    .bind(&clean_name)
    .bind(&public_url)
    .bind(is_animated)
    .bind(auth_user.user_id)
    .fetch_one(&state.pool)
    .await?;

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state
        .ws_hub
        .broadcast_to_users(&member_ids, &ServerWsEvent::ServerEmojiUpdated { server_id });

    Ok((StatusCode::CREATED, Json(emoji)))
}

pub async fn delete_server_emoji(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, emoji_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xóa emoji của máy chủ này.".to_string(),
        ));
    }

    let deleted = sqlx::query(
        "DELETE FROM server_emojis WHERE id = $1 AND server_id = $2",
    )
    .bind(emoji_id)
    .bind(server_id)
    .execute(&state.pool)
    .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Không tìm thấy emoji cần xóa.".to_string(),
        ));
    }

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state
        .ws_hub
        .broadcast_to_users(&member_ids, &ServerWsEvent::ServerEmojiUpdated { server_id });

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": emoji_id,
    })))
}
