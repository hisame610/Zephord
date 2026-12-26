use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    models::{
        dm::{BlockedUserResponse, FriendsOverviewResponse, FriendshipItemResponse},
        user::{PublicUserProfile, User},
    },
    routes::dms::end_dm_call_between_users,
    state::AppState,
    ws::{hub::WsHub, protocol::ServerWsEvent},
};

const USER_JOIN_COLUMNS: &str = "u.id, u.username, u.email, u.password_hash, u.display_name, u.avatar_url, \
    u.banner_url, u.banner_color, u.bio, u.pronouns, u.status, u.custom_status_text, u.custom_status_emoji, \
    u.custom_status_expires_at, u.profile_accent_color, u.created_at, u.updated_at";

#[derive(Debug, Deserialize)]
pub struct FriendRequestPayload {
    pub username: Option<String>,
    pub target_user_id: Option<Uuid>,
}

#[derive(Debug, sqlx::FromRow)]
struct FriendshipRow {
    friendship_id: Uuid,
    requester_id: Uuid,
    friendship_status: String,
    friendship_created_at: DateTime<Utc>,
    friendship_updated_at: DateTime<Utc>,
    // Peer columns mapped from users
    id: Uuid,
    username: String,
    email: String,
    password_hash: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    banner_color: String,
    bio: String,
    pronouns: String,
    status: String,
    custom_status_text: String,
    custom_status_emoji: String,
    custom_status_expires_at: Option<DateTime<Utc>>,
    profile_accent_color: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct BlockedUserRow {
    block_created_at: DateTime<Utc>,
    id: Uuid,
    username: String,
    email: String,
    password_hash: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    banner_color: String,
    bio: String,
    pronouns: String,
    status: String,
    custom_status_text: String,
    custom_status_emoji: String,
    custom_status_expires_at: Option<DateTime<Utc>>,
    profile_accent_color: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct BlockRelationshipRow {
    blocked_by_me: bool,
    blocked_by_peer: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct FriendshipRecordRow {
    id: Uuid,
    user_low_id: Uuid,
    user_high_id: Uuid,
    requester_id: Uuid,
    status: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

pub fn ordered_pair(a: Uuid, b: Uuid) -> (Uuid, Uuid) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

pub fn to_public_profile(ws_hub: &WsHub, user: User) -> PublicUserProfile {
    let effective_status = if ws_hub.is_user_online(user.id) && user.status != "offline" {
        user.status.clone()
    } else {
        "offline".to_string()
    };
    let activity = ws_hub.get_visible_activity(user.id, &effective_status);
    PublicUserProfile::from_user(user, effective_status, activity)
}

pub async fn check_block_relationship(
    pool: &PgPool,
    me: Uuid,
    peer: Uuid,
) -> AppResult<(bool, bool)> {
    let row = sqlx::query_as::<_, BlockRelationshipRow>(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2) AS blocked_by_me,
            EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id = $2 AND blocked_id = $1) AS blocked_by_peer
        "#,
    )
    .bind(me)
    .bind(peer)
    .fetch_one(pool)
    .await?;

    Ok((row.blocked_by_me, row.blocked_by_peer))
}

async fn load_two_users(pool: &PgPool, a: Uuid, b: Uuid) -> AppResult<(User, User)> {
    let users = sqlx::query_as::<_, User>(&format!(
        "SELECT {USER_JOIN_COLUMNS} FROM users u WHERE u.id IN ($1, $2)"
    ))
    .bind(a)
    .bind(b)
    .fetch_all(pool)
    .await?;

    let user_a = users
        .iter()
        .find(|u| u.id == a)
        .cloned()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy người dùng.".to_string()))?;
    let user_b = users
        .iter()
        .find(|u| u.id == b)
        .cloned()
        .ok_or_else(|| AppError::NotFound("Không tìm thấy người dùng.".to_string()))?;

    Ok((user_a, user_b))
}

pub async fn list_friends(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<FriendsOverviewResponse>> {
    let me = auth_user.user_id;

    let friendship_sql = format!(
        r#"
        SELECT
            f.id AS friendship_id,
            f.requester_id,
            f.status AS friendship_status,
            f.created_at AS friendship_created_at,
            f.updated_at AS friendship_updated_at,
            {USER_JOIN_COLUMNS}
        FROM friendships f
        INNER JOIN users u ON u.id = CASE
            WHEN f.user_low_id = $1 THEN f.user_high_id
            ELSE f.user_low_id
        END
        WHERE f.user_low_id = $1 OR f.user_high_id = $1
        ORDER BY f.updated_at DESC
        LIMIT 500
        "#
    );

    let blocked_sql = format!(
        r#"
        SELECT
            ub.created_at AS block_created_at,
            {USER_JOIN_COLUMNS}
        FROM user_blocks ub
        INNER JOIN users u ON u.id = ub.blocked_id
        WHERE ub.blocker_id = $1
        ORDER BY ub.created_at DESC
        LIMIT 500
        "#
    );

    let (friendship_rows, blocked_rows) = tokio::try_join!(
        sqlx::query_as::<_, FriendshipRow>(&friendship_sql)
            .bind(me)
            .fetch_all(&state.pool),
        sqlx::query_as::<_, BlockedUserRow>(&blocked_sql)
            .bind(me)
            .fetch_all(&state.pool),
    )?;

    let mut friends = Vec::new();
    let mut incoming_requests = Vec::new();
    let mut outgoing_requests = Vec::new();

    for row in friendship_rows {
        let user = User {
            id: row.id,
            username: row.username,
            email: row.email,
            password_hash: row.password_hash,
            display_name: row.display_name,
            avatar_url: row.avatar_url,
            banner_url: row.banner_url,
            banner_color: row.banner_color,
            bio: row.bio,
            pronouns: row.pronouns,
            status: row.status,
            custom_status_text: row.custom_status_text,
            custom_status_emoji: row.custom_status_emoji,
            custom_status_expires_at: row.custom_status_expires_at,
            profile_accent_color: row.profile_accent_color,
            created_at: row.created_at,
            updated_at: row.updated_at,
        };
        let item = FriendshipItemResponse {
            id: row.friendship_id,
            peer: to_public_profile(&state.ws_hub, user),
            requester_id: row.requester_id,
            status: row.friendship_status.clone(),
            created_at: row.friendship_created_at,
            updated_at: row.friendship_updated_at,
        };

        if row.friendship_status == "accepted" {
            friends.push(item);
        } else if row.requester_id == me {
            outgoing_requests.push(item);
        } else {
            incoming_requests.push(item);
        }
    }

    let blocked_users = blocked_rows
        .into_iter()
        .map(|row| {
            let user = User {
                id: row.id,
                username: row.username,
                email: row.email,
                password_hash: row.password_hash,
                display_name: row.display_name,
                avatar_url: row.avatar_url,
                banner_url: row.banner_url,
                banner_color: row.banner_color,
                bio: row.bio,
                pronouns: row.pronouns,
                status: row.status,
                custom_status_text: row.custom_status_text,
                custom_status_emoji: row.custom_status_emoji,
                custom_status_expires_at: row.custom_status_expires_at,
                profile_accent_color: row.profile_accent_color,
                created_at: row.created_at,
                updated_at: row.updated_at,
            };
            BlockedUserResponse {
                user: PublicUserProfile::from_user(user, "offline".to_string(), None),
                created_at: row.block_created_at,
            }
        })
        .collect();

    Ok(Json(FriendsOverviewResponse {
        friends,
        incoming_requests,
        outgoing_requests,
        blocked_users,
    }))
}

pub async fn send_friend_request(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<FriendRequestPayload>,
) -> AppResult<(StatusCode, Json<FriendshipItemResponse>)> {
    let me = auth_user.user_id;

    let target_user = if let Some(target_id) = payload.target_user_id {
        sqlx::query_as::<_, User>(&format!(
            "SELECT {USER_JOIN_COLUMNS} FROM users u WHERE u.id = $1"
        ))
        .bind(target_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Không tìm thấy người dùng này.".to_string()))?
    } else {
        let raw_username = payload.username.as_deref().unwrap_or("").trim();
        let normalized = raw_username.trim_start_matches('@').trim().to_lowercase();
        if normalized.is_empty() {
            return Err(AppError::BadRequest(
                "Vui lòng nhập tên đăng nhập của người bạn muốn kết bạn.".to_string(),
            ));
        }

        sqlx::query_as::<_, User>(&format!(
            "SELECT {USER_JOIN_COLUMNS} FROM users u WHERE LOWER(u.username) = LOWER($1)"
        ))
        .bind(&normalized)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "Không tìm thấy người dùng nào có tên đăng nhập \"{normalized}\"."
            ))
        })?
    };

    if target_user.id == me {
        return Err(AppError::BadRequest(
            "Bạn không thể gửi lời mời kết bạn cho chính mình.".to_string(),
        ));
    }

    let (blocked_by_me, blocked_by_peer) =
        check_block_relationship(&state.pool, me, target_user.id).await?;
    if blocked_by_me {
        return Err(AppError::Forbidden(
            "Bạn đang chặn người dùng này. Hãy gỡ chặn trước khi gửi lời mời kết bạn."
                .to_string(),
        ));
    }
    if blocked_by_peer {
        return Err(AppError::Forbidden(
            "Không thể gửi lời mời kết bạn cho người dùng này.".to_string(),
        ));
    }

    let (low_id, high_id) = ordered_pair(me, target_user.id);

    let existing = sqlx::query_as::<_, FriendshipRecordRow>(
        r#"
        SELECT id, user_low_id, user_high_id, requester_id, status, created_at, updated_at
        FROM friendships
        WHERE user_low_id = $1 AND user_high_id = $2
        "#,
    )
    .bind(low_id)
    .bind(high_id)
    .fetch_optional(&state.pool)
    .await?;

    if let Some(record) = existing {
        if record.status == "accepted" {
            return Err(AppError::Conflict("Hai bạn đã là bạn bè rồi.".to_string()));
        }
        if record.requester_id == me {
            return Err(AppError::Conflict(
                "Bạn đã gửi lời mời kết bạn cho người này trước đó.".to_string(),
            ));
        }

        // Peer already sent us a pending request -> auto-accept immediately
        let updated = sqlx::query_as::<_, FriendshipRecordRow>(
            r#"
            UPDATE friendships
            SET status = 'accepted', updated_at = NOW()
            WHERE id = $1
            RETURNING id, user_low_id, user_high_id, requester_id, status, created_at, updated_at
            "#,
        )
        .bind(record.id)
        .fetch_one(&state.pool)
        .await?;

        let (my_user, peer_user) = load_two_users(&state.pool, me, target_user.id).await?;
        let my_item = FriendshipItemResponse {
            id: updated.id,
            peer: to_public_profile(&state.ws_hub, peer_user),
            requester_id: updated.requester_id,
            status: updated.status.clone(),
            created_at: updated.created_at,
            updated_at: updated.updated_at,
        };
        let peer_item = FriendshipItemResponse {
            id: updated.id,
            peer: to_public_profile(&state.ws_hub, my_user),
            requester_id: updated.requester_id,
            status: updated.status,
            created_at: updated.created_at,
            updated_at: updated.updated_at,
        };

        state.ws_hub.send_to_user(
            me,
            &ServerWsEvent::FriendRequestAccepted {
                friendship: my_item.clone(),
            },
        );
        state.ws_hub.send_to_user(
            target_user.id,
            &ServerWsEvent::FriendRequestAccepted {
                friendship: peer_item,
            },
        );

        return Ok((StatusCode::OK, Json(my_item)));
    }

    let inserted = sqlx::query_as::<_, FriendshipRecordRow>(
        r#"
        INSERT INTO friendships (user_low_id, user_high_id, requester_id, status)
        VALUES ($1, $2, $3, 'pending')
        RETURNING id, user_low_id, user_high_id, requester_id, status, created_at, updated_at
        "#,
    )
    .bind(low_id)
    .bind(high_id)
    .bind(me)
    .fetch_one(&state.pool)
    .await?;

    let my_user = sqlx::query_as::<_, User>(&format!(
        "SELECT {USER_JOIN_COLUMNS} FROM users u WHERE u.id = $1"
    ))
    .bind(me)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy tài khoản của bạn.".to_string()))?;

    let my_item = FriendshipItemResponse {
        id: inserted.id,
        peer: to_public_profile(&state.ws_hub, target_user.clone()),
        requester_id: inserted.requester_id,
        status: inserted.status.clone(),
        created_at: inserted.created_at,
        updated_at: inserted.updated_at,
    };

    let peer_item = FriendshipItemResponse {
        id: inserted.id,
        peer: to_public_profile(&state.ws_hub, my_user),
        requester_id: inserted.requester_id,
        status: inserted.status,
        created_at: inserted.created_at,
        updated_at: inserted.updated_at,
    };

    state.ws_hub.send_to_user(
        target_user.id,
        &ServerWsEvent::FriendRequestReceived {
            friendship: peer_item,
        },
    );

    Ok((StatusCode::CREATED, Json(my_item)))
}

pub async fn accept_friend_request(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(friendship_id): Path<Uuid>,
) -> AppResult<Json<FriendshipItemResponse>> {
    let me = auth_user.user_id;

    let record = sqlx::query_as::<_, FriendshipRecordRow>(
        r#"
        SELECT id, user_low_id, user_high_id, requester_id, status, created_at, updated_at
        FROM friendships
        WHERE id = $1
        "#,
    )
    .bind(friendship_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Không tìm thấy lời mời kết bạn.".to_string()))?;

    if record.user_low_id != me && record.user_high_id != me {
        return Err(AppError::Forbidden(
            "Bạn không có quyền xử lý lời mời kết bạn này.".to_string(),
        ));
    }

    if record.status == "accepted" {
        return Err(AppError::Conflict("Hai bạn đã là bạn bè rồi.".to_string()));
    }

    if record.requester_id == me {
        return Err(AppError::BadRequest(
            "Bạn không thể tự chấp nhận lời mời do chính mình gửi.".to_string(),
        ));
    }

    let peer_id = if record.user_low_id == me {
        record.user_high_id
    } else {
        record.user_low_id
    };

    let (blocked_by_me, blocked_by_peer) =
        check_block_relationship(&state.pool, me, peer_id).await?;
    if blocked_by_me || blocked_by_peer {
        return Err(AppError::Forbidden(
            "Không thể chấp nhận kết bạn do đang có trạng thái chặn giữa hai người.".to_string(),
        ));
    }

    let updated = sqlx::query_as::<_, FriendshipRecordRow>(
        r#"
        UPDATE friendships
        SET status = 'accepted', updated_at = NOW()
        WHERE id = $1
        RETURNING id, user_low_id, user_high_id, requester_id, status, created_at, updated_at
        "#,
    )
    .bind(record.id)
    .fetch_one(&state.pool)
    .await?;

    let (my_user, peer_user) = load_two_users(&state.pool, me, peer_id).await?;

    let my_item = FriendshipItemResponse {
        id: updated.id,
        peer: to_public_profile(&state.ws_hub, peer_user),
        requester_id: updated.requester_id,
        status: updated.status.clone(),
        created_at: updated.created_at,
        updated_at: updated.updated_at,
    };

    let peer_item = FriendshipItemResponse {
        id: updated.id,
        peer: to_public_profile(&state.ws_hub, my_user),
        requester_id: updated.requester_id,
        status: updated.status,
        created_at: updated.created_at,
        updated_at: updated.updated_at,
    };

    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::FriendRequestAccepted {
            friendship: my_item.clone(),
        },
    );
    state.ws_hub.send_to_user(
        peer_id,
        &ServerWsEvent::FriendRequestAccepted {
            friendship: peer_item,
        },
    );

    Ok(Json(my_item))
}

pub async fn remove_friend_or_request(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(target_user_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;
    if target_user_id == me {
        return Err(AppError::BadRequest(
            "Thao tác không hợp lệ với chính mình.".to_string(),
        ));
    }

    let (low_id, high_id) = ordered_pair(me, target_user_id);

    let deleted = sqlx::query_scalar::<_, Uuid>(
        "DELETE FROM friendships WHERE user_low_id = $1 AND user_high_id = $2 RETURNING id",
    )
    .bind(low_id)
    .bind(high_id)
    .fetch_optional(&state.pool)
    .await?;

    if deleted.is_none() {
        return Err(AppError::NotFound(
            "Không tìm thấy mối quan hệ bạn bè hoặc lời mời kết bạn.".to_string(),
        ));
    }

    let event = ServerWsEvent::FriendRemoved {
        user_id: me,
        peer_id: target_user_id,
    };
    state.ws_hub.send_to_user(me, &event);
    state.ws_hub.send_to_user(target_user_id, &event);

    Ok(StatusCode::NO_CONTENT)
}

pub async fn block_user(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(target_user_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let me = auth_user.user_id;
    if target_user_id == me {
        return Err(AppError::BadRequest(
            "Bạn không thể tự chặn chính mình.".to_string(),
        ));
    }

    let exists = sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)")
        .bind(target_user_id)
        .fetch_one(&state.pool)
        .await?;
    if !exists {
        return Err(AppError::NotFound("Không tìm thấy người dùng này.".to_string()));
    }

    let (low_id, high_id) = ordered_pair(me, target_user_id);

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO user_blocks (blocker_id, blocked_id)
        VALUES ($1, $2)
        ON CONFLICT (blocker_id, blocked_id) DO NOTHING
        "#,
    )
    .bind(me)
    .bind(target_user_id)
    .execute(&mut *tx)
    .await?;

    let removed_friendship = sqlx::query_scalar::<_, Uuid>(
        "DELETE FROM friendships WHERE user_low_id = $1 AND user_high_id = $2 RETURNING id",
    )
    .bind(low_id)
    .bind(high_id)
    .fetch_optional(&mut *tx)
    .await?;

    tx.commit().await?;

    end_dm_call_between_users(&state, me, target_user_id, me).await;

    let block_event = ServerWsEvent::UserBlockUpdated {
        blocker_id: me,
        blocked_id: target_user_id,
        blocked: true,
    };
    state.ws_hub.send_to_user(me, &block_event);
    state.ws_hub.send_to_user(target_user_id, &block_event);

    state.ws_hub.send_to_user(
        target_user_id,
        &ServerWsEvent::UserActivityUpdated {
            user_id: me,
            activity: None,
        },
    );
    state.ws_hub.send_to_user(
        me,
        &ServerWsEvent::UserActivityUpdated {
            user_id: target_user_id,
            activity: None,
        },
    );

    if removed_friendship.is_some() {
        let removed_event = ServerWsEvent::FriendRemoved {
            user_id: me,
            peer_id: target_user_id,
        };
        state.ws_hub.send_to_user(me, &removed_event);
        state.ws_hub.send_to_user(target_user_id, &removed_event);
    }

    Ok(Json(serde_json::json!({
        "blocked": true,
        "blocked_id": target_user_id,
    })))
}

pub async fn unblock_user(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(target_user_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = auth_user.user_id;

    sqlx::query("DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2")
        .bind(me)
        .bind(target_user_id)
        .execute(&state.pool)
        .await?;

    let unblock_event = ServerWsEvent::UserBlockUpdated {
        blocker_id: me,
        blocked_id: target_user_id,
        blocked: false,
    };
    state.ws_hub.send_to_user(me, &unblock_event);
    state.ws_hub.send_to_user(target_user_id, &unblock_event);

    Ok(StatusCode::NO_CONTENT)
}
