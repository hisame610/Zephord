use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
pub struct RoleMenuItemResponse {
    pub menu_id: Uuid,
    pub role_id: Uuid,
    pub role_name: String,
    pub role_color: Option<String>,
    pub role_position: i32,
    pub label: Option<String>,
    pub emoji: Option<String>,
    pub description: Option<String>,
    pub position: i32,
    pub is_assignable: bool,
    pub assigned: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleMenuResponse {
    pub id: Uuid,
    pub server_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub selection_mode: String,
    pub position: i32,
    pub created_by: Option<Uuid>,
    pub items: Vec<RoleMenuItemResponse>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl RoleMenuResponse {
    pub fn into_broadcast_payload(mut self) -> Self {
        for item in &mut self.items {
            item.assigned = false;
        }
        self
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteRoleMenuResponse {
    pub deleted: bool,
    pub id: Uuid,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToggleSelfRoleResponse {
    pub menu_id: Uuid,
    pub role_id: Uuid,
    pub assigned: bool,
    pub removed_role_ids: Vec<Uuid>,
    pub member_role_ids: Vec<Uuid>,
}
