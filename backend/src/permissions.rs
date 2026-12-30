use chrono::{DateTime, Utc};
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{
        channel::Channel,
        role::{ChannelPermissionOverwrite, Role},
        server::ServerMemberResponse,
        user::resolve_effective_custom_status,
    },
    ws::hub::WsHub,
};

pub mod perm {
    pub const ADMINISTRATOR: i64 = 1 << 0;
    pub const MANAGE_SERVER: i64 = 1 << 1;
    pub const MANAGE_ROLES: i64 = 1 << 2;
    pub const MANAGE_CHANNELS: i64 = 1 << 3;
    pub const KICK_MEMBERS: i64 = 1 << 4;
    pub const BAN_MEMBERS: i64 = 1 << 5;
    pub const TIMEOUT_MEMBERS: i64 = 1 << 6;
    pub const MANAGE_MESSAGES: i64 = 1 << 7;
    pub const VIEW_CHANNEL: i64 = 1 << 8;
    #[allow(dead_code)]
    pub const VIEW_CHANNELS: i64 = VIEW_CHANNEL;
    pub const SEND_MESSAGES: i64 = 1 << 9;
    pub const ATTACH_FILES: i64 = 1 << 10;
    pub const CONNECT_VOICE: i64 = 1 << 11;
    pub const SPEAK_VOICE: i64 = 1 << 12;
    pub const MUTE_MEMBERS: i64 = 1 << 13;
    pub const MOVE_MEMBERS: i64 = 1 << 14;
    pub const CREATE_INVITE: i64 = 1 << 15;
    pub const MANAGE_SOUNDBOARD: i64 = 1 << 16;
    pub const ADD_REACTIONS: i64 = 1 << 17;
    pub const READ_MESSAGE_HISTORY: i64 = 1 << 18;
    pub const MENTION_EVERYONE: i64 = 1 << 19;
    pub const STREAM_VIDEO: i64 = 1 << 20;
    pub const USE_SOUNDBOARD: i64 = 1 << 21;
    pub const DEAFEN_MEMBERS: i64 = 1 << 22;

    pub const DEFAULT_EVERYONE: i64 = VIEW_CHANNEL
        | CREATE_INVITE
        | SEND_MESSAGES
        | ATTACH_FILES
        | ADD_REACTIONS
        | READ_MESSAGE_HISTORY
        | MENTION_EVERYONE
        | CONNECT_VOICE
        | SPEAK_VOICE
        | STREAM_VIDEO
        | USE_SOUNDBOARD;
    pub const ALL: i64 = (1 << 23) - 1;
}

#[derive(Debug, Clone)]
pub struct MemberPermContext {
    #[allow(dead_code)]
    pub server_id: Uuid,
    pub user_id: Uuid,
    pub owner_id: Uuid,
    pub base_permissions: i64,
    pub highest_position: i32,
    pub server_roles: Vec<Role>,
    pub member_role_ids: Vec<Uuid>,
    #[allow(dead_code)]
    pub default_role_id: Option<Uuid>,
    pub timeout_until: Option<DateTime<Utc>>,
    pub server_muted: bool,
    pub server_deafened: bool,
}

impl MemberPermContext {
    pub fn is_owner(&self) -> bool {
        self.user_id == self.owner_id
    }

    pub fn is_timed_out(&self) -> bool {
        self.timeout_until.is_some_and(|until| until > Utc::now())
    }

    pub fn ensure_not_timed_out(&self) -> AppResult<()> {
        if self.is_timed_out() {
            return Err(AppError::Forbidden(
                "Bạn đang bị tạm khóa (Timeout) trong server này.".to_string(),
            ));
        }
        Ok(())
    }

    pub fn ensure_base_perm(&self, bit: i64, msg: &str) -> AppResult<()> {
        if !has_permission(self.base_permissions, bit) {
            return Err(AppError::Forbidden(msg.to_string()));
        }
        Ok(())
    }

    pub fn can_manage_position(&self, position: i32) -> bool {
        self.is_owner() || self.highest_position > position
    }

    pub fn can_moderate_target(&self, target: &MemberPermContext) -> AppResult<()> {
        if self.user_id == target.user_id {
            return Err(AppError::BadRequest(
                "Bạn không thể thực hiện thao tác kiểm duyệt lên chính mình.".to_string(),
            ));
        }
        if target.is_owner() {
            return Err(AppError::Forbidden(
                "Bạn không thể kiểm duyệt chủ sở hữu server.".to_string(),
            ));
        }
        if !self.is_owner() && self.highest_position <= target.highest_position {
            return Err(AppError::Forbidden(
                "Thành viên này có vai trò ngang hoặc cao hơn bạn.".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, sqlx::FromRow)]
struct ServerMembershipRow {
    owner_id: Uuid,
    is_member: bool,
    timeout_until: Option<DateTime<Utc>>,
    server_muted: Option<bool>,
    server_deafened: Option<bool>,
}

#[derive(Debug, sqlx::FromRow)]
struct ChannelMembershipRow {
    id: Uuid,
    server_id: Uuid,
    category_id: Option<Uuid>,
    name: String,
    kind: String,
    topic: Option<String>,
    position: i32,
    slowmode_seconds: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    owner_id: Uuid,
    is_member: bool,
    timeout_until: Option<DateTime<Utc>>,
    server_muted: Option<bool>,
    server_deafened: Option<bool>,
}

#[derive(Debug, sqlx::FromRow)]
struct MemberRolePairRow {
    user_id: Uuid,
    role_id: Uuid,
}

#[derive(Debug, sqlx::FromRow)]
struct MemberProfileRow {
    user_id: Uuid,
    username: String,
    display_name: Option<String>,
    nickname: Option<String>,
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

pub fn has_permission(perms: i64, bit: i64) -> bool {
    (perms & perm::ADMINISTRATOR) != 0 || (perms & bit) == bit
}

pub fn is_exempt_from_slowmode(ctx: &MemberPermContext, channel_perms: i64) -> bool {
    ctx.is_owner()
        || has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_CHANNELS)
        || has_permission(channel_perms, perm::MANAGE_CHANNELS)
        || has_permission(channel_perms, perm::MANAGE_MESSAGES)
}

pub fn compute_base_permissions(
    is_owner: bool,
    server_roles: &[Role],
    member_role_ids: &[Uuid],
) -> i64 {
    if is_owner {
        return perm::ALL;
    }

    let mut perms = server_roles
        .iter()
        .find(|r| r.is_default)
        .map_or(perm::DEFAULT_EVERYONE, |r| r.permissions);

    for role in server_roles {
        if member_role_ids.contains(&role.id) {
            perms |= role.permissions;
        }
    }

    if (perms & perm::ADMINISTRATOR) != 0 {
        return perm::ALL;
    }

    perms
}

pub fn compute_channel_permissions(
    is_owner: bool,
    base_perms: i64,
    default_role_id: Option<Uuid>,
    member_role_ids: &[Uuid],
    overwrites: &[ChannelPermissionOverwrite],
) -> i64 {
    if is_owner || (base_perms & perm::ADMINISTRATOR) != 0 {
        return perm::ALL;
    }

    let mut perms = base_perms;

    if let Some(everyone_id) = default_role_id {
        if let Some(ow) = overwrites.iter().find(|o| o.role_id == everyone_id) {
            perms = (perms & !ow.deny_bits) | ow.allow_bits;
        }
    }

    let mut allow_all: i64 = 0;
    let mut deny_all: i64 = 0;
    for ow in overwrites {
        if Some(ow.role_id) != default_role_id && member_role_ids.contains(&ow.role_id) {
            allow_all |= ow.allow_bits;
            deny_all |= ow.deny_bits;
        }
    }

    perms = (perms & !deny_all) | allow_all;
    perms
}

pub fn highest_role_position(server_roles: &[Role], member_role_ids: &[Uuid]) -> i32 {
    server_roles
        .iter()
        .filter(|r| member_role_ids.contains(&r.id))
        .map(|r| r.position)
        .max()
        .unwrap_or(0)
}

pub fn highest_role_color(server_roles: &[Role], member_role_ids: &[Uuid]) -> Option<String> {
    server_roles
        .iter()
        .filter(|r| member_role_ids.contains(&r.id))
        .filter_map(|r| {
            let trimmed = r.color.as_deref()?.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some((r.position, trimmed.to_string()))
            }
        })
        .max_by_key(|(pos, _)| *pos)
        .map(|(_, color)| color)
}

pub async fn load_member_perm_context(
    pool: &PgPool,
    server_id: Uuid,
    user_id: Uuid,
) -> AppResult<MemberPermContext> {
    let membership_fut = sqlx::query_as::<_, ServerMembershipRow>(
        r#"
        SELECT
            s.owner_id,
            (sm.user_id IS NOT NULL) AS is_member,
            sm.timeout_until,
            sm.server_muted,
            sm.server_deafened
        FROM servers s
        LEFT JOIN server_members sm
            ON sm.server_id = s.id AND sm.user_id = $2
        WHERE s.id = $1
        "#,
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_optional(pool);

    let roles_fut = sqlx::query_as::<_, Role>(
        r#"
        SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
        FROM roles
        WHERE server_id = $1
        ORDER BY position ASC, created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(pool);

    let member_roles_fut = sqlx::query_scalar::<_, Uuid>(
        "SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_all(pool);

    let (membership_opt, server_roles, member_role_ids) =
        tokio::try_join!(membership_fut, roles_fut, member_roles_fut)?;

    let membership =
        membership_opt.ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    if !membership.is_member {
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    }

    let is_owner = membership.owner_id == user_id;
    let default_role_id = server_roles.iter().find(|r| r.is_default).map(|r| r.id);
    let base_permissions = compute_base_permissions(is_owner, &server_roles, &member_role_ids);
    let highest_position = highest_role_position(&server_roles, &member_role_ids);

    Ok(MemberPermContext {
        server_id,
        user_id,
        owner_id: membership.owner_id,
        base_permissions,
        highest_position,
        server_roles,
        member_role_ids,
        default_role_id,
        timeout_until: membership.timeout_until,
        server_muted: membership.server_muted.unwrap_or(false),
        server_deafened: membership.server_deafened.unwrap_or(false),
    })
}

pub async fn load_channel_perm_context(
    pool: &PgPool,
    channel_id: Uuid,
    user_id: Uuid,
) -> AppResult<(Channel, MemberPermContext, i64)> {
    let channel_membership_fut = sqlx::query_as::<_, ChannelMembershipRow>(
        r#"
        SELECT
            c.id,
            c.server_id,
            c.category_id,
            c.name,
            c.kind,
            c.topic,
            c.position,
            c.slowmode_seconds,
            c.created_at,
            c.updated_at,
            s.owner_id,
            (sm.user_id IS NOT NULL) AS is_member,
            sm.timeout_until,
            sm.server_muted,
            sm.server_deafened
        FROM channels c
        INNER JOIN servers s ON s.id = c.server_id
        LEFT JOIN server_members sm
            ON sm.server_id = s.id AND sm.user_id = $2
        WHERE c.id = $1
        "#,
    )
    .bind(channel_id)
    .bind(user_id)
    .fetch_optional(pool);

    let roles_fut = sqlx::query_as::<_, Role>(
        r#"
        SELECT r.id, r.server_id, r.name, r.color, r.permissions, r.position, r.is_default, r.hoist, r.created_at
        FROM roles r
        INNER JOIN channels c ON c.server_id = r.server_id
        WHERE c.id = $1
        ORDER BY r.position ASC, r.created_at ASC
        "#,
    )
    .bind(channel_id)
    .fetch_all(pool);

    let member_roles_fut = sqlx::query_scalar::<_, Uuid>(
        r#"
        SELECT mr.role_id
        FROM member_roles mr
        INNER JOIN channels c ON c.server_id = mr.server_id
        WHERE c.id = $1 AND mr.user_id = $2
        "#,
    )
    .bind(channel_id)
    .bind(user_id)
    .fetch_all(pool);

    let overwrites_fut = sqlx::query_as::<_, ChannelPermissionOverwrite>(
        r#"
        SELECT channel_id, role_id, allow_bits, deny_bits
        FROM channel_permission_overwrites
        WHERE channel_id = $1
        "#,
    )
    .bind(channel_id)
    .fetch_all(pool);

    let (cm_opt, server_roles, member_role_ids, overwrites) = tokio::try_join!(
        channel_membership_fut,
        roles_fut,
        member_roles_fut,
        overwrites_fut,
    )?;

    let cm = cm_opt
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    if !cm.is_member {
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    }

    let is_owner = cm.owner_id == user_id;
    let default_role_id = server_roles.iter().find(|r| r.is_default).map(|r| r.id);
    let is_private = default_role_id.is_some_and(|everyone_id| {
        overwrites
            .iter()
            .any(|ow| ow.role_id == everyone_id && (ow.deny_bits & perm::VIEW_CHANNEL) != 0)
    });

    let channel = Channel {
        id: cm.id,
        server_id: cm.server_id,
        category_id: cm.category_id,
        name: cm.name,
        kind: cm.kind,
        topic: cm.topic,
        position: cm.position,
        slowmode_seconds: cm.slowmode_seconds,
        is_private,
        created_at: cm.created_at,
        updated_at: cm.updated_at,
    };

    let base_permissions = compute_base_permissions(is_owner, &server_roles, &member_role_ids);
    let highest_position = highest_role_position(&server_roles, &member_role_ids);
    let channel_perms = compute_channel_permissions(
        is_owner,
        base_permissions,
        default_role_id,
        &member_role_ids,
        &overwrites,
    );

    let ctx = MemberPermContext {
        server_id: cm.server_id,
        user_id,
        owner_id: cm.owner_id,
        base_permissions,
        highest_position,
        server_roles,
        member_role_ids,
        default_role_id,
        timeout_until: cm.timeout_until,
        server_muted: cm.server_muted.unwrap_or(false),
        server_deafened: cm.server_deafened.unwrap_or(false),
    };

    Ok((channel, ctx, channel_perms))
}

pub async fn fetch_member_role_colors(
    pool: &PgPool,
    server_id: Uuid,
    user_ids: &[Uuid],
) -> AppResult<HashMap<Uuid, String>> {
    if user_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let roles_fut = sqlx::query_as::<_, Role>(
        r#"
        SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
        FROM roles
        WHERE server_id = $1
        "#,
    )
    .bind(server_id)
    .fetch_all(pool);

    let pairs_fut = sqlx::query_as::<_, MemberRolePairRow>(
        r#"
        SELECT user_id, role_id
        FROM member_roles
        WHERE server_id = $1 AND user_id = ANY($2)
        "#,
    )
    .bind(server_id)
    .bind(user_ids)
    .fetch_all(pool);

    let (server_roles, pairs) = tokio::try_join!(roles_fut, pairs_fut)?;

    let mut by_user: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for pair in pairs {
        by_user.entry(pair.user_id).or_default().push(pair.role_id);
    }

    let mut colors = HashMap::new();
    for (uid, role_ids) in by_user {
        if let Some(color) = highest_role_color(&server_roles, &role_ids) {
            colors.insert(uid, color);
        }
    }

    Ok(colors)
}

pub async fn build_member_response(
    pool: &PgPool,
    ws_hub: &WsHub,
    server_id: Uuid,
    user_id: Uuid,
) -> AppResult<ServerMemberResponse> {
    let profile_fut = sqlx::query_as::<_, MemberProfileRow>(
        r#"
        SELECT
            u.id AS user_id,
            u.username,
            u.display_name,
            sm.nickname,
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
        WHERE sm.server_id = $1 AND sm.user_id = $2
        "#,
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_optional(pool);

    let roles_fut = sqlx::query_as::<_, Role>(
        r#"
        SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
        FROM roles
        WHERE server_id = $1
        ORDER BY position ASC, created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(pool);

    let role_ids_fut = sqlx::query_scalar::<_, Uuid>(
        "SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_all(pool);

    let (profile_opt, server_roles, role_ids) =
        tokio::try_join!(profile_fut, roles_fut, role_ids_fut)?;

    let row = profile_opt
        .ok_or_else(|| AppError::NotFound("Không tìm thấy thành viên trong server.".to_string()))?;

    let role_color = highest_role_color(&server_roles, &role_ids);
    let status = if ws_hub.is_user_online(row.user_id) && row.status != "offline" {
        row.status
    } else {
        "offline".to_string()
    };
    let activity = ws_hub.get_visible_activity(row.user_id, &status);

    let (custom_status_text, custom_status_emoji, custom_status_expires_at) =
        resolve_effective_custom_status(
            row.custom_status_text,
            row.custom_status_emoji,
            row.custom_status_expires_at,
        );

    Ok(ServerMemberResponse {
        user_id: row.user_id,
        username: row.username,
        display_name: row.display_name,
        nickname: row.nickname,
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
    })
}
