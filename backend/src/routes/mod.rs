pub mod auth;
pub mod channels;
pub mod health;
pub mod invites;
pub mod moderation;
pub mod permissions;
pub mod qr_auth;
pub mod roles;
pub mod servers;
pub mod sounds;
pub mod uploads;
pub mod users;

use axum::{
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post, put},
    Router,
};

use crate::{state::AppState, ws};

pub fn router() -> Router<AppState> {
    let upload_route = Router::new()
        .route("/api/v1/uploads", post(uploads::upload_file))
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

    let sound_upload_route = Router::new()
        .route("/api/v1/servers/{id}/sounds", post(sounds::create_sound))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024));

    let banner_upload_route = Router::new()
        .route("/api/v1/users/me/banner", post(users::upload_banner))
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024));

    Router::new()
        .route("/health", get(health::health_check))
        .route("/ws", get(ws::handler::ws_handler))
        .route("/api/v1/auth/register", post(auth::register))
        .route(
            "/api/v1/auth/register/request-otp",
            post(auth::request_register_otp),
        )
        .route(
            "/api/v1/auth/register/verify-otp",
            post(auth::verify_register_otp),
        )
        .route(
            "/api/v1/auth/register/resend-otp",
            post(auth::resend_register_otp),
        )
        .route("/api/v1/auth/login", post(auth::login))
        .route("/api/v1/auth/me", get(auth::me))
        .route("/api/v1/auth/qr/init", post(qr_auth::init_qr))
        .route("/api/v1/auth/qr/status/{ticket}", get(qr_auth::qr_status))
        .route("/api/v1/auth/qr/scan/{ticket}", post(qr_auth::scan_qr))
        .route("/api/v1/auth/qr/approve/{ticket}", post(qr_auth::approve_qr))
        .route("/api/v1/auth/qr/cancel/{ticket}", post(qr_auth::cancel_qr))
        .route("/api/v1/users/me", patch(users::update_me))
        .route(
            "/api/v1/users/me/change-password",
            post(users::change_password),
        )
        .route("/api/v1/users/me/username", patch(users::change_username))
        .route("/api/v1/users/me/delete", post(users::delete_account))
        .route("/api/v1/users/{user_id}/profile", get(users::get_user_profile))
        .route(
            "/api/v1/servers",
            post(servers::create_server).get(servers::list_servers),
        )
        .route("/api/v1/servers/{id}/members", get(servers::list_members))
        .route(
            "/api/v1/servers/{id}/channels",
            post(servers::create_channel),
        )
        .route(
            "/api/v1/servers/{id}/roles",
            get(roles::list_roles).post(roles::create_role),
        )
        .route(
            "/api/v1/servers/{id}/roles/reorder",
            patch(roles::reorder_roles),
        )
        .route(
            "/api/v1/servers/{id}/roles/{role_id}",
            patch(roles::update_role).delete(roles::delete_role),
        )
        .route(
            "/api/v1/servers/{id}/overwrites",
            get(roles::list_server_overwrites),
        )
        .route(
            "/api/v1/servers/{id}/members/{user_id}/roles",
            put(roles::set_member_roles),
        )
        .route(
            "/api/v1/servers/{id}/members/{user_id}/kick",
            post(moderation::kick_member),
        )
        .route(
            "/api/v1/servers/{id}/members/{user_id}/timeout",
            patch(moderation::timeout_member),
        )
        .route(
            "/api/v1/servers/{id}/members/{user_id}/voice-moderation",
            patch(moderation::voice_moderation),
        )
        .route("/api/v1/servers/{id}/bans", get(moderation::list_bans))
        .route(
            "/api/v1/servers/{id}/bans/{user_id}",
            post(moderation::ban_member).delete(moderation::unban_member),
        )
        .route(
            "/api/v1/servers/{id}/invites",
            get(invites::get_or_create_invite).post(invites::get_or_create_invite),
        )
        .route("/api/v1/invites/{code}/join", post(invites::join_invite))
        .route(
            "/api/v1/channels/{id}/messages",
            get(channels::get_messages),
        )
        .route("/api/v1/channels/{id}/pins", get(channels::list_pins))
        .route(
            "/api/v1/channels/{id}/pins/{message_id}",
            put(channels::pin_message).delete(channels::unpin_message),
        )
        .route(
            "/api/v1/channels/{id}/overwrites",
            get(roles::list_overwrites),
        )
        .route(
            "/api/v1/channels/{id}/overwrites/{role_id}",
            put(roles::upsert_overwrite),
        )
        .route(
            "/api/v1/channels/{id}/read",
            post(channels::mark_channel_read),
        )
        .route(
            "/api/v1/channels/{id}/notification",
            patch(channels::update_channel_notification),
        )
        .route(
            "/api/v1/channels/{id}/voice-token",
            post(channels::create_voice_token),
        )
        .route(
            "/api/v1/voice/screen-token",
            post(channels::create_screen_token),
        )
        .route("/api/v1/servers/{id}/sounds", get(sounds::list_sounds))
        .route(
            "/api/v1/servers/{id}/sounds/{sound_id}",
            delete(sounds::delete_sound),
        )
        .merge(sound_upload_route)
        .merge(banner_upload_route)
        .merge(upload_route)
}
