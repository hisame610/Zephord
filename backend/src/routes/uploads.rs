use anyhow::{anyhow, Context};
use axum::{
    extract::{Multipart, State},
    http::StatusCode,
    Json,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    config::Config,
    error::{AppError, AppResult},
    models::attachment::Attachment,
    state::AppState,
};

const MAX_FILE_BYTES: usize = 15 * 1024 * 1024;
static UPLOAD_SEMAPHORE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);

const BLOCKED_MIMES: &[&str] = &[
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/javascript",
    "application/javascript",
    "application/x-javascript",
    "text/ecmascript",
    "application/ecmascript",
];

const BLOCKED_EXTENSIONS: &[&str] = &[
    "html", "htm", "xhtml", "svg", "svgz", "exe", "dll", "bat", "cmd", "msi", "ps1", "vbs", "scr",
    "hta", "lnk", "js", "jse", "vbe", "wsf", "wsh", "com", "pif", "reg",
];

pub fn is_animated_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let mut offset = 12usize;
    while let Some(header) = bytes.get(offset..offset + 8) {
        let fourcc = &header[0..4];
        let chunk_len =
            u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        let payload_start = offset + 8;
        if fourcc == b"ANIM" || fourcc == b"ANMF" {
            return true;
        }
        if fourcc == b"VP8X"
            && chunk_len >= 1
            && bytes
                .get(payload_start)
                .is_some_and(|flags| (flags & 0x02) != 0)
        {
            return true;
        }
        let padded_len = chunk_len.saturating_add(chunk_len & 1);
        match payload_start.checked_add(padded_len) {
            Some(next) if next > offset => offset = next,
            _ => break,
        }
    }
    false
}

pub fn detect_image_magic(bytes: &[u8]) -> Option<(&'static str, &'static str, bool)> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("image/png", "png", false));
    }
    if bytes.len() >= 3 && &bytes[0..3] == b"\xFF\xD8\xFF" {
        return Some(("image/jpeg", "jpg", false));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(("image/gif", "gif", true));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp", is_animated_webp(bytes)));
    }
    None
}

pub fn detect_emoji_image_magic(bytes: &[u8]) -> Option<(&'static str, &'static str, bool)> {
    if looks_like_html_or_svg_payload(bytes) {
        return None;
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("image/png", "png", false));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(("image/gif", "gif", true));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp", is_animated_webp(bytes)));
    }
    None
}

pub fn validate_emoji_image_bytes(
    bytes: &[u8],
) -> AppResult<(&'static str, &'static str, bool)> {
    detect_emoji_image_magic(bytes).ok_or_else(|| {
        AppError::BadRequest(
            "Ảnh emoji không hợp lệ. Chỉ chấp nhận tệp ảnh thật định dạng PNG, WebP hoặc GIF."
                .to_string(),
        )
    })
}

pub async fn acquire_upload_slot(
    state: &AppState,
    user_id: Uuid,
) -> AppResult<tokio::sync::SemaphorePermit<'static>> {
    state.check_upload_rate_limit(
        user_id,
        20,
        std::time::Duration::from_secs(60),
    )?;
    UPLOAD_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| AppError::Internal(anyhow!("Upload semaphore closed")))
}

pub async fn read_multipart_field_bounded(
    mut field: axum::extract::multipart::Field<'_>,
    max_bytes: usize,
    exceed_msg_vi: &str,
    read_err_prefix_vi: &str,
) -> AppResult<axum::body::Bytes> {
    let mut buf = Vec::with_capacity(max_bytes.min(32 * 1024));
    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|err| AppError::BadRequest(format!("{read_err_prefix_vi}: {err}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::BadRequest(exceed_msg_vi.to_string()));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(axum::body::Bytes::from(buf))
}

pub fn detect_audio_magic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Some(("audio/wav", "wav"));
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"OggS" {
        return Some(("audio/ogg", "ogg"));
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"\x1A\x45\xDF\xA3" {
        return Some(("audio/webm", "webm"));
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return Some(("audio/mp4", "m4a"));
    }
    if bytes.len() >= 3 && &bytes[0..3] == b"ID3" {
        return Some(("audio/mpeg", "mp3"));
    }
    if bytes.len() >= 2
        && bytes[0] == 0xFF
        && (bytes[1] & 0xE0) == 0xE0
        && (bytes[1] & 0x18) != 0x08
        && (bytes[1] & 0x06) != 0x00
    {
        return Some(("audio/mpeg", "mp3"));
    }
    None
}

fn is_pdf_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 5 && &bytes[0..5] == b"%PDF-"
}

fn is_zip_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 4
        && (&bytes[0..4] == b"PK\x03\x04"
            || &bytes[0..4] == b"PK\x05\x06"
            || &bytes[0..4] == b"PK\x07\x08")
}

fn extract_lowercase_ext(filename: &str) -> String {
    let base = filename
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .trim()
        .trim_end_matches('.');
    base.rsplit_once('.')
        .map(|(_, ext)| ext.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn validate_strict_image_bytes(
    bytes: &[u8],
    filename: &str,
    raw_content_type: &str,
    label_vi: &str,
) -> AppResult<(&'static str, &'static str, bool)> {
    let base_mime = raw_content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ext = extract_lowercase_ext(filename);

    if BLOCKED_MIMES.contains(&base_mime.as_str()) || BLOCKED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Định dạng {label_vi} không được phép tải lên."
        )));
    }

    detect_image_magic(bytes).ok_or_else(|| {
        AppError::BadRequest(format!(
            "{label_vi} không hợp lệ. Chỉ hỗ trợ ảnh thật định dạng PNG, JPEG, GIF hoặc WebP."
        ))
    })
}

pub fn validate_strict_audio_bytes(
    bytes: &[u8],
    filename: &str,
    raw_content_type: &str,
    label_vi: &str,
) -> AppResult<(&'static str, &'static str)> {
    let base_mime = raw_content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ext = extract_lowercase_ext(filename);

    if BLOCKED_MIMES.contains(&base_mime.as_str()) || BLOCKED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Định dạng {label_vi} không được phép tải lên."
        )));
    }

    detect_audio_magic(bytes).ok_or_else(|| {
        AppError::BadRequest(format!(
            "{label_vi} không hợp lệ. Chỉ hỗ trợ âm thanh thật định dạng MP3, OGG, WAV, M4A hoặc WebM."
        ))
    })
}

fn looks_like_html_or_svg_payload(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(512);
    let mut slice = &bytes[..sample_len];
    if slice.starts_with(b"\xEF\xBB\xBF") {
        slice = &slice[3..];
    }
    let trimmed_start = match slice.iter().position(|b| !b.is_ascii_whitespace()) {
        Some(idx) => &slice[idx..],
        None => return false,
    };
    let lower = String::from_utf8_lossy(trimmed_start).to_ascii_lowercase();
    lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || lower.starts_with("<svg")
        || (lower.starts_with("<?xml") && lower.contains("<svg"))
}

fn validate_attachment_security(
    original_name: &str,
    raw_content_type: &str,
    bytes: &[u8],
) -> AppResult<String> {
    let base_mime = raw_content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ext = extract_lowercase_ext(original_name);

    if BLOCKED_MIMES.contains(&base_mime.as_str()) || BLOCKED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AppError::BadRequest(
            "Định dạng tệp tải lên bị chặn vì lý do bảo mật.".to_string(),
        ));
    }

    if looks_like_html_or_svg_payload(bytes) {
        return Err(AppError::BadRequest(
            "Nội dung tệp HTML/SVG bị chặn vì lý do bảo mật.".to_string(),
        ));
    }

    // Image magic-bytes check
    if base_mime == "image/png" || ext == "png" {
        if detect_image_magic(bytes).map(|(m, _, _)| m) != Some("image/png") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng ảnh PNG khai báo.".to_string(),
            ));
        }
        return Ok("image/png".to_string());
    }
    if base_mime == "image/jpeg" || base_mime == "image/jpg" || ext == "jpg" || ext == "jpeg" {
        if detect_image_magic(bytes).map(|(m, _, _)| m) != Some("image/jpeg") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng ảnh JPEG khai báo.".to_string(),
            ));
        }
        return Ok("image/jpeg".to_string());
    }
    if base_mime == "image/gif" || ext == "gif" {
        if detect_image_magic(bytes).map(|(m, _, _)| m) != Some("image/gif") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng ảnh GIF khai báo.".to_string(),
            ));
        }
        return Ok("image/gif".to_string());
    }
    if base_mime == "image/webp" || ext == "webp" {
        if detect_image_magic(bytes).map(|(m, _, _)| m) != Some("image/webp") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng ảnh WebP khai báo.".to_string(),
            ));
        }
        return Ok("image/webp".to_string());
    }
    if base_mime.starts_with("image/") {
        let (canonical, _, _) = detect_image_magic(bytes).ok_or_else(|| {
            AppError::BadRequest(
                "Định dạng ảnh không được hỗ trợ hoặc không khớp dữ liệu thực tế.".to_string(),
            )
        })?;
        return Ok(canonical.to_string());
    }

    // Audio magic-bytes check
    if base_mime == "audio/mpeg" || base_mime == "audio/mp3" || ext == "mp3" {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/mpeg") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng âm thanh MP3 khai báo.".to_string(),
            ));
        }
        return Ok("audio/mpeg".to_string());
    }
    if base_mime == "audio/ogg"
        || base_mime == "application/ogg"
        || ext == "ogg"
        || ext == "opus"
    {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/ogg") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng âm thanh OGG khai báo.".to_string(),
            ));
        }
        return Ok("audio/ogg".to_string());
    }
    if matches!(base_mime.as_str(), "audio/wav" | "audio/x-wav" | "audio/wave") || ext == "wav" {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/wav") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng âm thanh WAV khai báo.".to_string(),
            ));
        }
        return Ok("audio/wav".to_string());
    }
    if matches!(base_mime.as_str(), "audio/mp4" | "audio/x-m4a" | "audio/m4a") || ext == "m4a" {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/mp4") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng âm thanh M4A khai báo.".to_string(),
            ));
        }
        return Ok("audio/mp4".to_string());
    }
    if base_mime == "audio/webm" || (ext == "webm" && base_mime != "video/webm") {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/webm") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng WebM khai báo.".to_string(),
            ));
        }
        return Ok("audio/webm".to_string());
    }
    if base_mime == "video/webm" {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/webm") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng video WebM khai báo.".to_string(),
            ));
        }
        return Ok("video/webm".to_string());
    }
    if base_mime == "video/mp4" || ext == "mp4" {
        if detect_audio_magic(bytes).map(|(m, _)| m) != Some("audio/mp4") {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng MP4 khai báo.".to_string(),
            ));
        }
        return Ok("video/mp4".to_string());
    }
    if base_mime.starts_with("audio/") {
        let (canonical, _) = detect_audio_magic(bytes).ok_or_else(|| {
            AppError::BadRequest(
                "Định dạng âm thanh không được hỗ trợ hoặc không khớp dữ liệu thực tế.".to_string(),
            )
        })?;
        return Ok(canonical.to_string());
    }

    // PDF magic-bytes check
    if base_mime == "application/pdf" || ext == "pdf" {
        if !is_pdf_magic(bytes) {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng PDF khai báo.".to_string(),
            ));
        }
        return Ok("application/pdf".to_string());
    }

    // ZIP magic-bytes check
    if matches!(
        base_mime.as_str(),
        "application/zip" | "application/x-zip-compressed"
    ) || ext == "zip"
    {
        if !is_zip_magic(bytes) {
            return Err(AppError::BadRequest(
                "Nội dung tệp không khớp với định dạng nén ZIP khai báo.".to_string(),
            ));
        }
        return Ok("application/zip".to_string());
    }

    if base_mime.is_empty() {
        Ok("application/octet-stream".to_string())
    } else {
        Ok(base_mime)
    }
}

pub fn validate_project_storage_url(
    config: &Config,
    raw_url: &str,
    field_label: &str,
) -> AppResult<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 || trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(format!(
            "Đường dẫn {field_label} không hợp lệ."
        )));
    }
    let Some(supabase_base) = config.supabase_url.as_deref() else {
        return Err(AppError::BadRequest(format!(
            "Hệ thống lưu trữ chưa được cấu hình cho {field_label}."
        )));
    };
    let required_prefix = format!(
        "{}/storage/v1/object/public/",
        supabase_base.trim_end_matches('/')
    );
    if !trimmed.starts_with(&required_prefix) || trimmed.contains("..") {
        return Err(AppError::BadRequest(format!(
            "Đường dẫn {field_label} phải thuộc hệ thống lưu trữ chính thức của dự án."
        )));
    }
    Ok(trimmed.to_string())
}

async fn delete_supabase_object_http(
    client: &reqwest::Client,
    supabase_url: &str,
    service_key: &str,
    bucket: &str,
    object_path: &str,
) {
    let delete_url = format!(
        "{}/storage/v1/object/{}/{}",
        supabase_url.trim_end_matches('/'),
        bucket,
        object_path
    );
    match client
        .delete(&delete_url)
        .header("apikey", service_key)
        .header("Authorization", format!("Bearer {service_key}"))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 404 => {}
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::warn!(
                object_path = %object_path,
                status = %status,
                body = %body,
                "Không thể xóa tệp đơn lẻ trên Supabase Storage"
            );
        }
        Err(err) => {
            tracing::warn!(
                object_path = %object_path,
                error = %err,
                "Lỗi kết nối khi xóa tệp đơn lẻ trên Supabase Storage"
            );
        }
    }
}

pub fn spawn_delete_supabase_object_by_path(
    state: &AppState,
    raw_object_path: &str,
    allowed_prefixes: &[&str],
) {
    let (Some(supabase_url), Some(service_key)) = (
        state.config.supabase_url.as_deref(),
        state.config.supabase_service_key.as_deref(),
    ) else {
        return;
    };

    let object_path = raw_object_path.trim().split(['?', '#']).next().unwrap_or("");
    if object_path.is_empty() || object_path.contains("..") {
        return;
    }
    if !allowed_prefixes
        .iter()
        .any(|prefix| object_path.starts_with(prefix))
    {
        return;
    }

    let client = state.http_client.clone();
    let base_url = supabase_url.to_string();
    let key = service_key.to_string();
    let bucket = state.config.supabase_bucket.clone();
    let owned_path = object_path.to_string();

    tokio::spawn(async move {
        delete_supabase_object_http(&client, &base_url, &key, &bucket, &owned_path).await;
    });
}

pub fn spawn_delete_supabase_objects_batch_best_effort(
    state: &AppState,
    raw_paths: Vec<String>,
    allowed_prefix: &str,
) {
    let (Some(supabase_url), Some(service_key)) = (
        state.config.supabase_url.as_deref(),
        state.config.supabase_service_key.as_deref(),
    ) else {
        return;
    };

    let valid_paths: Vec<String> = raw_paths
        .into_iter()
        .filter_map(|raw| {
            let clean = raw.trim().split(['?', '#']).next().unwrap_or("").to_string();
            if clean.is_empty() || clean.contains("..") || !clean.starts_with(allowed_prefix) {
                None
            } else {
                Some(clean)
            }
        })
        .take(50)
        .collect();

    if valid_paths.is_empty() {
        return;
    }

    let client = state.http_client.clone();
    let base_url = supabase_url.to_string();
    let key = service_key.to_string();
    let bucket = state.config.supabase_bucket.clone();

    tokio::spawn(async move {
        for path in valid_paths {
            delete_supabase_object_http(&client, &base_url, &key, &bucket, &path).await;
        }
    });
}

pub fn spawn_delete_supabase_object_if_owned(
    state: &AppState,
    file_url: &str,
    allowed_prefixes: &[&str],
) {
    let Some(supabase_url) = state.config.supabase_url.as_deref() else {
        return;
    };

    let bucket = &state.config.supabase_bucket;
    let public_prefix = format!(
        "{}/storage/v1/object/public/{}/",
        supabase_url.trim_end_matches('/'),
        bucket
    );

    let Some(raw_object_path) = file_url.trim().strip_prefix(&public_prefix) else {
        return;
    };
    spawn_delete_supabase_object_by_path(state, raw_object_path, allowed_prefixes);
}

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

pub async fn upload_object_to_supabase(
    state: &AppState,
    object_path: &str,
    content_type: &str,
    bytes: axum::body::Bytes,
) -> AppResult<String> {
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

    let bucket = &state.config.supabase_bucket;
    let upload_url = format!("{supabase_url}/storage/v1/object/{bucket}/{object_path}");
    let public_url = format!("{supabase_url}/storage/v1/object/public/{bucket}/{object_path}");

    let response = state
        .http_client
        .post(&upload_url)
        .header("apikey", service_key)
        .header("Authorization", format!("Bearer {service_key}"))
        .header("Content-Type", content_type)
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

    Ok(public_url)
}

pub async fn upload_file(
    State(state): State<AppState>,
    auth_user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Attachment>)> {
    let _permit = acquire_upload_slot(&state, auth_user.user_id).await?;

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

    let safe_content_type = validate_attachment_security(&original_name, &content_type, &bytes)?;

    let size_bytes = i64::try_from(bytes.len()).context("Uploaded file size overflow")?;
    let sanitized = sanitize_filename(&original_name);
    let display_filename = original_name
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or(&sanitized)
        .to_string();

    let object_path = format!("uploads/{}/{}_{}", auth_user.user_id, Uuid::new_v4(), sanitized);
    let public_url =
        upload_object_to_supabase(&state, &object_path, &safe_content_type, bytes).await?;

    let attachment = sqlx::query_as::<_, Attachment>(
        r#"
        INSERT INTO attachments (uploader_id, filename, content_type, size_bytes, url)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, message_id, uploader_id, filename, content_type, size_bytes, url, created_at
        "#,
    )
    .bind(auth_user.user_id)
    .bind(&display_filename)
    .bind(&safe_content_type)
    .bind(size_bytes)
    .bind(&public_url)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(attachment)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_attachment_security_blocks_dangerous_extensions_and_spoofed_html() {
        for ext in ["lnk", "hta", "js", "jse", "vbe", "wsf", "wsh", "com", "pif", "reg"] {
            let name = format!("payload.{ext}");
            let res = validate_attachment_security(&name, "application/octet-stream", b"hello");
            assert!(
                matches!(res, Err(AppError::BadRequest(_))),
                "Expected {name} to be blocked"
            );
        }

        let html_spoof = validate_attachment_security(
            "avatar.png",
            "image/png",
            b"<html><script>alert(1)</script></html>",
        );
        assert!(matches!(html_spoof, Err(AppError::BadRequest(_))));

        let valid_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        let ok_res = validate_attachment_security("avatar.png", "image/png", valid_png);
        assert_eq!(ok_res.ok().as_deref(), Some("image/png"));
    }

    #[test]
    fn validate_attachment_security_validates_voice_audio_and_blocks_spoofed_webm() {
        let ebml_webm = b"\x1A\x45\xDF\xA3\x9F\x42\x86\x81\x01";
        let webm_res =
            validate_attachment_security("voice.webm", "audio/webm;codecs=opus", ebml_webm);
        assert_eq!(webm_res.ok().as_deref(), Some("audio/webm"));

        let ogg_opus = b"OggS\x00\x02\x00\x00\x00\x00\x00\x00";
        let ogg_res =
            validate_attachment_security("voice.ogg", "audio/ogg;codecs=opus", ogg_opus);
        assert_eq!(ogg_res.ok().as_deref(), Some("audio/ogg"));

        let m4a_ftyp = b"\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00";
        assert_eq!(
            validate_attachment_security("voice.m4a", "audio/mp4", m4a_ftyp)
                .ok()
                .as_deref(),
            Some("audio/mp4")
        );

        let mp3_id3 = b"ID3\x03\x00\x00\x00\x00\x00\x00";
        assert_eq!(
            validate_attachment_security("voice.mp3", "audio/mpeg", mp3_id3)
                .ok()
                .as_deref(),
            Some("audio/mpeg")
        );

        let wav_riff = b"RIFF\x24\x00\x00\x00WAVEfmt ";
        assert_eq!(
            validate_attachment_security("voice.wav", "audio/wav", wav_riff)
                .ok()
                .as_deref(),
            Some("audio/wav")
        );

        let spoofed_webm = validate_attachment_security(
            "voice.webm",
            "audio/webm;codecs=opus",
            b"<html><script>alert(1)</script></html>",
        );
        assert!(matches!(spoofed_webm, Err(AppError::BadRequest(_))));

        let spoofed_webm_as_mp4 = validate_attachment_security(
            "voice.webm",
            "video/mp4",
            b"<html><script>alert(1)</script></html>",
        );
        assert!(matches!(spoofed_webm_as_mp4, Err(AppError::BadRequest(_))));

        let spoofed_mp4 = validate_attachment_security(
            "clip.mp4",
            "video/mp4",
            b"<html><script>alert(1)</script></html>",
        );
        assert!(matches!(spoofed_mp4, Err(AppError::BadRequest(_))));

        let valid_mp4 = b"\x00\x00\x00\x20ftypisom\x00\x00\x02\x00";
        assert_eq!(
            validate_attachment_security("clip.mp4", "video/mp4", valid_mp4)
                .ok()
                .as_deref(),
            Some("video/mp4")
        );
    }
}
