use anyhow::{anyhow, Context};
use axum::{
    extract::{Multipart, State},
    http::StatusCode,
    Json,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::attachment::Attachment,
    state::AppState,
};

const MAX_FILE_BYTES: usize = 15 * 1024 * 1024;

fn sanitize_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("file");

    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();

    while cleaned.starts_with('.') {
        cleaned.remove(0);
    }

    if cleaned.is_empty() {
        return "file".to_string();
    }

    if cleaned.len() > 120 {
        if let Some(dot_idx) = cleaned.rfind('.') {
            let ext = &cleaned[dot_idx..];
            if ext.len() <= 16 {
                let stem_len = 120 - ext.len();
                return format!("{}{}", &cleaned[..stem_len], ext);
            }
        }
        cleaned.truncate(120);
    }

    cleaned
}

pub async fn upload_file(
    State(state): State<AppState>,
    auth_user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Attachment>)> {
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
        .map_err(|err| AppError::BadRequest(format!("Dữ liệu tải lên không hợp lệ: {err}")))?
    {
        if field.name() == Some("file") {
            let original_name = field.file_name().unwrap_or("file").to_string();
            let content_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            let bytes = field
                .bytes()
                .await
                .map_err(|err| AppError::BadRequest(format!("Không thể đọc tệp tải lên: {err}")))?;
            file_data = Some((original_name, content_type, bytes));
            break;
        }
    }

    let (original_name, content_type, bytes) = file_data
        .ok_or_else(|| AppError::BadRequest("Vui lòng chọn tệp để tải lên.".to_string()))?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest(
            "Tệp tải lên không được để trống.".to_string(),
        ));
    }

    if bytes.len() > MAX_FILE_BYTES {
        return Err(AppError::BadRequest(
            "Tệp vượt quá dung lượng cho phép hoặc không đúng định dạng hỗ trợ.".to_string(),
        ));
    }

    let size_bytes = i64::try_from(bytes.len()).context("Uploaded file size overflow")?;
    let sanitized = sanitize_filename(&original_name);
    let display_filename = original_name
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or(&sanitized)
        .to_string();

    let object_path = format!("uploads/{}/{}_{}", auth_user.user_id, Uuid::new_v4(), sanitized);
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
        tracing::error!(status = %status, body = %body, "Supabase Storage upload failed");
        return Err(AppError::Internal(anyhow!(
            "Failed to upload file to storage (status {status})"
        )));
    }

    let attachment = sqlx::query_as::<_, Attachment>(
        r#"
        INSERT INTO attachments (uploader_id, filename, content_type, size_bytes, url)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, message_id, uploader_id, filename, content_type, size_bytes, url, created_at
        "#,
    )
    .bind(auth_user.user_id)
    .bind(&display_filename)
    .bind(&content_type)
    .bind(size_bytes)
    .bind(&public_url)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(attachment)))
}
