use axum::{
    extract::{Multipart, Path, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::emoji::{MyServerEmoji, ServerEmoji, ServerEmojiResponse},
    permissions::{has_permission, load_member_perm_context, perm, MemberPermContext},
    routes::{
        permissions::get_server_member_ids,
        uploads::{
            acquire_upload_slot, read_multipart_field_bounded,
            spawn_delete_supabase_object_by_path, spawn_delete_supabase_object_if_owned,
            upload_object_to_supabase, validate_emoji_image_bytes,
        },
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

pub const MAX_EMOJI_BYTES: usize = 512 * 1024;
pub const MAX_SERVER_EMOJIS: i64 = 50;
const MAX_EMOJI_NAME_FIELD_BYTES: usize = 256;

#[derive(Debug, Deserialize)]
pub struct UpdateServerEmojiRequest {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedReactionEmoji {
    Unicode(String),
    Custom { token: String, emoji_id: Uuid },
}

impl ParsedReactionEmoji {
    pub fn as_token(&self) -> &str {
        match self {
            Self::Unicode(s) => s.as_str(),
            Self::Custom { token, .. } => token.as_str(),
        }
    }
}

pub fn validate_emoji_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if !(2..=32).contains(&trimmed.len())
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(AppError::BadRequest(
            "Tên emoji phải dài từ 2 đến 32 ký tự ASCII và chỉ gồm chữ cái (a-z, A-Z), chữ số (0-9) hoặc dấu gạch dưới (_)."
                .to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn parse_reaction_emoji(raw: &str) -> AppResult<ParsedReactionEmoji> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 128 {
        return Err(AppError::BadRequest(
            "Biểu tượng cảm xúc không hợp lệ.".to_string(),
        ));
    }

    if let Some(raw_uuid) = trimmed.strip_prefix("ce:") {
        if raw_uuid.len() != 36 {
            return Err(AppError::BadRequest(
                "Định dạng custom emoji không hợp lệ.".to_string(),
            ));
        }
        let emoji_id = Uuid::parse_str(raw_uuid).map_err(|_| {
            AppError::BadRequest("Định dạng custom emoji không hợp lệ.".to_string())
        })?;
        return Ok(ParsedReactionEmoji::Custom {
            token: format!("ce:{emoji_id}"),
            emoji_id,
        });
    }

    Ok(ParsedReactionEmoji::Unicode(trimmed.to_string()))
}

pub async fn ensure_server_custom_emoji_exists(
    pool: &PgPool,
    server_id: Uuid,
    emoji_id: Uuid,
) -> AppResult<()> {
    let exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_emojis WHERE id = $1 AND server_id = $2)",
    )
    .bind(emoji_id)
    .bind(server_id)
    .fetch_one(pool)
    .await?;

    if !exists {
        return Err(AppError::BadRequest(
            "Emoji tùy chỉnh không tồn tại hoặc không thuộc máy chủ này.".to_string(),
        ));
    }
    Ok(())
}

pub async fn ensure_member_can_use_custom_emoji_in_dm(
    pool: &PgPool,
    user_id: Uuid,
    emoji_id: Uuid,
) -> AppResult<()> {
    let allowed = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM server_emojis se
            INNER JOIN server_members sm
                ON sm.server_id = se.server_id
               AND sm.user_id = $2
            WHERE se.id = $1
        )
        "#,
    )
    .bind(emoji_id)
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    if !allowed {
        return Err(AppError::BadRequest(
            "Emoji tùy chỉnh không tồn tại hoặc bạn không có quyền sử dụng emoji này.".to_string(),
        ));
    }
    Ok(())
}

fn ensure_can_manage_emojis(ctx: &MemberPermContext) -> AppResult<()> {
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }
    if ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_SERVER)
    {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Bạn không có quyền quản lý emoji của máy chủ này.".to_string(),
    ))
}

fn is_unique_violation(err: &sqlx::Error) -> bool {
    matches!(
        err,
        sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("23505")
    )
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
            e.animated,
            e.animated AS is_animated,
            e.uploaded_by,
            e.created_at
        FROM server_emojis e
        INNER JOIN servers s ON s.id = e.server_id
        INNER JOIN server_members sm ON sm.server_id = e.server_id AND sm.user_id = $1
        ORDER BY s.name ASC, e.created_at ASC
        LIMIT 500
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
) -> AppResult<Json<Vec<ServerEmojiResponse>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let emojis = sqlx::query_as::<_, ServerEmojiResponse>(
        r#"
        SELECT
            id,
            server_id,
            name,
            image_url,
            animated,
            animated AS is_animated,
            uploaded_by,
            created_at
        FROM server_emojis
        WHERE server_id = $1
        ORDER BY created_at ASC, id ASC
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
) -> AppResult<(StatusCode, Json<ServerEmojiResponse>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_emojis(&ctx)?;

    let permit = acquire_upload_slot(&state, auth_user.user_id).await?;

    let mut name: Option<String> = None;
    let mut file_bytes: Option<axum::body::Bytes> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| AppError::BadRequest(format!("Dữ liệu tải lên không hợp lệ: {err}")))?
    {
        match field.name() {
            Some("name") => {
                let raw_bytes = read_multipart_field_bounded(
                    field,
                    MAX_EMOJI_NAME_FIELD_BYTES,
                    "Tên emoji vượt quá độ dài cho phép.",
                    "Tên emoji không hợp lệ",
                )
                .await?;
                let text = String::from_utf8(raw_bytes.to_vec()).map_err(|_| {
                    AppError::BadRequest("Tên emoji không hợp lệ.".to_string())
                })?;
                name = Some(text);
            }
            Some("file") => {
                let bytes = read_multipart_field_bounded(
                    field,
                    MAX_EMOJI_BYTES,
                    "Tệp ảnh emoji vượt quá dung lượng tối đa 512 KB.",
                    "Không thể đọc tệp ảnh emoji",
                )
                .await?;
                file_bytes = Some(bytes);
            }
            _ => {}
        }
    }

    let clean_name = validate_emoji_name(name.as_deref().unwrap_or_default())?;

    let bytes = file_bytes.ok_or_else(|| {
        AppError::BadRequest("Vui lòng chọn tệp ảnh emoji để tải lên.".to_string())
    })?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest("Tệp ảnh emoji bị rỗng.".to_string()));
    }

    let (content_type, ext, animated) = validate_emoji_image_bytes(&bytes)?;

    let (existing_count, duplicate) = tokio::try_join!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM server_emojis WHERE server_id = $1")
            .bind(server_id)
            .fetch_one(&state.pool),
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM server_emojis WHERE server_id = $1 AND LOWER(name) = LOWER($2))",
        )
        .bind(server_id)
        .bind(&clean_name)
        .fetch_one(&state.pool),
    )?;

    if existing_count >= MAX_SERVER_EMOJIS {
        return Err(AppError::BadRequest(format!(
            "Máy chủ đã đạt giới hạn tối đa {MAX_SERVER_EMOJIS} emoji tùy chỉnh."
        )));
    }

    if duplicate {
        return Err(AppError::Conflict(
            "Tên emoji này đã tồn tại trong máy chủ.".to_string(),
        ));
    }

    let object_path = format!("emojis/{server_id}/{}.{ext}", Uuid::new_v4());
    let emoji_prefix = format!("emojis/{server_id}/");
    let public_url =
        upload_object_to_supabase(&state, &object_path, content_type, bytes).await?;

    // Release upload concurrency permit once stream buffering and Storage upload finish
    drop(permit);

    let insert_result: AppResult<ServerEmoji> = async {
        let mut tx = state.pool.begin().await?;

        let server_locked = sqlx::query_scalar::<_, i32>(
            "SELECT 1 FROM servers WHERE id = $1 FOR UPDATE",
        )
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?;

        if server_locked.is_none() {
            return Err(AppError::NotFound("Không tìm thấy máy chủ yêu cầu.".to_string()));
        }

        let locked_count = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM server_emojis WHERE server_id = $1",
        )
        .bind(server_id)
        .fetch_one(&mut *tx)
        .await?;

        if locked_count >= MAX_SERVER_EMOJIS {
            return Err(AppError::BadRequest(format!(
                "Máy chủ đã đạt giới hạn tối đa {MAX_SERVER_EMOJIS} emoji tùy chỉnh."
            )));
        }

        let inserted = sqlx::query_as::<_, ServerEmoji>(
            r#"
            INSERT INTO server_emojis (server_id, name, image_url, storage_path, animated, uploaded_by)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, server_id, name, image_url, storage_path, animated, uploaded_by, created_at
            "#,
        )
        .bind(server_id)
        .bind(&clean_name)
        .bind(&public_url)
        .bind(&object_path)
        .bind(animated)
        .bind(auth_user.user_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|err| {
            if is_unique_violation(&err) {
                AppError::Conflict("Tên emoji này đã tồn tại trong máy chủ.".to_string())
            } else {
                AppError::from(err)
            }
        })?;

        tx.commit().await?;
        Ok(inserted)
    }
    .await;

    let emoji = match insert_result {
        Ok(row) => row,
        Err(err) => {
            spawn_delete_supabase_object_by_path(&state, &object_path, &[&emoji_prefix]);
            return Err(err);
        }
    };

    let response: ServerEmojiResponse = emoji.into();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "server.emoji_create",
            target_type: "emoji",
            target_id: Some(response.id.to_string()),
            target_name: Some(response.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "name": response.name,
                "animated": response.animated,
            }),
        },
    )
    .await;

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::ServerEmojiCreated {
            server_id,
            emoji: response.clone(),
        },
    );

    Ok((StatusCode::CREATED, Json(response)))
}

pub async fn update_server_emoji(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, emoji_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateServerEmojiRequest>,
) -> AppResult<Json<ServerEmojiResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_emojis(&ctx)?;

    let new_name = validate_emoji_name(&payload.name)?;

    let existing = sqlx::query_as::<_, ServerEmoji>(
        r#"
        SELECT id, server_id, name, image_url, storage_path, animated, uploaded_by, created_at
        FROM server_emojis
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(emoji_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy emoji yêu cầu.".to_string()))?;

    let duplicate = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_emojis WHERE server_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3)",
    )
    .bind(server_id)
    .bind(&new_name)
    .bind(emoji_id)
    .fetch_one(&state.pool)
    .await?;

    if duplicate {
        return Err(AppError::Conflict(
            "Tên emoji này đã tồn tại trong máy chủ.".to_string(),
        ));
    }

    let old_name = existing.name;

    let updated = sqlx::query_as::<_, ServerEmoji>(
        r#"
        UPDATE server_emojis
        SET name = $3
        WHERE id = $1 AND server_id = $2
        RETURNING id, server_id, name, image_url, storage_path, animated, uploaded_by, created_at
        "#,
    )
    .bind(emoji_id)
    .bind(server_id)
    .bind(&new_name)
    .fetch_optional(&state.pool)
    .await
    .map_err(|err| {
        if is_unique_violation(&err) {
            AppError::Conflict("Tên emoji này đã tồn tại trong máy chủ.".to_string())
        } else {
            AppError::from(err)
        }
    })?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy emoji yêu cầu.".to_string()))?;

    let response: ServerEmojiResponse = updated.into();

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "server.emoji_update",
            target_type: "emoji",
            target_id: Some(response.id.to_string()),
            target_name: Some(response.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "old_name": old_name,
                "new_name": response.name,
            }),
        },
    )
    .await;

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::ServerEmojiUpdated {
            server_id,
            emoji: response.clone(),
        },
    );

    Ok(Json(response))
}

pub async fn delete_server_emoji(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, emoji_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_emojis(&ctx)?;

    #[derive(sqlx::FromRow)]
    struct DeletedEmojiRow {
        name: String,
        image_url: String,
        storage_path: Option<String>,
    }

    let deleted = sqlx::query_as::<_, DeletedEmojiRow>(
        "DELETE FROM server_emojis WHERE id = $1 AND server_id = $2 RETURNING name, image_url, storage_path",
    )
    .bind(emoji_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy emoji cần xóa.".to_string()))?;

    let emoji_prefix = format!("emojis/{server_id}/");
    match deleted
        .storage_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        Some(path) => spawn_delete_supabase_object_by_path(&state, path, &[&emoji_prefix]),
        None => spawn_delete_supabase_object_if_owned(&state, &deleted.image_url, &[&emoji_prefix]),
    }

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "server.emoji_delete",
            target_type: "emoji",
            target_id: Some(emoji_id.to_string()),
            target_name: Some(deleted.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "name": deleted.name,
            }),
        },
    )
    .await;

    let member_ids = get_server_member_ids(&state.pool, server_id).await?;
    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::ServerEmojiDeleted {
            server_id,
            emoji_id,
        },
    );

    Ok(Json(serde_json::json!({
        "deleted": true,
        "id": emoji_id,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::uploads::detect_emoji_image_magic;
    use chrono::Utc;

    #[test]
    fn validate_emoji_name_enforces_2_to_32_ascii_alphanumeric_and_underscore() {
        assert_eq!(validate_emoji_name("  Zeph_Test_01  ").unwrap(), "Zeph_Test_01");
        assert_eq!(validate_emoji_name("ab").unwrap(), "ab");
        let max_32 = "A".repeat(32);
        assert_eq!(validate_emoji_name(&max_32).unwrap(), max_32);

        for invalid in [
            "",
            "   ",
            "a",
            &"A".repeat(33),
            "bad name",
            "bad-name",
            "bad!",
            "zeph.emoji",
            "cáo_tuyết",
            "pepe🦊",
            "a\nb",
        ] {
            assert!(
                matches!(validate_emoji_name(invalid), Err(AppError::BadRequest(_))),
                "Expected {invalid:?} to fail validate_emoji_name"
            );
        }
    }

    #[test]
    fn detect_emoji_image_magic_accepts_only_png_webp_gif_and_detects_animated_chunks() {
        // Static PNG
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        assert_eq!(
            validate_emoji_image_bytes(png).unwrap(),
            ("image/png", "png", false)
        );

        // Animated GIF89a & GIF87a
        let gif89 = b"GIF89a\x01\x00\x01\x00\x80\x00\x00";
        assert_eq!(
            validate_emoji_image_bytes(gif89).unwrap(),
            ("image/gif", "gif", true)
        );
        let gif87 = b"GIF87a\x01\x00\x01\x00\x80\x00\x00";
        assert_eq!(
            validate_emoji_image_bytes(gif87).unwrap(),
            ("image/gif", "gif", true)
        );

        // Static WebP (VP8L)
        let static_webp = b"RIFF\x18\x00\x00\x00WEBPVP8L\x0c\x00\x00\x00\x2f\x00\x00\x00";
        assert_eq!(
            validate_emoji_image_bytes(static_webp).unwrap(),
            ("image/webp", "webp", false)
        );

        // Animated WebP via ANIM chunk (even after an ICCP chunk)
        let mut anim_webp = Vec::new();
        anim_webp.extend_from_slice(b"RIFF\x24\x00\x00\x00WEBP");
        anim_webp.extend_from_slice(b"ICCP\x04\x00\x00\x00abcd");
        anim_webp.extend_from_slice(b"ANIM\x06\x00\x00\x00\x00\x00\x00\x00\x00\x00");
        assert_eq!(
            validate_emoji_image_bytes(&anim_webp).unwrap(),
            ("image/webp", "webp", true)
        );

        // Animated WebP via VP8X animation flag (bit 0x02)
        let vp8x_anim = b"RIFF\x1e\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00";
        assert_eq!(
            validate_emoji_image_bytes(vp8x_anim).unwrap(),
            ("image/webp", "webp", true)
        );

        // Reject SVG, XML+SVG, HTML, JPEG, PE EXE, JS script, empty/truncated
        let rejected_payloads: &[&[u8]] = &[
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>",
            b"<?xml version=\"1.0\"?><svg></svg>",
            b"<!DOCTYPE html><html><body>xss</body></html>",
            b"<html><script>alert(1)</script></html>",
            b"\xFF\xD8\xFF\xE0\x00\x10JFIF\x00",
            b"MZ\x90\x00\x03\x00\x00\x00",
            b"console.log('pwned');",
            b"\x89PNG\r\n",
            b"",
        ];
        for bad in rejected_payloads {
            assert!(
                detect_emoji_image_magic(bad).is_none(),
                "Expected payload {bad:?} to be rejected"
            );
            assert!(matches!(
                validate_emoji_image_bytes(bad),
                Err(AppError::BadRequest(_))
            ));
        }
    }

    #[test]
    fn parse_reaction_emoji_supports_unicode_and_strict_ce_uuid() {
        assert_eq!(
            parse_reaction_emoji("  👍  ").unwrap(),
            ParsedReactionEmoji::Unicode("👍".to_string())
        );
        assert_eq!(
            parse_reaction_emoji("❤️").unwrap(),
            ParsedReactionEmoji::Unicode("❤️".to_string())
        );

        let id = Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000").unwrap();
        assert_eq!(
            parse_reaction_emoji("  ce:550E8400-E29B-41D4-A716-446655440000 ").unwrap(),
            ParsedReactionEmoji::Custom {
                token: "ce:550e8400-e29b-41d4-a716-446655440000".to_string(),
                emoji_id: id,
            }
        );

        for invalid in [
            "",
            "   ",
            "ce:",
            "ce:not-a-uuid",
            "ce:12345",
            "ce:550e8400e29b41d4a716446655440000",
            "ce:{550e8400-e29b-41d4-a716-446655440000}",
            "ce:550e8400-e29b-41d4-a716-44665544000g",
            &"🔥".repeat(129),
        ] {
            assert!(
                matches!(parse_reaction_emoji(invalid), Err(AppError::BadRequest(_))),
                "Expected reaction {invalid:?} to be rejected"
            );
        }
    }

    #[test]
    fn server_emoji_ws_events_serialize_without_leaking_storage_path() {
        let server_id = Uuid::new_v4();
        let emoji_id = Uuid::new_v4();
        let model = ServerEmoji {
            id: emoji_id,
            server_id,
            name: "Zeph_Test".to_string(),
            image_url: "https://example.supabase.co/storage/v1/object/public/uploads/emojis/x.png"
                .to_string(),
            storage_path: Some("emojis/secret_internal_path.png".to_string()),
            animated: false,
            uploaded_by: None,
            created_at: Utc::now(),
        };
        let resp: ServerEmojiResponse = model.into();

        let created_json = serde_json::to_value(ServerWsEvent::ServerEmojiCreated {
            server_id,
            emoji: resp.clone(),
        })
        .unwrap();
        assert_eq!(created_json["type"], "server_emoji_created");
        assert_eq!(created_json["server_id"], server_id.to_string());
        assert_eq!(created_json["emoji"]["id"], emoji_id.to_string());
        assert_eq!(created_json["emoji"]["name"], "Zeph_Test");
        assert_eq!(created_json["emoji"]["animated"], false);
        assert!(created_json["emoji"].get("storage_path").is_none());

        let updated_json = serde_json::to_value(ServerWsEvent::ServerEmojiUpdated {
            server_id,
            emoji: resp,
        })
        .unwrap();
        assert_eq!(updated_json["type"], "server_emoji_updated");
        assert!(updated_json["emoji"].get("storage_path").is_none());

        let deleted_json = serde_json::to_value(ServerWsEvent::ServerEmojiDeleted {
            server_id,
            emoji_id,
        })
        .unwrap();
        assert_eq!(deleted_json["type"], "server_emoji_deleted");
        assert_eq!(deleted_json["server_id"], server_id.to_string());
        assert_eq!(deleted_json["emoji_id"], emoji_id.to_string());
    }
}
