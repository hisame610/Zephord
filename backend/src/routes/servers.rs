use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::PgPool;
use std::collections::HashMap;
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
    routes::permissions::spawn_server_broadcast,
    state::AppState,
    ws::protocol::ServerWsEvent,
};

#[derive(Debug, Deserialize)]
pub struct CreateServerRequest {
    pub name: String,
    pub icon_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateChannelRequest {
    pub name: String,
    #[serde(default = "default_channel_kind")]
    pub kind: String,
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
                c.name,
                c.kind,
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
            tc.name,
            tc.kind,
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
            tc.name,
            tc.kind,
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
                    let ch_perms = compute_channel_permissions(
                        is_owner,
                        base_perms,
                        default_role_id,
                        &my_role_ids,
                        &ch_overwrites,
                    );
                    if has_permission(ch_perms, perm::VIEW_CHANNEL) {
                        ch.my_permissions = ch_perms;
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

    let icon_url = payload
        .icon_url
        .map(|url| url.trim().to_string())
        .filter(|url| !url.is_empty());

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
        RETURNING id, server_id, name, kind, position, created_at, updated_at
        "#,
    )
    .bind(server.id)
    .fetch_one(&mut *tx)
    .await?;

    let lounge_channel = sqlx::query_as::<_, Channel>(
        r#"
        INSERT INTO channels (server_id, name, kind, position)
        VALUES ($1, 'Lounge', 'voice', 1)
        RETURNING id, server_id, name, kind, position, created_at, updated_at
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
                sm.server_deafened
            FROM server_members sm
            INNER JOIN users u ON u.id = sm.user_id
            WHERE sm.server_id = $1
            ORDER BY COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) ASC
            "#,
        )
        .bind(server_id)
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

    let name = payload.name.trim().to_string();
    if name.is_empty() || name.len() > 100 {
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

    let channel = sqlx::query_as::<_, Channel>(
        r#"
        INSERT INTO channels (server_id, name, kind, position)
        SELECT
            $1,
            $2,
            $3,
            COALESCE((SELECT MAX(position) + 1 FROM channels WHERE server_id = $1), 0)
        RETURNING id, server_id, name, kind, position, created_at, updated_at
        "#,
    )
    .bind(server_id)
    .bind(&name)
    .bind(&kind)
    .fetch_one(&state.pool)
    .await?;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::ChannelCreated {
            server_id,
            channel: channel.clone(),
        },
    );

    let mut meta: ChannelWithMeta = channel.into();
    meta.my_permissions = if ctx.is_owner() {
        perm::ALL
    } else {
        ctx.base_permissions
    };

    Ok((StatusCode::CREATED, Json(meta)))
}
