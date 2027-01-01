use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer};
use sqlx::PgPool;
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        role::Role,
        role_menu::{
            DeleteRoleMenuResponse, RoleMenuItemResponse, RoleMenuResponse, ToggleSelfRoleResponse,
        },
    },
    permissions::{has_permission, load_member_perm_context, perm, MemberPermContext},
    routes::{
        audit_logs::{record_audit_log, AuditLogEntry},
        permissions::spawn_server_broadcast,
    },
    state::AppState,
    ws::protocol::ServerWsEvent,
};

pub const MAX_ROLE_MENUS_PER_SERVER: i64 = 20;
pub const MAX_ITEMS_PER_ROLE_MENU: usize = 25;
pub const MAX_ROLE_MENU_TITLE_CHARS: usize = 80;
pub const MAX_ROLE_MENU_DESCRIPTION_CHARS: usize = 300;
pub const MAX_ROLE_MENU_ITEM_LABEL_CHARS: usize = 60;
pub const MAX_ROLE_MENU_ITEM_DESCRIPTION_CHARS: usize = 120;
pub const MAX_ROLE_MENU_ITEM_EMOJI_CHARS: usize = 64;
const MAX_ROLE_MENU_POSITION: i32 = 10_000;

/// Bitmask of all administrative, server/channel/role/resource management, and moderation
/// permissions that must NEVER be granted via self-assign role menus.
pub const FORBIDDEN_SELF_ASSIGN_PERMS: i64 = perm::ADMINISTRATOR
    | perm::MANAGE_SERVER
    | perm::MANAGE_ROLES
    | perm::MANAGE_CHANNELS
    | perm::KICK_MEMBERS
    | perm::BAN_MEMBERS
    | perm::TIMEOUT_MEMBERS
    | perm::MANAGE_MESSAGES
    | perm::MUTE_MEMBERS
    | perm::MOVE_MEMBERS
    | perm::MANAGE_SOUNDBOARD
    | perm::DEAFEN_MEMBERS;

const ROLE_MENU_MANAGE_RATE_MAX: u32 = 25;
const ROLE_MENU_MANAGE_RATE_WINDOW: Duration = Duration::from_secs(60);
const ROLE_MENU_TOGGLE_RATE_MAX: u32 = 45;
const ROLE_MENU_TOGGLE_RATE_WINDOW: Duration = Duration::from_secs(30);

pub const fn is_role_self_assignable(is_default: bool, permissions: i64) -> bool {
    !is_default && (permissions & FORBIDDEN_SELF_ASSIGN_PERMS) == 0
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
pub struct RoleMenuItemInput {
    pub role_id: Uuid,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub position: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct CreateRoleMenuRequest {
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub selection_mode: Option<String>,
    #[serde(default)]
    pub position: Option<i32>,
    pub items: Vec<RoleMenuItemInput>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRoleMenuRequest {
    pub title: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub description: Option<Option<String>>,
    pub selection_mode: Option<String>,
    pub position: Option<i32>,
    pub items: Option<Vec<RoleMenuItemInput>>,
}

#[derive(Debug, Deserialize)]
pub struct ToggleSelfRoleRequest {
    pub role_id: Uuid,
}

#[derive(Debug, Clone)]
pub(crate) struct ValidatedRoleMenuItem {
    pub role_id: Uuid,
    pub label: Option<String>,
    pub emoji: Option<String>,
    pub description: Option<String>,
    pub position: i32,
}

#[derive(Debug, sqlx::FromRow)]
struct RoleMenuRow {
    id: Uuid,
    server_id: Uuid,
    title: String,
    description: Option<String>,
    selection_mode: String,
    position: i32,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct RoleMenuItemJoinedRow {
    menu_id: Uuid,
    role_id: Uuid,
    role_name: String,
    role_color: Option<String>,
    role_position: i32,
    role_is_default: bool,
    role_permissions: i64,
    label: Option<String>,
    emoji: Option<String>,
    description: Option<String>,
    position: i32,
    assigned: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct ExistingRoleMenuRow {
    title: String,
    description: Option<String>,
    selection_mode: String,
    position: i32,
}

#[derive(Debug, sqlx::FromRow)]
struct LockedMemberRow {
    owner_id: Uuid,
    timeout_until: Option<DateTime<Utc>>,
}

#[derive(Debug, sqlx::FromRow)]
struct ToggleTargetRow {
    selection_mode: String,
    is_default: bool,
    permissions: i64,
}

#[derive(Debug, sqlx::FromRow)]
struct HeldRoleRow {
    id: Uuid,
    position: i32,
    color: Option<String>,
}

pub(crate) fn validate_menu_title(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_ROLE_MENU_TITLE_CHARS {
        return Err(AppError::BadRequest(
            "Tiêu đề bảng vai trò phải từ 1 đến 80 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Tiêu đề bảng vai trò không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_menu_description(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_ROLE_MENU_DESCRIPTION_CHARS {
        return Err(AppError::BadRequest(
            "Mô tả bảng vai trò không được vượt quá 300 ký tự.".to_string(),
        ));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
    {
        return Err(AppError::BadRequest(
            "Mô tả bảng vai trò chứa ký tự điều khiển không hợp lệ.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn validate_selection_mode(raw: Option<&str>) -> AppResult<String> {
    let Some(s) = raw else {
        return Ok("multiple".to_string());
    };
    let normalized = s.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "single" | "multiple" => Ok(normalized),
        _ => Err(AppError::BadRequest(
            "Chế độ chọn vai trò không hợp lệ (chỉ chấp nhận single hoặc multiple).".to_string(),
        )),
    }
}

pub(crate) fn validate_position(raw: Option<i32>, default_pos: i32) -> AppResult<i32> {
    let pos = raw.unwrap_or(default_pos);
    if !(0..=MAX_ROLE_MENU_POSITION).contains(&pos) {
        return Err(AppError::BadRequest(
            "Thứ tự hiển thị phải nằm trong khoảng từ 0 đến 10000.".to_string(),
        ));
    }
    Ok(pos)
}

pub(crate) fn validate_item_label(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_ROLE_MENU_ITEM_LABEL_CHARS {
        return Err(AppError::BadRequest(
            "Nhãn mục vai trò không được vượt quá 60 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Nhãn mục vai trò không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn validate_item_description(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_ROLE_MENU_ITEM_DESCRIPTION_CHARS {
        return Err(AppError::BadRequest(
            "Mô tả mục vai trò không được vượt quá 120 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Mô tả mục vai trò không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn validate_item_emoji(raw: Option<&str>) -> AppResult<(Option<String>, Option<Uuid>)> {
    let Some(s) = raw else {
        return Ok((None, None));
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok((None, None));
    }
    if trimmed.chars().count() > MAX_ROLE_MENU_ITEM_EMOJI_CHARS {
        return Err(AppError::BadRequest(
            "Biểu tượng cảm xúc của mục vai trò không được vượt quá 64 ký tự.".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "Biểu tượng cảm xúc không được chứa ký tự điều khiển.".to_string(),
        ));
    }
    if let Some(raw_uuid) = trimmed.strip_prefix("ce:") {
        let emoji_id = Uuid::parse_str(raw_uuid).map_err(|_| {
            AppError::BadRequest("Định dạng custom emoji không hợp lệ.".to_string())
        })?;
        return Ok((Some(format!("ce:{emoji_id}")), Some(emoji_id)));
    }
    Ok((Some(trimmed.to_string()), None))
}

pub(crate) fn validate_menu_items_input(
    items: &[RoleMenuItemInput],
) -> AppResult<(Vec<ValidatedRoleMenuItem>, Vec<Uuid>)> {
    if items.is_empty() || items.len() > MAX_ITEMS_PER_ROLE_MENU {
        return Err(AppError::BadRequest(format!(
            "Bảng vai trò tự chọn phải có từ 1 đến {MAX_ITEMS_PER_ROLE_MENU} mục."
        )));
    }

    let mut seen_roles = HashSet::with_capacity(items.len());
    let mut seen_custom_emojis = HashSet::new();
    let mut validated = Vec::with_capacity(items.len());
    let mut custom_emoji_ids = Vec::new();

    for (idx, item) in items.iter().enumerate() {
        if !seen_roles.insert(item.role_id) {
            return Err(AppError::BadRequest(
                "Danh sách mục vai trò chứa vai trò bị trùng lặp.".to_string(),
            ));
        }

        let label = validate_item_label(item.label.as_deref())?;
        let description = validate_item_description(item.description.as_deref())?;
        let (emoji, custom_emoji_id) = validate_item_emoji(item.emoji.as_deref())?;
        let position = validate_position(item.position, idx as i32)?;

        if let Some(eid) = custom_emoji_id {
            if seen_custom_emojis.insert(eid) {
                custom_emoji_ids.push(eid);
            }
        }

        validated.push(ValidatedRoleMenuItem {
            role_id: item.role_id,
            label,
            emoji,
            description,
            position,
        });
    }

    Ok((validated, custom_emoji_ids))
}

pub(crate) fn verify_resolved_roles_for_menu(
    is_owner: bool,
    actor_highest_position: i32,
    server_roles: &[Role],
    item_role_ids: &[Uuid],
) -> AppResult<()> {
    let role_map: HashMap<Uuid, &Role> = server_roles.iter().map(|r| (r.id, r)).collect();

    for role_id in item_role_ids {
        let role = role_map.get(role_id).copied().ok_or_else(|| {
            AppError::NotFound("Một hoặc nhiều vai trò không thuộc máy chủ này.".to_string())
        })?;

        if role.is_default {
            return Err(AppError::BadRequest(
                "Không thể đưa vai trò mặc định @everyone vào bảng vai trò tự chọn.".to_string(),
            ));
        }

        if (role.permissions & FORBIDDEN_SELF_ASSIGN_PERMS) != 0 {
            return Err(AppError::BadRequest(
                "Không thể đưa vai trò có quyền quản trị hoặc điều hành vào bảng vai trò tự chọn."
                    .to_string(),
            ));
        }

        if !is_owner && actor_highest_position <= role.position {
            return Err(AppError::Forbidden(
                "Bạn không thể đưa vai trò ngang hoặc cao hơn vai trò cao nhất của mình vào bảng tự chọn."
                    .to_string(),
            ));
        }
    }

    Ok(())
}

pub(crate) fn can_manage_role_menus(ctx: &MemberPermContext) -> bool {
    if ctx.is_owner() {
        return true;
    }
    if ctx.is_timed_out() {
        return false;
    }
    has_permission(ctx.base_permissions, perm::ADMINISTRATOR)
        || has_permission(ctx.base_permissions, perm::MANAGE_ROLES)
}

fn ensure_can_manage_role_menus(ctx: &MemberPermContext) -> AppResult<()> {
    if can_manage_role_menus(ctx) {
        return Ok(());
    }
    if !ctx.is_owner() {
        ctx.ensure_not_timed_out()?;
    }
    Err(AppError::Forbidden(
        "Bạn không có quyền quản lý bảng vai trò tự chọn của máy chủ này.".to_string(),
    ))
}

async fn ensure_server_member(pool: &PgPool, server_id: Uuid, user_id: Uuid) -> AppResult<()> {
    let is_member_opt = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT (sm.user_id IS NOT NULL) AS is_member
        FROM servers s
        LEFT JOIN server_members sm
            ON sm.server_id = s.id AND sm.user_id = $2
        WHERE s.id = $1
        "#,
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    let is_member = is_member_opt
        .ok_or_else(|| AppError::NotFound("Không tìm thấy dữ liệu yêu cầu.".to_string()))?;

    if !is_member {
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    }

    Ok(())
}

async fn hydrate_role_menus(
    pool: &PgPool,
    server_id: Uuid,
    viewer_user_id: Uuid,
    menus: Vec<RoleMenuRow>,
) -> AppResult<Vec<RoleMenuResponse>> {
    if menus.is_empty() {
        return Ok(Vec::new());
    }

    let menu_ids: Vec<Uuid> = menus.iter().map(|m| m.id).collect();
    let item_rows = sqlx::query_as::<_, RoleMenuItemJoinedRow>(
        r#"
        SELECT
            i.menu_id,
            i.role_id,
            r.name AS role_name,
            r.color AS role_color,
            r.position AS role_position,
            r.is_default AS role_is_default,
            r.permissions AS role_permissions,
            i.label,
            i.emoji,
            i.description,
            i.position,
            (mr.role_id IS NOT NULL) AS assigned
        FROM server_role_menu_items i
        INNER JOIN roles r
            ON r.id = i.role_id AND r.server_id = $2
        LEFT JOIN member_roles mr
            ON mr.server_id = $2
           AND mr.user_id = $3
           AND mr.role_id = i.role_id
        WHERE i.menu_id = ANY($1)
        ORDER BY i.position ASC, r.position DESC, r.created_at ASC
        "#,
    )
    .bind(&menu_ids)
    .bind(server_id)
    .bind(viewer_user_id)
    .fetch_all(pool)
    .await?;

    let mut items_by_menu: HashMap<Uuid, Vec<RoleMenuItemResponse>> =
        HashMap::with_capacity(menus.len());
    for row in item_rows {
        let is_assignable =
            is_role_self_assignable(row.role_is_default, row.role_permissions);
        items_by_menu
            .entry(row.menu_id)
            .or_default()
            .push(RoleMenuItemResponse {
                menu_id: row.menu_id,
                role_id: row.role_id,
                role_name: row.role_name,
                role_color: row.role_color,
                role_position: row.role_position,
                label: row.label,
                emoji: row.emoji,
                description: row.description,
                position: row.position,
                is_assignable,
                assigned: row.assigned,
            });
    }

    Ok(menus
        .into_iter()
        .map(|m| RoleMenuResponse {
            id: m.id,
            server_id: m.server_id,
            title: m.title,
            description: m.description,
            selection_mode: m.selection_mode,
            position: m.position,
            created_by: m.created_by,
            items: items_by_menu.remove(&m.id).unwrap_or_default(),
            created_at: m.created_at,
            updated_at: m.updated_at,
        })
        .collect())
}

async fn fetch_single_role_menu_response(
    pool: &PgPool,
    server_id: Uuid,
    menu_id: Uuid,
    viewer_user_id: Uuid,
) -> AppResult<RoleMenuResponse> {
    let menu_row = sqlx::query_as::<_, RoleMenuRow>(
        r#"
        SELECT
            id,
            server_id,
            title,
            description,
            selection_mode,
            position,
            created_by,
            created_at,
            updated_at
        FROM server_role_menus
        WHERE id = $1 AND server_id = $2
        "#,
    )
    .bind(menu_id)
    .bind(server_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bảng vai trò tự chọn.".to_string()))?;

    let mut hydrated =
        hydrate_role_menus(pool, server_id, viewer_user_id, vec![menu_row]).await?;
    hydrated
        .pop()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy bảng vai trò tự chọn.".to_string()))
}

async fn insert_menu_items_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    menu_id: Uuid,
    items: &[ValidatedRoleMenuItem],
) -> AppResult<()> {
    let mut role_ids = Vec::with_capacity(items.len());
    let mut labels = Vec::with_capacity(items.len());
    let mut emojis = Vec::with_capacity(items.len());
    let mut descriptions = Vec::with_capacity(items.len());
    let mut positions = Vec::with_capacity(items.len());

    for item in items {
        role_ids.push(item.role_id);
        labels.push(item.label.clone());
        emojis.push(item.emoji.clone());
        descriptions.push(item.description.clone());
        positions.push(item.position);
    }

    sqlx::query(
        r#"
        INSERT INTO server_role_menu_items (menu_id, role_id, label, emoji, description, position)
        SELECT
            $1,
            u.role_id,
            u.label,
            u.emoji,
            u.description,
            u.position
        FROM UNNEST(
            $2::uuid[],
            $3::text[],
            $4::text[],
            $5::text[],
            $6::int4[]
        ) AS u(role_id, label, emoji, description, position)
        "#,
    )
    .bind(menu_id)
    .bind(&role_ids)
    .bind(&labels)
    .bind(&emojis)
    .bind(&descriptions)
    .bind(&positions)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

async fn verify_items_against_db_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    server_id: Uuid,
    ctx: &MemberPermContext,
    items: &[ValidatedRoleMenuItem],
    custom_emoji_ids: &[Uuid],
) -> AppResult<()> {
    let item_role_ids: Vec<Uuid> = items.iter().map(|i| i.role_id).collect();
    let locked_roles = sqlx::query_as::<_, Role>(
        r#"
        SELECT id, server_id, name, color, permissions, position, is_default, hoist, created_at
        FROM roles
        WHERE server_id = $1 AND id = ANY($2)
        FOR SHARE
        "#,
    )
    .bind(server_id)
    .bind(&item_role_ids)
    .fetch_all(&mut **tx)
    .await?;

    verify_resolved_roles_for_menu(
        ctx.is_owner(),
        ctx.highest_position,
        &locked_roles,
        &item_role_ids,
    )?;

    if !custom_emoji_ids.is_empty() {
        let found_emojis = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COUNT(*)::BIGINT
            FROM server_emojis
            WHERE server_id = $1 AND id = ANY($2)
            "#,
        )
        .bind(server_id)
        .bind(custom_emoji_ids)
        .fetch_one(&mut **tx)
        .await?;

        if found_emojis != custom_emoji_ids.len() as i64 {
            return Err(AppError::BadRequest(
                "Biểu tượng cảm xúc tùy chỉnh không thuộc máy chủ này.".to_string(),
            ));
        }
    }

    Ok(())
}

pub async fn list_role_menus(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
) -> AppResult<Json<Vec<RoleMenuResponse>>> {
    ensure_server_member(&state.pool, server_id, auth_user.user_id).await?;

    let menu_rows = sqlx::query_as::<_, RoleMenuRow>(
        r#"
        SELECT
            id,
            server_id,
            title,
            description,
            selection_mode,
            position,
            created_by,
            created_at,
            updated_at
        FROM server_role_menus
        WHERE server_id = $1
        ORDER BY position ASC, created_at ASC
        "#,
    )
    .bind(server_id)
    .fetch_all(&state.pool)
    .await?;

    let menus =
        hydrate_role_menus(&state.pool, server_id, auth_user.user_id, menu_rows).await?;
    Ok(Json(menus))
}

pub async fn create_role_menu(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(server_id): Path<Uuid>,
    Json(payload): Json<CreateRoleMenuRequest>,
) -> AppResult<(StatusCode, Json<RoleMenuResponse>)> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_role_menus(&ctx)?;

    let title = validate_menu_title(&payload.title)?;
    let description = validate_menu_description(payload.description.as_deref())?;
    let selection_mode = validate_selection_mode(payload.selection_mode.as_deref())?;
    let position = validate_position(payload.position, 0)?;
    let (validated_items, custom_emoji_ids) = validate_menu_items_input(&payload.items)?;

    let item_role_ids: Vec<Uuid> = validated_items.iter().map(|i| i.role_id).collect();
    verify_resolved_roles_for_menu(
        ctx.is_owner(),
        ctx.highest_position,
        &ctx.server_roles,
        &item_role_ids,
    )?;

    state.check_ip_rate_limit(
        &format!("role_menu_manage:{}", auth_user.user_id),
        ROLE_MENU_MANAGE_RATE_MAX,
        ROLE_MENU_MANAGE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE")
        .bind(server_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy máy chủ.".to_string()))?;

    let menu_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*)::BIGINT FROM server_role_menus WHERE server_id = $1",
    )
    .bind(server_id)
    .fetch_one(&mut *tx)
    .await?;

    if menu_count >= MAX_ROLE_MENUS_PER_SERVER {
        return Err(AppError::BadRequest(format!(
            "Máy chủ đã đạt giới hạn tối đa {MAX_ROLE_MENUS_PER_SERVER} bảng vai trò tự chọn."
        )));
    }

    verify_items_against_db_in_tx(
        &mut tx,
        server_id,
        &ctx,
        &validated_items,
        &custom_emoji_ids,
    )
    .await?;

    let menu_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO server_role_menus (
            server_id,
            title,
            description,
            selection_mode,
            position,
            created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        "#,
    )
    .bind(server_id)
    .bind(&title)
    .bind(&description)
    .bind(&selection_mode)
    .bind(position)
    .bind(auth_user.user_id)
    .fetch_one(&mut *tx)
    .await?;

    insert_menu_items_in_tx(&mut tx, menu_id, &validated_items).await?;
    tx.commit().await?;

    let menu =
        fetch_single_role_menu_response(&state.pool, server_id, menu_id, auth_user.user_id).await?;

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "role_menu.create",
            target_type: "role_menu",
            target_id: Some(menu.id.to_string()),
            target_name: Some(menu.title.clone()),
            reason: None,
            metadata: serde_json::json!({
                "title": menu.title,
                "selection_mode": menu.selection_mode,
                "item_count": menu.items.len(),
            }),
        },
    )
    .await;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RoleMenuCreated {
            server_id,
            menu: menu.clone().into_broadcast_payload(),
        },
    );

    Ok((StatusCode::CREATED, Json(menu)))
}

pub async fn update_role_menu(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, menu_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateRoleMenuRequest>,
) -> AppResult<Json<RoleMenuResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_role_menus(&ctx)?;

    let validated_title = match payload.title {
        Some(ref raw) => Some(validate_menu_title(raw)?),
        None => None,
    };
    let validated_description = match payload.description {
        Some(ref opt) => Some(validate_menu_description(opt.as_deref())?),
        None => None,
    };
    let validated_mode = match payload.selection_mode {
        Some(ref raw) => Some(validate_selection_mode(Some(raw))?),
        None => None,
    };
    let validated_position = match payload.position {
        Some(pos) => Some(validate_position(Some(pos), 0)?),
        None => None,
    };
    let validated_items_opt = match payload.items {
        Some(ref raw_items) => {
            let (items, custom_emoji_ids) = validate_menu_items_input(raw_items)?;
            let item_role_ids: Vec<Uuid> = items.iter().map(|i| i.role_id).collect();
            verify_resolved_roles_for_menu(
                ctx.is_owner(),
                ctx.highest_position,
                &ctx.server_roles,
                &item_role_ids,
            )?;
            Some((items, custom_emoji_ids))
        }
        None => None,
    };

    state.check_ip_rate_limit(
        &format!("role_menu_manage:{}", auth_user.user_id),
        ROLE_MENU_MANAGE_RATE_MAX,
        ROLE_MENU_MANAGE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    let existing = sqlx::query_as::<_, ExistingRoleMenuRow>(
        r#"
        SELECT title, description, selection_mode, position
        FROM server_role_menus
        WHERE id = $1 AND server_id = $2
        FOR UPDATE
        "#,
    )
    .bind(menu_id)
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bảng vai trò tự chọn.".to_string()))?;

    let next_title = validated_title.unwrap_or_else(|| existing.title.clone());
    let next_description = validated_description.unwrap_or_else(|| existing.description.clone());
    let next_mode = validated_mode.unwrap_or_else(|| existing.selection_mode.clone());
    let next_position = validated_position.unwrap_or(existing.position);

    let items_replaced = if let Some((ref items, ref custom_emoji_ids)) = validated_items_opt {
        verify_items_against_db_in_tx(&mut tx, server_id, &ctx, items, custom_emoji_ids).await?;
        sqlx::query("DELETE FROM server_role_menu_items WHERE menu_id = $1")
            .bind(menu_id)
            .execute(&mut *tx)
            .await?;
        insert_menu_items_in_tx(&mut tx, menu_id, items).await?;
        Some(items.len())
    } else {
        None
    };

    let header_changed = next_title != existing.title
        || next_description != existing.description
        || next_mode != existing.selection_mode
        || next_position != existing.position;

    if header_changed || items_replaced.is_some() {
        sqlx::query(
            r#"
            UPDATE server_role_menus
            SET
                title = $3,
                description = $4,
                selection_mode = $5,
                position = $6,
                updated_at = NOW()
            WHERE id = $1 AND server_id = $2
            "#,
        )
        .bind(menu_id)
        .bind(server_id)
        .bind(&next_title)
        .bind(&next_description)
        .bind(&next_mode)
        .bind(next_position)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    let menu =
        fetch_single_role_menu_response(&state.pool, server_id, menu_id, auth_user.user_id).await?;

    if header_changed || items_replaced.is_some() {
        let mut audit_meta = serde_json::Map::new();
        if next_title != existing.title {
            audit_meta.insert(
                "old_title".to_string(),
                serde_json::Value::String(existing.title),
            );
            audit_meta.insert(
                "title".to_string(),
                serde_json::Value::String(menu.title.clone()),
            );
        }
        if next_mode != existing.selection_mode {
            audit_meta.insert(
                "selection_mode".to_string(),
                serde_json::Value::String(menu.selection_mode.clone()),
            );
        }
        if let Some(item_count) = items_replaced {
            audit_meta.insert("item_count".to_string(), serde_json::json!(item_count));
        }

        record_audit_log(
            &state.pool,
            AuditLogEntry {
                server_id,
                actor_id: Some(auth_user.user_id),
                action_type: "role_menu.update",
                target_type: "role_menu",
                target_id: Some(menu.id.to_string()),
                target_name: Some(menu.title.clone()),
                reason: None,
                metadata: serde_json::Value::Object(audit_meta),
            },
        )
        .await;

        spawn_server_broadcast(
            state.pool.clone(),
            state.ws_hub.clone(),
            server_id,
            ServerWsEvent::RoleMenuUpdated {
                server_id,
                menu: menu.clone().into_broadcast_payload(),
            },
        );
    }

    Ok(Json(menu))
}

pub async fn delete_role_menu(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, menu_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<DeleteRoleMenuResponse>> {
    let ctx = load_member_perm_context(&state.pool, server_id, auth_user.user_id).await?;
    ensure_can_manage_role_menus(&ctx)?;

    state.check_ip_rate_limit(
        &format!("role_menu_manage:{}", auth_user.user_id),
        ROLE_MENU_MANAGE_RATE_MAX,
        ROLE_MENU_MANAGE_RATE_WINDOW,
    )?;

    let deleted_title = sqlx::query_scalar::<_, String>(
        r#"
        DELETE FROM server_role_menus
        WHERE id = $1 AND server_id = $2
        RETURNING title
        "#,
    )
    .bind(menu_id)
    .bind(server_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy bảng vai trò tự chọn.".to_string()))?;

    record_audit_log(
        &state.pool,
        AuditLogEntry {
            server_id,
            actor_id: Some(auth_user.user_id),
            action_type: "role_menu.delete",
            target_type: "role_menu",
            target_id: Some(menu_id.to_string()),
            target_name: Some(deleted_title.clone()),
            reason: None,
            metadata: serde_json::json!({
                "title": deleted_title,
            }),
        },
    )
    .await;

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::RoleMenuDeleted { server_id, menu_id },
    );

    Ok(Json(DeleteRoleMenuResponse {
        deleted: true,
        id: menu_id,
    }))
}

pub async fn toggle_self_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((server_id, menu_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<ToggleSelfRoleRequest>,
) -> AppResult<Json<ToggleSelfRoleResponse>> {
    state.check_ip_rate_limit(
        &format!("role_menu_toggle:{}", auth_user.user_id),
        ROLE_MENU_TOGGLE_RATE_MAX,
        ROLE_MENU_TOGGLE_RATE_WINDOW,
    )?;

    let mut tx = state.pool.begin().await?;

    let member_opt = sqlx::query_as::<_, LockedMemberRow>(
        r#"
        SELECT s.owner_id, sm.timeout_until
        FROM server_members sm
        INNER JOIN servers s ON s.id = sm.server_id
        WHERE sm.server_id = $1 AND sm.user_id = $2
        FOR UPDATE OF sm
        "#,
    )
    .bind(server_id)
    .bind(auth_user.user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(member_row) = member_opt else {
        let server_exists =
            sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM servers WHERE id = $1)")
                .bind(server_id)
                .fetch_one(&mut *tx)
                .await?;
        if !server_exists {
            return Err(AppError::NotFound(
                "Không tìm thấy dữ liệu yêu cầu.".to_string(),
            ));
        }
        return Err(AppError::Forbidden(
            "Bạn không phải là thành viên của server này.".to_string(),
        ));
    };

    if auth_user.user_id != member_row.owner_id
        && member_row
            .timeout_until
            .is_some_and(|until| until > Utc::now())
    {
        return Err(AppError::Forbidden(
            "Bạn đang bị tạm khóa (Timeout) trong server này.".to_string(),
        ));
    }

    let target = sqlx::query_as::<_, ToggleTargetRow>(
        r#"
        SELECT
            m.selection_mode,
            r.is_default,
            r.permissions
        FROM server_role_menus m
        INNER JOIN server_role_menu_items i
            ON i.menu_id = m.id
        INNER JOIN roles r
            ON r.id = i.role_id AND r.server_id = m.server_id
        WHERE m.id = $1
          AND m.server_id = $2
          AND i.role_id = $3
        FOR SHARE OF m, r
        "#,
    )
    .bind(menu_id)
    .bind(server_id)
    .bind(payload.role_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::NotFound("Không tìm thấy vai trò trong bảng vai trò tự chọn này.".to_string())
    })?;

    if !is_role_self_assignable(target.is_default, target.permissions) {
        return Err(AppError::Forbidden(
            "Vai trò này có quyền quản trị nên không thể tự nhận.".to_string(),
        ));
    }

    let delete_existing = sqlx::query(
        r#"
        DELETE FROM member_roles
        WHERE server_id = $1
          AND user_id = $2
          AND role_id = $3
        "#,
    )
    .bind(server_id)
    .bind(auth_user.user_id)
    .bind(payload.role_id)
    .execute(&mut *tx)
    .await?;

    let (assigned, removed_role_ids) = if delete_existing.rows_affected() > 0 {
        (false, vec![payload.role_id])
    } else {
        let removed = if target.selection_mode == "single" {
            sqlx::query_scalar::<_, Uuid>(
                r#"
                DELETE FROM member_roles mr
                USING server_role_menu_items srmi
                WHERE mr.server_id = $1
                  AND mr.user_id = $2
                  AND mr.role_id = srmi.role_id
                  AND srmi.menu_id = $3
                  AND mr.role_id <> $4
                RETURNING mr.role_id
                "#,
            )
            .bind(server_id)
            .bind(auth_user.user_id)
            .bind(menu_id)
            .bind(payload.role_id)
            .fetch_all(&mut *tx)
            .await?
        } else {
            Vec::new()
        };

        sqlx::query(
            r#"
            INSERT INTO member_roles (server_id, user_id, role_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (server_id, user_id, role_id) DO NOTHING
            "#,
        )
        .bind(server_id)
        .bind(auth_user.user_id)
        .bind(payload.role_id)
        .execute(&mut *tx)
        .await?;

        (true, removed)
    };

    let held_roles = sqlx::query_as::<_, HeldRoleRow>(
        r#"
        SELECT r.id, r.position, r.color
        FROM member_roles mr
        INNER JOIN roles r ON r.id = mr.role_id AND r.server_id = mr.server_id
        WHERE mr.server_id = $1 AND mr.user_id = $2
        ORDER BY r.position ASC, r.created_at ASC
        "#,
    )
    .bind(server_id)
    .bind(auth_user.user_id)
    .fetch_all(&mut *tx)
    .await?;

    tx.commit().await?;

    let member_role_ids: Vec<Uuid> = held_roles.iter().map(|r| r.id).collect();
    let role_color = held_roles
        .iter()
        .filter_map(|r| {
            let trimmed = r.color.as_deref()?.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some((r.position, trimmed.to_string()))
            }
        })
        .max_by_key(|(pos, _)| *pos)
        .map(|(_, color)| color);

    spawn_server_broadcast(
        state.pool.clone(),
        state.ws_hub.clone(),
        server_id,
        ServerWsEvent::MemberRolesUpdated {
            server_id,
            user_id: auth_user.user_id,
            role_ids: member_role_ids.clone(),
            role_color,
        },
    );

    Ok(Json(ToggleSelfRoleResponse {
        menu_id,
        role_id: payload.role_id,
        assigned,
        removed_role_ids,
        member_role_ids,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_role(server_id: Uuid, position: i32, permissions: i64, is_default: bool) -> Role {
        Role {
            id: Uuid::new_v4(),
            server_id,
            name: format!("Role-{position}"),
            color: Some("#8B5CF6".to_string()),
            permissions,
            position,
            is_default,
            hoist: false,
            created_at: Utc::now(),
        }
    }

    fn make_item(role_id: Uuid) -> RoleMenuItemInput {
        RoleMenuItemInput {
            role_id,
            label: None,
            emoji: None,
            description: None,
            position: None,
        }
    }

    #[test]
    fn forbidden_self_assign_perms_blocks_every_admin_and_moderation_bit() {
        let dangerous_bits = [
            perm::ADMINISTRATOR,
            perm::MANAGE_SERVER,
            perm::MANAGE_ROLES,
            perm::MANAGE_CHANNELS,
            perm::KICK_MEMBERS,
            perm::BAN_MEMBERS,
            perm::TIMEOUT_MEMBERS,
            perm::MANAGE_MESSAGES,
            perm::MUTE_MEMBERS,
            perm::MOVE_MEMBERS,
            perm::MANAGE_SOUNDBOARD,
            perm::DEAFEN_MEMBERS,
        ];

        for bit in dangerous_bits {
            assert_ne!(
                FORBIDDEN_SELF_ASSIGN_PERMS & bit,
                0,
                "permission bit {bit:#x} must be included in FORBIDDEN_SELF_ASSIGN_PERMS"
            );
            assert!(
                !is_role_self_assignable(false, bit),
                "role with permission bit {bit:#x} must not be self-assignable"
            );
        }

        // Default @everyone role is never self-assignable even with 0 permissions
        assert!(!is_role_self_assignable(true, 0));

        // Cosmetic roles (0 perms) and safe member/channel roles (DEFAULT_EVERYONE) are assignable
        assert!(is_role_self_assignable(false, 0));
        assert!(is_role_self_assignable(false, perm::DEFAULT_EVERYONE));
    }

    #[test]
    fn validate_title_description_and_item_fields_utf8() {
        assert_eq!(
            validate_menu_title("  Chọn màu tên Tiếng Việt 🎨  ").unwrap(),
            "Chọn màu tên Tiếng Việt 🎨"
        );
        assert!(validate_menu_title("   ").is_err());
        assert!(validate_menu_title(&"Đ".repeat(80)).is_ok());
        assert!(validate_menu_title(&"Đ".repeat(81)).is_err());
        assert!(validate_menu_title("Bảng\nxuống dòng").is_err());

        assert_eq!(validate_menu_description(Some("   ")).unwrap(), None);
        assert!(validate_menu_description(Some(&"Ấ".repeat(300))).is_ok());
        assert!(validate_menu_description(Some(&"Ấ".repeat(301))).is_err());
        assert!(validate_menu_description(Some("Dòng 1\nDòng 2")).is_ok());
        assert!(validate_menu_description(Some("Ký tự\0null")).is_err());

        assert_eq!(validate_item_label(Some("  ")).unwrap(), None);
        assert!(validate_item_label(Some(&"Ờ".repeat(60))).is_ok());
        assert!(validate_item_label(Some(&"Ờ".repeat(61))).is_err());
        assert!(validate_item_label(Some("Nhãn\ncó newline")).is_err());

        assert!(validate_item_description(Some(&"Ụ".repeat(120))).is_ok());
        assert!(validate_item_description(Some(&"Ụ".repeat(121))).is_err());
        assert!(validate_item_description(Some("Mô tả\tmục")).is_err());

        let emoji_id = Uuid::new_v4();
        let (token, parsed_id) =
            validate_item_emoji(Some(&format!("  ce:{emoji_id}  "))).unwrap();
        assert_eq!(token.as_deref(), Some(format!("ce:{emoji_id}").as_str()));
        assert_eq!(parsed_id, Some(emoji_id));
        assert!(validate_item_emoji(Some("ce:not-a-uuid")).is_err());
        assert_eq!(
            validate_item_emoji(Some(" 🎮 ")).unwrap(),
            (Some("🎮".to_string()), None)
        );
    }

    #[test]
    fn validate_selection_mode_accepts_only_single_or_multiple() {
        assert_eq!(validate_selection_mode(None).unwrap(), "multiple");
        assert_eq!(validate_selection_mode(Some(" SINGLE ")).unwrap(), "single");
        assert_eq!(
            validate_selection_mode(Some("Multiple")).unwrap(),
            "multiple"
        );
        assert!(validate_selection_mode(Some("radio")).is_err());
        assert!(validate_selection_mode(Some("")).is_err());
    }

    #[test]
    fn validate_menu_items_enforces_bounds_and_rejects_duplicate_roles() {
        assert!(validate_menu_items_input(&[]).is_err());

        let dup_id = Uuid::new_v4();
        assert!(
            validate_menu_items_input(&[make_item(dup_id), make_item(dup_id)]).is_err(),
            "duplicate role_id must be rejected"
        );

        let max_valid: Vec<RoleMenuItemInput> = (0..MAX_ITEMS_PER_ROLE_MENU)
            .map(|_| make_item(Uuid::new_v4()))
            .collect();
        let (validated, _) = validate_menu_items_input(&max_valid).unwrap();
        assert_eq!(validated.len(), MAX_ITEMS_PER_ROLE_MENU);
        assert_eq!(validated[0].position, 0);
        assert_eq!(validated[24].position, 24);

        let too_many: Vec<RoleMenuItemInput> = (0..=MAX_ITEMS_PER_ROLE_MENU)
            .map(|_| make_item(Uuid::new_v4()))
            .collect();
        assert!(validate_menu_items_input(&too_many).is_err());
    }

    #[test]
    fn verify_resolved_roles_enforces_server_membership_hierarchy_and_safe_perms() {
        let server_id = Uuid::new_v4();
        let everyone = make_role(server_id, 0, perm::DEFAULT_EVERYONE, true);
        let safe_low = make_role(server_id, 1, 0, false);
        let safe_equal = make_role(server_id, 3, 0, false);
        let mod_low = make_role(server_id, 1, perm::MANAGE_MESSAGES, false);
        let roles = vec![
            everyone.clone(),
            safe_low.clone(),
            safe_equal.clone(),
            mod_low.clone(),
        ];

        // Non-owner with highest_position = 3 can add safe_low (pos 1)
        assert!(verify_resolved_roles_for_menu(false, 3, &roles, &[safe_low.id]).is_ok());

        // Non-owner cannot add equal/higher position role (pos 3 >= 3) -> 403 Forbidden
        assert!(matches!(
            verify_resolved_roles_for_menu(false, 3, &roles, &[safe_equal.id]),
            Err(AppError::Forbidden(_))
        ));

        // Owner CAN add safe_equal regardless of position
        assert!(verify_resolved_roles_for_menu(true, 0, &roles, &[safe_equal.id]).is_ok());

        // Neither owner nor mod can add @everyone or mod_low -> 400 BadRequest
        assert!(matches!(
            verify_resolved_roles_for_menu(true, 99, &roles, &[everyone.id]),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            verify_resolved_roles_for_menu(true, 99, &roles, &[mod_low.id]),
            Err(AppError::BadRequest(_))
        ));

        // Foreign role_id -> 404 NotFound
        assert!(matches!(
            verify_resolved_roles_for_menu(true, 99, &roles, &[Uuid::new_v4()]),
            Err(AppError::NotFound(_))
        ));
    }
}
