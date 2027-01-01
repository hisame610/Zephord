use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::{
    channel::{CategoryPositionItem, CategoryResponse, Channel, ChannelReorderItem},
    dm::{DmChannelResponse, DmMessageResponse, FriendshipItemResponse},
    emoji::ServerEmojiResponse,
    event::ServerEventResponse,
    message::{MessageReactionSummary, MessageResponse},
    notification::NotificationActor,
    poll::PollOptionCount,
    role_menu::RoleMenuResponse,
    server::{Server, ServerMemberResponse},
    thread::{ThreadMessageResponse, ThreadResponse},
    user::{PublicUserProfile, UserActivity},
};

#[derive(Debug, Clone, Serialize)]
pub struct VoiceParticipantState {
    pub server_id: Uuid,
    pub channel_id: Uuid,
    pub user_id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub muted: bool,
    pub deafened: bool,
    #[serde(skip)]
    pub conn_id: Uuid,
    #[serde(skip)]
    pub can_speak: bool,
    #[serde(skip)]
    pub server_muted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientWsEvent {
    SendMessage {
        channel_id: Uuid,
        #[serde(default)]
        content: String,
        #[serde(default)]
        reply_to_id: Option<Uuid>,
        #[serde(default)]
        attachment_ids: Option<Vec<Uuid>>,
        #[serde(default)]
        client_temp_id: Option<String>,
    },
    EditMessage {
        message_id: Uuid,
        content: String,
        #[serde(default)]
        client_temp_id: Option<String>,
    },
    DeleteMessage {
        message_id: Uuid,
        #[serde(default)]
        client_temp_id: Option<String>,
    },
    Typing {
        channel_id: Uuid,
    },
    ToggleReaction {
        channel_id: Uuid,
        message_id: Uuid,
        emoji: String,
        #[serde(default)]
        client_temp_id: Option<String>,
    },
    VoiceJoin {
        channel_id: Uuid,
        #[serde(default)]
        muted: bool,
        #[serde(default)]
        deafened: bool,
    },
    VoiceLeave,
    VoiceStateChange {
        muted: bool,
        deafened: bool,
    },
    PlaySound {
        server_id: Uuid,
        channel_id: Uuid,
        sound_id: Uuid,
    },
    UpdateActivity {
        #[serde(default)]
        name: Option<String>,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerWsEvent {
    Ready {
        user_id: Uuid,
        username: String,
    },
    VoiceStatesSync {
        states: Vec<VoiceParticipantState>,
    },
    VoiceStateUpdate {
        server_id: Uuid,
        channel_id: Option<Uuid>,
        user_id: Uuid,
        state: Option<VoiceParticipantState>,
    },
    MessageCreated {
        server_id: Uuid,
        message: MessageResponse,
        #[serde(skip_serializing_if = "Option::is_none")]
        client_temp_id: Option<String>,
    },
    NotificationCreated {
        id: Uuid,
        server_id: Uuid,
        server_name: String,
        channel_id: Uuid,
        channel_name: String,
        message_id: Uuid,
        kind: String,
        content_preview: String,
        created_at: DateTime<Utc>,
        actor: NotificationActor,
    },
    MessageUpdated {
        server_id: Uuid,
        message: MessageResponse,
    },
    MessageDeleted {
        server_id: Uuid,
        channel_id: Uuid,
        message_id: Uuid,
    },
    MessagePinUpdate {
        server_id: Uuid,
        channel_id: Uuid,
        message_id: Uuid,
        is_pinned: bool,
        pinned_at: Option<DateTime<Utc>>,
        pinned_by: Option<Uuid>,
        message: Option<MessageResponse>,
    },
    ReactionUpdate {
        server_id: Uuid,
        channel_id: Uuid,
        message_id: Uuid,
        reactions: Vec<MessageReactionSummary>,
    },
    PollUpdated {
        server_id: Uuid,
        channel_id: Uuid,
        message_id: Uuid,
        poll_id: Uuid,
        total_votes: i64,
        closed_at: Option<DateTime<Utc>>,
        is_closed: bool,
        options: Vec<PollOptionCount>,
    },
    ThreadCreated {
        server_id: Uuid,
        channel_id: Uuid,
        thread: ThreadResponse,
    },
    ThreadUpdated {
        server_id: Uuid,
        channel_id: Uuid,
        thread: ThreadResponse,
    },
    ThreadDeleted {
        server_id: Uuid,
        channel_id: Uuid,
        thread_id: Uuid,
        parent_message_id: Uuid,
    },
    ThreadMessageCreated {
        server_id: Uuid,
        channel_id: Uuid,
        thread_id: Uuid,
        parent_message_id: Uuid,
        message_count: i32,
        last_message_at: DateTime<Utc>,
        message: ThreadMessageResponse,
    },
    ThreadMessageUpdated {
        server_id: Uuid,
        channel_id: Uuid,
        thread_id: Uuid,
        message: ThreadMessageResponse,
    },
    ThreadMessageDeleted {
        server_id: Uuid,
        channel_id: Uuid,
        thread_id: Uuid,
        parent_message_id: Uuid,
        message_id: Uuid,
        message_count: i32,
    },
    Typing {
        server_id: Uuid,
        channel_id: Uuid,
        user_id: Uuid,
        username: String,
    },
    MemberRemoved {
        server_id: Uuid,
        user_id: Uuid,
        action: String,
        reason: Option<String>,
    },
    MemberUpdated {
        server_id: Uuid,
        user_id: Uuid,
        role_ids: Vec<Uuid>,
        role_color: Option<String>,
        timeout_until: Option<DateTime<Utc>>,
        server_muted: bool,
        server_deafened: bool,
    },
    VoiceModerationAction {
        server_id: Uuid,
        user_id: Uuid,
        server_muted: bool,
        server_deafened: bool,
        move_to_channel_id: Option<Uuid>,
    },
    ChannelCreated {
        server_id: Uuid,
        channel: Channel,
    },
    ChannelUpdated {
        server_id: Uuid,
        channel: Channel,
    },
    ChannelDeleted {
        server_id: Uuid,
        channel_id: Uuid,
    },
    CategoryCreated {
        server_id: Uuid,
        category: CategoryResponse,
    },
    CategoryUpdated {
        server_id: Uuid,
        category: CategoryResponse,
    },
    CategoryDeleted {
        server_id: Uuid,
        category_id: Uuid,
    },
    ChannelsReordered {
        server_id: Uuid,
        categories: Vec<CategoryPositionItem>,
        channels: Vec<ChannelReorderItem>,
    },
    ChannelPermissionsUpdated {
        server_id: Uuid,
        channel_id: Uuid,
    },
    ServerUpdated {
        server_id: Uuid,
        server: Server,
    },
    ServerDeleted {
        server_id: Uuid,
    },
    RolesUpdated {
        server_id: Uuid,
    },
    MemberRolesUpdated {
        server_id: Uuid,
        user_id: Uuid,
        role_ids: Vec<Uuid>,
        role_color: Option<String>,
    },
    MemberNicknameUpdated {
        server_id: Uuid,
        user_id: Uuid,
        nickname: Option<String>,
    },
    MemberJoined {
        server_id: Uuid,
        member: ServerMemberResponse,
    },
    UserProfileUpdated {
        user_id: Uuid,
        username: String,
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
    },
    SoundboardUpdated {
        server_id: Uuid,
    },
    ServerEmojiCreated {
        server_id: Uuid,
        emoji: ServerEmojiResponse,
    },
    ServerEmojiUpdated {
        server_id: Uuid,
        emoji: ServerEmojiResponse,
    },
    ServerEmojiDeleted {
        server_id: Uuid,
        emoji_id: Uuid,
    },
    ServerEventCreated {
        server_id: Uuid,
        event: ServerEventResponse,
    },
    ServerEventUpdated {
        server_id: Uuid,
        event: ServerEventResponse,
    },
    ServerEventDeleted {
        server_id: Uuid,
        event_id: Uuid,
    },
    ServerEventRsvpUpdated {
        server_id: Uuid,
        event_id: Uuid,
        user_id: Uuid,
        rsvped: bool,
        rsvp_count: i64,
    },
    RoleMenuCreated {
        server_id: Uuid,
        menu: RoleMenuResponse,
    },
    RoleMenuUpdated {
        server_id: Uuid,
        menu: RoleMenuResponse,
    },
    RoleMenuDeleted {
        server_id: Uuid,
        menu_id: Uuid,
    },
    SoundPlayed {
        server_id: Uuid,
        channel_id: Uuid,
        sound_id: Uuid,
        name: String,
        emoji: String,
        audio_url: String,
        triggered_by_user_id: Uuid,
        triggered_by_name: String,
    },
    UserPresenceUpdated {
        user_id: Uuid,
        status: String,
    },
    UserActivityUpdated {
        user_id: Uuid,
        activity: Option<UserActivity>,
    },
    FriendRequestReceived {
        friendship: FriendshipItemResponse,
    },
    FriendRequestAccepted {
        friendship: FriendshipItemResponse,
    },
    FriendRemoved {
        user_id: Uuid,
        peer_id: Uuid,
    },
    UserBlockUpdated {
        blocker_id: Uuid,
        blocked_id: Uuid,
        blocked: bool,
    },
    DmChannelCreated {
        channel: DmChannelResponse,
    },
    DmGroupCreated {
        channel: DmChannelResponse,
    },
    DmGroupUpdated {
        channel: DmChannelResponse,
    },
    DmGroupMemberRemoved {
        dm_channel_id: Uuid,
        user_id: Uuid,
        new_owner_id: Option<Uuid>,
        removed_by: Uuid,
    },
    DmMessageCreated {
        dm_channel_id: Uuid,
        message: DmMessageResponse,
    },
    DmMessageUpdated {
        dm_channel_id: Uuid,
        message: DmMessageResponse,
    },
    DmMessageDeleted {
        dm_channel_id: Uuid,
        message_id: Uuid,
    },
    DmMessagePinUpdate {
        dm_channel_id: Uuid,
        message_id: Uuid,
        is_pinned: bool,
        pinned_at: Option<DateTime<Utc>>,
        pinned_by: Option<Uuid>,
        message: Option<DmMessageResponse>,
    },
    DmReactionUpdated {
        dm_channel_id: Uuid,
        message_id: Uuid,
        reactions: Vec<MessageReactionSummary>,
    },
    DmTyping {
        dm_channel_id: Uuid,
        user_id: Uuid,
        username: String,
        display_name: Option<String>,
    },
    DmCallIncoming {
        dm_channel_id: Uuid,
        call_id: Uuid,
        caller: PublicUserProfile,
        started_at: DateTime<Utc>,
    },
    DmCallAccepted {
        dm_channel_id: Uuid,
        call_id: Uuid,
        accepted_by: Uuid,
        accepted_at: DateTime<Utc>,
    },
    DmCallDeclined {
        dm_channel_id: Uuid,
        call_id: Uuid,
        declined_by: Uuid,
    },
    DmCallEnded {
        dm_channel_id: Uuid,
        call_id: Uuid,
        ended_by: Uuid,
    },
    DmCallMissed {
        dm_channel_id: Uuid,
        call_id: Uuid,
        caller_id: Uuid,
    },
    Error {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        client_temp_id: Option<String>,
    },
}
