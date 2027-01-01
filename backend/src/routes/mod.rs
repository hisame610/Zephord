pub mod audit_logs;
pub mod auth;
pub mod channels;
pub mod dms;
pub mod emojis;
pub mod events;
pub mod friends;
pub mod gifs;
pub mod health;
pub mod inbox;
pub mod invites;
pub mod link_preview;
pub mod moderation;
pub mod permissions;
pub mod polls;
pub mod qr_auth;
pub mod role_menus;
pub mod roles;
pub mod search;
pub mod servers;
pub mod sounds;
pub mod threads;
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

    let emoji_upload_route = Router::new()
        .route(
            "/api/v1/servers/{server_id}/emojis",
            post(emojis::create_server_emoji),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024));

    let server_icon_upload_route = Router::new()
        .route(
            "/api/v1/servers/{id}/icon",
            post(servers::upload_server_icon),
        )
        .layer(DefaultBodyLimit::max(3 * 1024 * 1024));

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
        .route(
            "/api/v1/auth/forgot-password/request-otp",
            post(auth::request_forgot_password_otp),
        )
        .route(
            "/api/v1/auth/forgot-password/reset",
            post(auth::reset_forgot_password),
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
            "/api/v1/users/{user_id}/block",
            post(friends::block_user).delete(friends::unblock_user),
        )
        .route("/api/v1/friends", get(friends::list_friends))
        .route("/api/v1/friends/request", post(friends::send_friend_request))
        .route(
            "/api/v1/friends/{friendship_id}/accept",
            post(friends::accept_friend_request),
        )
        .route(
            "/api/v1/friends/{user_id}",
            delete(friends::remove_friend_or_request),
        )
        .route(
            "/api/v1/dms",
            get(dms::list_dm_channels).post(dms::get_or_create_dm_channel),
        )
        .route("/api/v1/dms/groups", post(dms::create_group_dm))
        .route(
            "/api/v1/dms/{dm_channel_id}/group",
            patch(dms::update_group_dm),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/members",
            post(dms::add_group_dm_member),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/members/{target_id}",
            delete(dms::remove_group_dm_member),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/messages",
            get(dms::get_dm_messages).post(dms::send_dm_message),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/messages/search",
            get(dms::search_dm_messages),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/messages/{message_id}",
            patch(dms::edit_dm_message).delete(dms::delete_dm_message),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/messages/{message_id}/reactions",
            post(dms::toggle_dm_reaction),
        )
        .route("/api/v1/dms/{dm_channel_id}/pins", get(dms::list_dm_pins))
        .route(
            "/api/v1/dms/{dm_channel_id}/pins/{message_id}",
            post(dms::pin_dm_message)
                .put(dms::pin_dm_message)
                .delete(dms::unpin_dm_message),
        )
        .route("/api/v1/dms/{dm_channel_id}/read", post(dms::mark_dm_read))
        .route("/api/v1/dms/{dm_channel_id}/typing", post(dms::send_dm_typing))
        .route(
            "/api/v1/dms/{dm_channel_id}/call/start",
            post(dms::start_dm_call),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/call/accept",
            post(dms::accept_dm_call),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/call/decline",
            post(dms::decline_dm_call),
        )
        .route("/api/v1/dms/{dm_channel_id}/call/end", post(dms::end_dm_call))
        .route(
            "/api/v1/dms/{dm_channel_id}/call/state",
            get(dms::get_dm_call_state),
        )
        .route(
            "/api/v1/dms/{dm_channel_id}/call/token",
            post(dms::create_dm_call_token),
        )
        .route(
            "/api/v1/servers",
            post(servers::create_server).get(servers::list_servers),
        )
        .route(
            "/api/v1/servers/{id}",
            patch(servers::update_server).delete(servers::delete_server),
        )
        .route(
            "/api/v1/servers/{id}/audit-logs",
            get(audit_logs::list_audit_logs),
        )
        .route("/api/v1/servers/{id}/leave", post(servers::leave_server))
        .route(
            "/api/v1/servers/{id}/transfer-ownership",
            post(servers::transfer_ownership),
        )
        .route(
            "/api/v1/servers/{server_id}/messages/search",
            get(search::search_server_messages),
        )
        .route("/api/v1/link-preview", get(link_preview::get_link_preview))
        .route("/api/v1/servers/{id}/members", get(servers::list_members))
        .route(
            "/api/v1/servers/{id}/channels",
            get(servers::list_channels).post(servers::create_channel),
        )
        .route(
            "/api/v1/servers/{id}/channels/reorder",
            put(channels::reorder_channels),
        )
        .route(
            "/api/v1/servers/{id}/categories",
            get(channels::list_categories).post(channels::create_category),
        )
        .route(
            "/api/v1/servers/{id}/categories/{category_id}",
            patch(channels::update_category).delete(channels::delete_category),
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
            "/api/v1/servers/{id}/members/{user_id}/nickname",
            patch(servers::update_member_nickname),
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
            get(invites::list_server_invites).post(invites::create_or_get_invite),
        )
        .route(
            "/api/v1/servers/{id}/invites/{code}",
            delete(invites::revoke_server_invite),
        )
        .route("/api/v1/invites/{code}/join", post(invites::join_invite))
        .route(
            "/api/v1/channels/{id}",
            patch(channels::update_channel).delete(channels::delete_channel),
        )
        .route(
            "/api/v1/channels/{id}/messages",
            get(channels::get_messages),
        )
        .route(
            "/api/v1/channels/{channel_id}/threads",
            get(threads::list_channel_threads).post(threads::create_thread),
        )
        .route(
            "/api/v1/threads/{thread_id}",
            get(threads::get_thread)
                .patch(threads::update_thread)
                .delete(threads::delete_thread),
        )
        .route(
            "/api/v1/threads/{thread_id}/messages",
            get(threads::list_thread_messages).post(threads::create_thread_message),
        )
        .route(
            "/api/v1/threads/{thread_id}/messages/{message_id}",
            patch(threads::update_thread_message).delete(threads::delete_thread_message),
        )
        .route(
            "/api/v1/channels/{channel_id}/polls",
            post(polls::create_poll),
        )
        .route("/api/v1/polls/{poll_id}/votes", post(polls::vote_poll))
        .route("/api/v1/polls/{poll_id}/close", post(polls::close_poll))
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
            "/api/v1/channels/{channel_id}/read",
            post(channels::mark_channel_read),
        )
        .route("/api/v1/read-states", get(inbox::get_read_states))
        .route(
            "/api/v1/servers/{server_id}/read",
            post(inbox::mark_server_read),
        )
        .route("/api/v1/inbox", get(inbox::get_inbox))
        .route(
            "/api/v1/inbox/{notification_id}/read",
            post(inbox::mark_notification_read),
        )
        .route("/api/v1/inbox/read-all", post(inbox::mark_all_inbox_read))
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
        .route("/api/v1/emojis/mine", get(emojis::list_my_emojis))
        .route(
            "/api/v1/servers/{server_id}/emojis",
            get(emojis::list_server_emojis),
        )
        .route(
            "/api/v1/servers/{server_id}/emojis/{emoji_id}",
            patch(emojis::update_server_emoji).delete(emojis::delete_server_emoji),
        )
        .route(
            "/api/v1/servers/{server_id}/events",
            get(events::list_server_events).post(events::create_server_event),
        )
        .route(
            "/api/v1/servers/{server_id}/events/{event_id}",
            patch(events::update_server_event).delete(events::delete_server_event),
        )
        .route(
            "/api/v1/servers/{server_id}/events/{event_id}/rsvp",
            put(events::rsvp_server_event).delete(events::unrsvp_server_event),
        )
        .route(
            "/api/v1/servers/{server_id}/events/{event_id}/rsvps",
            get(events::list_server_event_rsvps),
        )
        .route(
            "/api/v1/servers/{server_id}/role-menus",
            get(role_menus::list_role_menus).post(role_menus::create_role_menu),
        )
        .route(
            "/api/v1/servers/{server_id}/role-menus/{menu_id}",
            patch(role_menus::update_role_menu).delete(role_menus::delete_role_menu),
        )
        .route(
            "/api/v1/servers/{server_id}/role-menus/{menu_id}/toggle",
            post(role_menus::toggle_self_role),
        )
        .route("/api/v1/gifs/trending", get(gifs::trending_gifs))
        .route("/api/v1/gifs/search", get(gifs::search_gifs))
        .merge(server_icon_upload_route)
        .merge(emoji_upload_route)
        .merge(sound_upload_route)
        .merge(banner_upload_route)
        .merge(upload_route)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_builds_without_route_conflicts() {
        let _app = router();
    }
}
