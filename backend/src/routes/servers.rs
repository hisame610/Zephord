use axum::{
    extract::{Multipart, Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        channel::{Channel, ChannelWithMeta},
        role::{ChannelPermissionOverwrite, Role},
        server::{Server, ServerMemberResponse, ServerWithChannels},
        user::resolve_effective_custom_status,
    },
    permissions::{
        compute_base_permissions, compute_channel_permissions, has_permission, highest_role_color,
        load_member_perm_context, perm,
    },
    routes::{
        permissions::{
            get_channel_viewer_ids, get_server_member_ids, spawn_channel_viewers_broadcast,
            spawn_server_broadcast,
        },
        uploads::{
            spawn_delete_supabase_object_if_owned, upload_object_to_supabase,
            validate_project_storage_url, validate_strict_image_bytes,
        },
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

const MAX_SERVER_ICON_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct CreateServerRequest {
    pub name: String,
    pub icon_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateServerRequest {
    pub name: Option<String>,
    pub icon_url: Option<String>,
    #[serde(default)]
    pub clear_icon: bool,
}

#[derive(Debug, Deserialize)]
pub struct DeleteServerRequest {
    pub confirm_name: String,
}

#[derive(Debug, Serialize)]
pub struct ServerIconUploadResponse {
    pub icon_url: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateChannelRequest {
    pub name: String,
    #[serde(default = "default_channel_kind")]
    pub kind: String,
    pub topic: Option<String>,
    pub category_id: Option<Uuid>,
    pub is_private: Option<bool>,
    pub allowed_role_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, sqlx::FromRow)]
struct ServerMemberRow {
    user_id: Uuid,
    username: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    banner_color: String,
    bio: String,
    pronouns: String,
    role: String,
    status: String,
    custom_status_text: String,
    custom_status_emoji: String,
    custom_status_expires_at: Option<DateTime<Utc>>,
    profile_accent_color: String,
    created_at: DateTime<Utc>,
    timeout_until: Option<DateTime<Utc>>,
    server_muted: bool,
    server_deafened: bool,
    is_blocked: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct ServerMemberRoleRow {
    server_id: Uuid,
    role_id: Uuid,
}

#[derive(Debug, sqlx::FromRow)]
struct MemberRolePairRow {
    user_id: Uuid,
    role_id: Uuid,
}

fn default_channel_kind() -> String {
    "text".to_string()
}

async fn fetch_channels_with_meta(
    pool: &PgPool,
    server_ids: &[Uuid],
    user_id: Uuid,
) -> AppResult<Vec<ChannelWithMeta>> {
    let channels = sqlx::query_as::<_, ChannelWithMeta>(
        r#"
        WITH target_channels AS (
            SELECT
                c.id,
                c.server_id,
                c.category_id,
                c.name,
                c.kind,
                c.topic,
                c.position,
                c.created_at,
                c.updated_at,
                COALESCE(crs.muted, FALSE) AS muted,
                COALESCE(crs.last_read_at, sm.joined_at) AS baseline_at
            FROM channels c
            INNER JOIN server_members sm
                ON sm.server_id = c.server_id AND sm.user_id = $2
            LEFT JOIN channel_read_states crs
                ON crs.channel_id = c.id AND crs.user_id = $2
            WHERE c.server_id = ANY($1)
        )
        SELECT
            tc.id,
            tc.server_id,
            tc.category_id,
            tc.name,
            tc.kind,
            tc.topic,
            tc.position,
            tc.created_at,
            tc.updated_at,
            tc.muted,
            COUNT(m.id)::bigint AS unread_count,
            0::bigint AS my_permissions
        FROM target_channels tc
        LEFT JOIN messages m
            ON m.channel_id = tc.id
           AND m.author_id <> $2
           AND m.created_at > tc.baseline_at
        GROUP BY
            tc.id,
            tc.server_id,
            tc.category_id,
            tc.name,
            tc.kind,
            tc.topic,
            tc.position,
            tc.created_at,
            tc.updated_at,
            tc.muted
        ORDER BY tc.position ASC, tc.created_at ASC
        "#,
    )
    .bind(server_ids)
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    Ok(channels)
}

async fn hydrate_servers_with_channels(
    pool: &PgPool,
    servers: Vec<Server>,
    user_id: Uuid,
) -> AppResult<Vec<ServerWithChannels>> {
    if servers.is_empty() {
        return Ok(Vec::new());
    }

    let server_ids: Vec<Uuid> = servers.iter().map(|s| s.id).collect();

    let (channels, roles, my_role_rows, overwrites) = tokio::try_join!(
        fetch_channels_with_meta(pool, &server_ids, user_id),
        async {
            sqlx::query_as::<_, Role>(
                r#"
                SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
                FROM roles
                WHERE server_id = ANY($1)
                "#,
            )
            .bind(&server_ids)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, ServerMemberRoleRow>(
                r#"
                SELECT server_id, role_id
                FROM member_roles
                WHERE server_id = ANY($1) AND user_id = $2
                "#,
            )
            .bind(&server_ids)
            .bind(user_id)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
        async {
            sqlx::query_as::<_, ChannelPermissionOverwrite>(
                r#"
                SELECT cpo.channel_id, cpo.role_id, cpo.allow_bits, cpo.deny_bits
                FROM channel_permission_overwrites cpo
                INNER JOIN channels c ON c.id = cpo.channel_id
                WHERE c.server_id = ANY($1)
                "#,
            )
            .bind(&server_ids)
            .fetch_all(pool)
            .await
            .map_err(AppError::from)
        },
    )?;

    let mut roles_by_server: HashMap<Uuid, Vec<Role>> = HashMap::new();
    for role in roles {
        roles_by_server.entry(role.server_id).or_default().push(role);
    }

    let mut my_roles_by_server: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for row in my_role_rows {
        my_roles_by_server
            .entry(row.server_id)
            .or_default()
            .push(row.role_id);
    }

    let mut overwrites_by_channel: HashMap<Uuid, Vec<ChannelPermissionOverwrite>> = HashMap::new();
    for ow in overwrites {
        overwrites_by_channel
            .entry(ow.channel_id)
            .or_default()
            .push(ow);
    }

    let mut channels_by_server: HashMap<Uuid, Vec<ChannelWithMeta>> = HashMap::new();
    for channel in channels {
        channels_by_server
            .entry(channel.server_id)
            .or_default()
            .push(channel);
    }

    let result = servers
        .into_iter()
        .map(|server| {
            let is_owner = server.owner_id == user_id;
            let server_roles = roles_by_server.remove(&server.id).unwrap_or_default();
            let my_role_ids = my_roles_by_server.remove(&server.id).unwrap_or_default();
            let default_role_id = server_roles.iter().find(|r| r.is_default).map(|r| r.id);
            let base_perms = compute_base_permissions(is_owner, &server_roles, &my_role_ids);

            let raw_channels = channels_by_server.remove(&server.id).unwrap_or_default();
            let visible_channels = raw_channels
                .into_iter()
                .filter_map(|mut ch| {
                    let ch_overwrites = overwrites_by_channel
                        .remove(&ch.id)
                        .unwrap_or_default();
                    let is_private = default_role_id.is_some_and(|everyone_id| {
                        ch_overwrites.iter().any(|ow| {
                            ow.role_id == everyone_id && (ow.deny_bits & perm::VIEW_CHANNEL) != 0
                        })
                    });
                    let ch_perms = compute_channel_permissions(
                        is_owner,
                        base_perms,
                        default_role_id,
                        &my_role_ids,
                        &ch_overwrites,
                    );
                    if has_permission(ch_perms, perm::VIEW_CHANNEL) {
                        ch.my_permissions = ch_perms;
                        ch.is_private = is_private;
                        Some(ch)
                    } else {
                        None
                    }
                })
                .collect();

            ServerWithChannels {
                server,
                my_permissions: base_perms,
                channels: visible_channels,
            }
        })
        .collect();

    Ok(result)
}

pub async fn load_server_with_channels(
    pool: &PgPool,
    server_id: Uuid,
    user_id: Uuid,
) -> AppResult<ServerWithChannels> {
    let server = sqlx::query_as::<_, Server>(
        r#"
        SELECT id, name, icon_url, owner_id, created_at, updated_at
        FROM servers
        WHERE id = $1
        "#,
    )
    .bind(server_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    let mut hydrated = hydrate_servers_with_channels(pool, vec![server], user_id).await?;
    hydrated
        .pop()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))
}

pub async fn create_server(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<CreateServerRequest>,
) -> AppResult<(StatusCode, Json<ServerWithChannels>)> {
    let name = payload.name.trim().to_string();
    if name.is_empty() || name.len() > 100 {
        return Err(AppError::BadRequest(
            "Tên server phải từ 1 đến 100 ký tự.".to_string(),
        ));
    }

    let icon_url = match payload
        .icon_url
        .map(|url| url.trim().to_string())
        .filter(|url| !url.is_empty())
    {
        Some(raw) => Some(validate_project_storage_url(
            &state.config,
            &raw,
            "ảnh đại diện máy chủ",
        )?),
        None => None,
    };

    let mut tx = state.pool.begin().await?;

    let server = sqlx::query_as::<_, Server>(
        r#"
        INSERT INTO servers (name, icon_url, owner_id)
        VALUES ($1, $2, $3)
        RETURNING id, name, icon_url, owner_id, created_at, updated_at
        "#,
    )
    .bind(&name)
    .bind(&icon_url)
    .bind(auth_user.user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO server_members (server_id, user_id, role)
        VALUES ($1, $2, 'owner')
        "#,
    )
    .bind(server.id)
    .bind(auth_user.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO roles (server_id, name, color, permissions, position, is_default, hoist)
        VALUES ($1, '@everyone', NULL, $2, 0, TRUE, FALSE)
        "#,
    )
    .bind(server.id)
    .bind(perm::DEFAULT_EVERYONE)
    .execute(&mut *tx)
    .await?;

    let general_channel = sqlx::query_as::<_, Channel>(
        r#"
        INSERT INTO channels (server_id, name, kind, position)
        VALUES ($1, 'general', 'text', 0)
        RETURNING id, server_id, category_id, name, kind, topic, position, created_at, updated_at
        "#,
    )
    .bind(server.id)
    .fetch_one(&mut *tx)
    .await?;

    let lounge_channel = sqlx::query_as::<_, Channel>(
        r#"
        INSERT INTO channels (server_id, name, kind, position)
        VALUES ($1, 'Lounge', 'voice', 1)
        RETURNING id, server_id, category_id, name, kind, topic, position, created_at, updated_at
        "#,
    )
    .bind(server.id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    let mut general_meta: ChannelWithMeta = general_channel.into();
    general_meta.my_permissions = perm::ALL;
    let mut lounge_meta: ChannelWithMeta = lounge_channel.into();
    lounge_meta.my_permissions = perm::ALL;

    Ok((
        StatusCode::CREATED,
        Json(ServerWithChannels {
            server,
            my_permissions: perm::ALL,
            channels: vec![general_meta, lounge_meta],
        }),
    ))
}

pub async fn list_servers(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<ServerWithChannels>>> {
    let servers = sqlx::query_as::<_, Server>(
        r#"
        SELECT s.id, s.name, s.icon_url, s.owner_id, s.created_at, s.updated_at
        FROM servers s
        INNER JOIN server_members sm ON sm.server_id = s.id
        WHERE sm.user_id = $1
        ORDER BY sm.joined_at ASC, s.created_at ASC
        "#,
    )
    .bind(auth_user.user_id)
    .fetch_all(&state.pool)
    .await?;

    let result = hydrate_servers_with_channels(&state.pool, servers, auth_user.user_id).await?;
    Ok(Json(result))
}

pub async fn list_members(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<ServerMemberResponse>>> {
    let _ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;

    let (rows, server_roles, role_pairs) = tokio::try_join!(
        sqlx::query_as::<_, ServerMemberRow>(
            r#"
            SELECT
                u.id AS user_id,
                u.username,
                u.display_name,
                u.avatar_url,
                u.banner_url,
                u.banner_color,
                u.bio,
                u.pronouns,
                sm.role,
                u.status,
                u.custom_status_text,
                u.custom_status_emoji,
                u.custom_status_expires_at,
                u.profile_accent_color,
                u.created_at,
                sm.timeout_until,
                sm.server_muted,
                sm.server_deafened,
                EXISTS(
                    SELECT 1 FROM user_blocks ub
                    WHERE (ub.blocker_id = u.id AND ub.blocked_id = $2)
                       OR (ub.blocker_id = $2 AND ub.blocked_id = u.id)
                ) AS is_blocked
            FROM server_members sm
            INNER JOIN users u ON u.id = sm.user_id
            WHERE sm.server_id = $1
            ORDER BY COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) ASC
            LIMIT 500
            "#,
        )
        .bind(server_id)
        .bind(auth_user.user_id)
        .fetch_all(&state.pool),
        sqlx::query_as::<_, Role>(
            r#"
            SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
            FROM roles
            WHERE server_id = $1
            "#,
        )
        .bind(server_id)
        .fetch_all(&state.pool),
        sqlx::query_as::<_, MemberRolePairRow>(
            "SELECT user_id, role_id FROM member_roles WHERE server_id = $1",
        )
        .bind(server_id)
        .fetch_all(&state.pool),
    )?;

    let mut roles_by_user: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for pair in role_pairs {
        roles_by_user
            .entry(pair.user_id)
            .or_default()
            .push(pair.role_id);
    }

    let members = rows
        .into_iter()
        .map(|row| {
            let role_ids = roles_by_user.remove(&row.user_id).unwrap_or_default();
            let role_color = highest_role_color(&server_roles, &role_ids);
            let status = if state.ws_hub.is_user_online(row.user_id) && row.status != "offline" {
                row.status
            } else {
                "offline".to_string()
            };
            let activity = if row.is_blocked {
                None
            } else {
                state.ws_hub.get_visible_activity(row.user_id, &status)
            };
            let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
                resolve_effective_custom_status(
                    row.custom_status_text,
                    row.custom_status_emoji,
                    row.custom_status_expires_at,
                );
            ServerMemberResponse {
                user_id: row.user_id,
                username: row.username,
                display_name: row.display_name,
                avatar_url: row.avatar_url,
                banner_url: row.banner_url,
                banner_color: row.banner_color,
                bio: row.bio,
                pronouns: row.pronouns,
                role: row.role,
                status,
                custom_status_text,
                custom_status_emoji,
                custom_status_expires_at,
                profile_accent_color: row.profile_accent_color,
                activity,
                created_at: row.created_at,
                role_ids,
                role_color,
                timeout_until: row.timeout_until,
                server_muted: row.server_muted,
                server_deafened: row.server_deafened,
            }
        })
        .collect();

    Ok(Json(members))
}

pub async fn upload_server_icon(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<Json<ServerIconUploadResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền thay đổi ảnh đại diện máy chủ này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let mut file_data: Option<(String, String, axum::body::Bytes)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| AppError::BadRequest(format!("Dữ liệu ảnh đại diện không hợp lệ: {err}")))?
    {
        if field.name() == Some("file") {
            let original_name = field.file_name().unwrap_or("icon.png").to_string();
            let content_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            let bytes = field.bytes().await.map_err(|err| {
                AppError::BadRequest(format!("Không thể đọc tệp ảnh đại diện: {err}"))
            })?;
            file_data = Some((original_name, content_type, bytes));
            break;
        }
    }

    let (original_name, content_type, bytes) = file_data.ok_or_else(|| {
        AppError::BadRequest("Vui lòng chọn tệp ảnh đại diện máy chủ để tải lên.".to_string())
    })?;

    if bytes.is_empty() {
        return Err(AppError::BadRequest(
            "Tệp ảnh đại diện máy chủ không được để trống.".to_string(),
        ));
    }

    if bytes.len() > MAX_SERVER_ICON_BYTES {
        return Err(AppError::BadRequest(
            "Ảnh đại diện máy chủ không được vượt quá 2MB.".to_string(),
        ));
    }

    let (canonical_mime, ext, _) = validate_strict_image_bytes(
        &bytes,
        &original_name,
        &content_type,
        "Ảnh đại diện máy chủ",
    )?;

    let object_path = format!("server-icons/{}/{}.{}", server_id, Uuid::new_v4(), ext);
    let public_url = upload_object_to_supabase(&state, &object_path, canonical_mime, bytes).await?;

    Ok(Json(ServerIconUploadResponse {
        icon_url: public_url,
    }))
}

pub async fn update_server(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<UpdateServerRequest>,
) -> AppResult<Json<Server>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if !ctx.is_owner() && !has_permission(ctx.base_permissions, perm::MANAGE_SERVER) {
        return Err(AppError::Forbidden(
            "Bạn không có quyền chỉnh sửa cài đặt máy chủ này.".to_string(),
        ));
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let existing = sqlx::query_as::<_, Server>(
        "SELECT id, name, icon_url, owner_id, created_at, updated_at FROM servers WHERE id = $1",
    )
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ yêu cầu.".to_string()))?;

    let old_name = existing.name.clone();
    let old_icon_url = existing.icon_url.clone();

    let next_name = match payload.name {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            let char_len = trimmed.chars().count();
            if !(2..=64).contains(&char_len) {
                return Err(AppError::BadRequest(
                    "Tên máy chủ phải từ 2 đến 64 ký tự.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_icon_url = if payload.clear_icon {
        None
    } else if let Some(raw_url) = payload.icon_url {
        let trimmed = raw_url.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(validate_project_storage_url(
                &state.config,
                trimmed,
                "ảnh đại diện máy chủ",
            )?)
        }
    } else {
        existing.icon_url
    };

    let updated = sqlx::query_as::<_, Server>(
        r#"
        UPDATE servers
        SET name = $2,
            icon_url = $3,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, name, icon_url, owner_id, created_at, updated_at
        "#,
    )
    .bind(server_id)
    .bind(&next_name)
    .bind(&next_icon_url)
    .fetch_one(&state.pool)
    .await?;

    if let Some(ref prev_icon) = old_icon_url {
        if updated.icon_url.as_deref() != Some(prev_icon.as_str()) {
            let icon_prefix = format!("server-icons/{server_id}/");
            let owner_upload_prefix = format!("uploads/{}/", existing.owner_id);
            spawn_delete_supabase_object_if_owned(
                &state,
                prev_icon,
                &[&icon_prefix, &owner_upload_prefix],
            );
        }
    }

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::ServerUpdated {
            server_id,
            server: updated.clone(),
        },
    );

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "server.update",
            target_type: "server",
            target_id: Some(server_id.to_string()),
            target_name: Some(updated.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "old_name": old_name,
                "new_name": updated.name,
                "icon_changed": old_icon_url != updated.icon_url,
            }),
        },
    )
    .await;

    Ok(Json(updated))
}

pub async fn leave_server(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    if ctx.is_owner() {
        return Err(AppError::BadRequest(
            "Chủ máy chủ không thể rời đi. Hãy xóa máy chủ nếu không còn sử dụng.".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;
    let deleted = sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(auth_user.user_id)
        .execute(&mut *tx)
        .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::BadRequest(
            "Bạn không còn là thành viên của máy chủ này.".to_string(),
        ));
    }
    tx.commit().await?;

    let removed_voice = state
        .ws_hub
        .remove_voice_state_if_server(auth_user.user_id, server_id);
    let member_ids = get_server_member_ids(&state.pool, server_id).await?;

    if let Some(prev_voice) = removed_voice {
        let voice_viewers =
            get_channel_viewer_ids(&state.pool, server_id, prev_voice.channel_id)
                .await
                .unwrap_or_default();
        let voice_event = ServerWsEvent::VoiceStateUpdate {
            server_id,
            channel_id: None,
            user_id: auth_user.user_id,
            state: None,
        };
        state.ws_hub.broadcast_to_users(&voice_viewers, &voice_event);
        state.ws_hub.send_to_user(auth_user.user_id, &voice_event);
    }

    let leave_event = ServerWsEvent::MemberRemoved {
        server_id,
        user_id: auth_user.user_id,
        action: "leave".to_string(),
        reason: None,
    };
    state.ws_hub.broadcast_to_users(&member_ids, &leave_event);
    state.ws_hub.send_to_user(auth_user.user_id, &leave_event);

    Ok(Json(serde_json::json!({
        "left": true,
        "server_id": server_id,
    })))
}

pub async fn delete_server(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<DeleteServerRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = state.pool.begin().await?;

    let server = sqlx::query_as::<_, Server>(
        "SELECT id, name, icon_url, owner_id, created_at, updated_at FROM servers WHERE id = $1 FOR UPDATE",
    )
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ yêu cầu.".to_string()))?;

    if server.owner_id != auth_user.user_id {
        return Err(AppError::Forbidden(
            "Chỉ chủ sở hữu máy chủ mới có quyền xóa máy chủ này.".to_string(),
        ));
    }

    if payload.confirm_name != server.name {
        return Err(AppError::BadRequest(
            "Tên máy chủ xác nhận không khớp với tên máy chủ hiện tại.".to_string(),
        ));
    }

    let member_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT user_id FROM server_members WHERE server_id = $1",
    )
    .bind(server_id)
    .fetch_all(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM servers WHERE id = $1")
        .bind(server_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    if let Some(ref prev_icon) = server.icon_url {
        let icon_prefix = format!("server-icons/{server_id}/");
        let owner_upload_prefix = format!("uploads/{}/", server.owner_id);
        spawn_delete_supabase_object_if_owned(
            &state,
            prev_icon,
            &[&icon_prefix, &owner_upload_prefix],
        );
    }

    let removed_voices = state.ws_hub.remove_server_state(server_id);
    for vs in removed_voices {
        state.ws_hub.broadcast_to_users(
            &member_ids,
            &ServerWsEvent::VoiceStateUpdate {
                server_id,
                channel_id: None,
                user_id: vs.user_id,
                state: None,
            },
        );
    }

    state.ws_hub.broadcast_to_users(
        &member_ids,
        &ServerWsEvent::ServerDeleted { server_id },
    );

    Ok(Json(serde_json::json!({
        "deleted": true,
        "server_id": server_id,
    })))
}

pub async fn create_channel(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<CreateChannelRequest>,
) -> AppResult<(StatusCode, Json<ChannelWithMeta>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ctx.ensure_base_perm(
        perm::MANAGE_CHANNELS,
        "Bạn không có quyền thực hiện thao tác này.",
    )?;
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }

    let name = payload.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::BadRequest(
            "Tên kênh phải từ 1 đến 100 ký tự.".to_string(),
        ));
    }

    let kind = payload.kind.trim().to_lowercase();
    if kind != "text" && kind != "voice" {
        return Err(AppError::BadRequest(
            "Loại kênh phải là 'text' hoặc 'voice'.".to_string(),
        ));
    }

    let topic = match payload.topic {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.chars().count() > 500 {
                return Err(AppError::BadRequest(
                    "Chủ đề kênh không được vượt quá 500 ký tự.".to_string(),
                ));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => None,
    };

    let is_private = payload.is_private.unwrap_or(false);

    let mut tx = state.pool.begin().await?;

    if let Some(cat_id) = payload.category_id {
        let valid_cat = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM channel_categories WHERE id = $1 AND server_id = $2 FOR KEY SHARE",
        )
        .bind(cat_id)
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?;

        if valid_cat.is_none() {
            return Err(AppError::BadRequest(
                "Danh mục kênh không tồn tại hoặc không thuộc máy chủ này.".to_string(),
            ));
        }
    }

    let mut channel = sqlx::query_as::<_, Channel>(
        r#"
        INSERT INTO channels (server_id, category_id, name, kind, topic, position)
        SELECT
            $1,
            $2,
            $3,
            $4,
            $5,
            COALESCE((SELECT MAX(position) + 1 FROM channels WHERE server_id = $1), 0)
        RETURNING id, server_id, category_id, name, kind, topic, position, created_at, updated_at
        "#,
    )
    .bind(server_id)
    .bind(payload.category_id)
    .bind(&name)
    .bind(&kind)
    .bind(&topic)
    .fetch_one(&mut *tx)
    .await?;

    let mut inserted_overwrites: Vec<ChannelPermissionOverwrite> = Vec::new();

    if is_private {
        let everyone_role_id = match ctx.default_role_id {
            Some(id) => id,
            None => sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM roles WHERE server_id = $1 AND is_default = TRUE LIMIT 1",
            )
            .bind(server_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| {
                AppError::NotFound("Không tìm thấy vai trò mặc định @everyone của máy chủ.".to_string())
            })?,
        };

        let everyone_ow = sqlx::query_as::<_, ChannelPermissionOverwrite>(
            r#"
            INSERT INTO channel_permission_overwrites (channel_id, role_id, allow_bits, deny_bits)
            VALUES ($1, $2, 0, $3)
            ON CONFLICT (channel_id, role_id)
            DO UPDATE SET allow_bits = 0, deny_bits = EXCLUDED.deny_bits
            RETURNING channel_id, role_id, allow_bits, deny_bits
            "#,
        )
        .bind(channel.id)
        .bind(everyone_role_id)
        .bind(perm::VIEW_CHANNEL)
        .fetch_one(&mut *tx)
        .await?;
        inserted_overwrites.push(everyone_ow);

        if let Some(allowed_ids) = payload.allowed_role_ids {
            let valid_custom_roles: HashSet<Uuid> = ctx
                .server_roles
                .iter()
                .filter(|r| !r.is_default)
                .map(|r| r.id)
                .collect();

            let mut seen = HashSet::new();
            for role_id in allowed_ids {
                if valid_custom_roles.contains(&role_id) && seen.insert(role_id) {
                    let role_ow = sqlx::query_as::<_, ChannelPermissionOverwrite>(
                        r#"
                        INSERT INTO channel_permission_overwrites (channel_id, role_id, allow_bits, deny_bits)
                        VALUES ($1, $2, $3, 0)
                        ON CONFLICT (channel_id, role_id)
                        DO UPDATE SET allow_bits = EXCLUDED.allow_bits, deny_bits = 0
                        RETURNING channel_id, role_id, allow_bits, deny_bits
                        "#,
                    )
                    .bind(channel.id)
                    .bind(role_id)
                    .bind(perm::VIEW_CHANNEL)
                    .fetch_one(&mut *tx)
                    .await?;
                    inserted_overwrites.push(role_ow);
                }
            }
        }

        channel.is_private = true;
    }

    tx.commit().await?;

    let event = ServerWsEvent::ChannelCreated {
        server_id,
        channel: channel.clone(),
    };
    if is_private {
        spawn_channel_viewers_broadcast(
            state.pool.clone(),
            state.ws_hub.clone(),
            server_id,
            channel.id,
            event,
        );
    } else {
        spawn_server_broadcast(state.pool.clone(), state.ws_hub.clone(), server_id, event);
    }

    let creator_ch_perms = compute_channel_permissions(
        ctx.is_owner(),
        ctx.base_permissions,
        ctx.default_role_id,
        &ctx.member_role_ids,
        &inserted_overwrites,
    );

    let mut meta: ChannelWithMeta = channel.into();
    meta.my_permissions = creator_ch_perms;

    crate::routes::audit_logs::record_audit_log(
        &state.pool,
        crate::routes::audit_logs::AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "channel.create",
            target_type: "channel",
            target_id: Some(meta.id.to_string()),
            target_name: Some(meta.name.clone()),
            reason: None,
            metadata: serde_json::json!({
                "kind": meta.kind,
                "is_private": meta.is_private,
                "category_id": meta.category_id,
            }),
        },
    )
    .await;

    Ok((StatusCode::CREATED, Json(meta)))
}
