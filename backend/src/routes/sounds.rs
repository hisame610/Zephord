use axum::{
    extract::{Multipart, Path, State},
    http::StatusCode,
    Json,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::sound::ServerSound,
    permissions::{has_permission, load_member_perm_context, perm},
    routes::{
        permissions::get_server_member_ids,
        uploads::{
            spawn_delete_supabase_object_if_owned, upload_object_to_supabase,
            validate_strict_audio_bytes,
        },
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const MAX_SOUND_BYTES: usize = 1024 * 1024;
const MAX_SOUNDS_PER_SERVER: i64 = 24;

fn sanitize_sound_stem(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("sound");
    let stem = base.rsplit_once('.').map_or(base, |(s, _)| s);

    let mut cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();

    while cleaned.starts_with('_') && cleaned.len() > 1 {
        cleaned.remove(0);
    }

    if cleaned.is_empty() {
        return "sound".to_string();
    }
    if cleaned.len() > 80 {
        cleaned.truncate(80);
    }
    cleaned
}

pub async fn list_sounds(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ServerSound>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let sounds = sqlx::query_as::<_, ServerSound>(
        r#"
        SELECT id, server_id, name, emoji, audio_url, uploaded_by, created_at
        FROM server_sounds
        WHERE server_id = $1
        ORDER BY created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    state.ws_hub.cache_sounds(&sounds);

    Ok(Json(sounds))
}

pub async fn create_sound(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<ServerSound>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;
    if !ctx.is_owner()
        && !has_permission(ctx.base_permissions, perm::MANAGE_SOUNDBOARD)
        && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER)
    {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thêm âm thanh vào Soundboard của máy chủ này.".to_string(),
        ));
    }

    let existing_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM server_sounds WHERE server_id = $1")
            .bind(server_id)
            .fetch_one(&state.pool)
            .await?;

    if existing_count >= MAX_SOUNDS_PER_SERVER {
        return Err(AppError::BadRequest(format!(
            "Soundboard đã đạt giới hạn tối đa {MAX_SOUNDS_PER_SERVER} âm thanh cho mỗi server."
        )));
    }

    let mut name: Option<String> = None;
    let mut emoji: Option<String> = None;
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
                    .map_err(|err| AppError::BadRequest(format!("Tên âm thanh không hợp lệ: {err}")))?;
                name = Some(text);
            }
            Some("emoji") => {
                let text = field
                    .text()
                    .await
                    .map_err(|err| AppError::BadRequest(format!("Emoji không hợp lệ: {err}")))?;
                emoji = Some(text);
            }
            Some("file") => {
                let original_name = field.file_name().unwrap_or("sound.mp3").to_string();
                let content_type = field
                    .content_type()
                    .unwrap_or("application/octet-stream")
                    .to_string();
                let bytes = field.bytes().await.map_err(|err| {
                    AppError::BadRequest(format!("Không thể đọc tệp âm thanh: {err}"))
                })?;
                file_data = Some((original_name, content_type, bytes));
            }
            _ => {}
        }
    }

    let clean_name = name.unwrap_or_default().trim().to_string();
    if clean_name.is_empty() || clean_name.chars().count() > 40 {
        return Err(AppError::BadRequest(
            "Tên âm thanh phải từ 1 đến 40 ký tự.".to_string(),
        ));
    }

    let clean_emoji = match emoji {
        Some(raw) if !raw.trim().is_empty() => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 16 {
                return Err(AppError::BadRequest(
                    "Emoji không được vượt quá 16 ký tự.".to_string(),
                ));
            }
            trimmed
        }
        _ => "🔊".to_string(),
    };

    let (original_name, raw_content_type, bytes) = file_data
        .ok_or_else(|| AppError::BadRequest("Vui lòng chọn tệp âm thanh để tải lên.".to_string()))?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest("Tệp âm thanh bị rỗng.".to_string()));
    }

    if bytes.len() > MAX_SOUND_BYTES {
        return Err(AppError::BadRequest(
            "Tệp vượt quá dung lượng cho phép hoặc không đúng định dạng hỗ trợ.".to_string(),
        ));
    }

    let (content_type, ext) =
        validate_strict_audio_bytes(&bytes, &original_name, &raw_content_type, "Tệp âm thanh")?;
    let stem = sanitize_sound_stem(&original_name);
    let object_path = format!("sounds/{}/{}_{}.{}", server_id, Uuid::new_v4(), stem, ext);
    let public_url =
        upload_object_to_supabase(&state, &object_path, content_type, bytes).await?;

    let sound = sqlx::query_as::<_, ServerSound>(
        r#"
        INSERT INTO server_sounds (server_id, name, emoji, audio_url, uploaded_by)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, server_id, name, emoji, audio_url, uploaded_by, created_at
        "#,
    )
    .bind(server_id)
    .bind(&clean_name)
    .bind(&clean_emoji)
    .bind(&public_url)
    .bind(auth_user.user_id)
    .fetch_one(&state.pool)
    .await?;

    state.ws_hub.cache_sound(&sound);

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state
        .ws_hub
        .broadcast_to_users(&member_ids, &ServerWsEvent::SoundboardUpdated { server_id });

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "sound.create",
            target_type: "sound",
            target_id: Some(sound.id.to_string()),
            target_name: Some(sound.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "emoji": sound.emoji,
            }),
        },
    )
    .await;

    Ok((StatusCode::CREATED, Json(sound)))
}

pub async fn delete_sound(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, sound_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_not_timed_out()?;

    let sound = sqlx::query_as::<_, ServerSound>(
        r#"
        SELECT id, server_id, name, emoji, audio_url, uploaded_by, created_at
        FROM server_sounds
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(sound_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let is_uploader = sound.uploaded_by == Some(auth_user.user_id);
    let can_manage = ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_SOUNDBOARD)
        || has_permission(ctx.base_permissions, perm::MANAGE_SERVER);

    if !is_uploader && !can_manage {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thực hiện thao tác này.".to_string(),
        ));
    }

    sqlx::query("DELETE FROM server_sounds WHERE id = $1 AND server_id = $2")
        .bind(sound_id)
        .bind(server_id)
        .execute(&state.pool)
        .await?;

    state.ws_hub.remove_cached_sound(sound_id);
    let sound_prefix = format!("sounds/{server_id}/");
    spawn_delete_supabase_object_if_owned(&state, &sound.audio_url, &[&sound_prefix]);

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state
        .ws_hub
        .broadcast_to_users(&member_ids, &ServerWsEvent::SoundboardUpdated { server_id });

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "sound.delete",
            target_type: "sound",
            target_id: Some(sound_id.to_string()),
            target_name: Some(sound.name),
            reason: None,
            metadata: serde_json::json!({}),
        },
    )
    .await;

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": sound_id,
    })))
}
