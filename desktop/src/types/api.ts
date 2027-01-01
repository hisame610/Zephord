export type UserStatus = "online" | "idle" | "dnd" | "offline";

export interface UserActivity {
  name: string;
  started_at: string;
}

export interface User {
  id: string;
  username: string;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
  banner_url?: string | null;
  banner_color?: string;
  bio?: string;
  pronouns?: string;
  status: UserStatus;
  custom_status_text?: string;
  custom_status_emoji?: string;
  custom_status_expires_at?: string | null;
  profile_accent_color?: string;
  created_at: string;
  updated_at: string;
  livekit_url?: string;
}

export interface PublicUserProfile {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  banner_url: string | null;
  banner_color: string;
  bio: string;
  pronouns: string;
  status: UserStatus;
  custom_status_text: string;
  custom_status_emoji: string;
  custom_status_expires_at: string | null;
  profile_accent_color: string;
  activity?: UserActivity | null;
  created_at: string;
}

export interface UpdateProfilePayload {
  display_name?: string | null;
  avatar_url?: string | null;
  banner_url?: string | null;
  banner_color?: string;
  bio?: string;
  pronouns?: string;
  status?: UserStatus;
  custom_status_text?: string;
  custom_status_emoji?: string;
  custom_status_expires_at?: string | null;
  profile_accent_color?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
  livekit_url?: string;
}

export interface OtpActionResponse {
  message: string;
  expires_in: number;
  resend_after: number;
}

export interface QrInitResponse {
  ticket: string;
  expires_in: number;
}

export type QrStatus =
  | "pending"
  | "scanned"
  | "approved"
  | "cancelled"
  | "expired";

export interface QrStatusResponse {
  status: QrStatus;
  scanned_username?: string | null;
  scanned_avatar_url?: string | null;
  auth?: AuthResponse | null;
}

export interface QrScanResponse {
  status: string;
  scanned_username: string;
  scanned_avatar_url?: string | null;
}

export type ChannelKind = "text" | "voice";

export interface Channel {
  id: string;
  server_id: string;
  category_id?: string | null;
  name: string;
  kind: ChannelKind;
  topic?: string | null;
  position: number;
  is_private?: boolean;
  slowmode_seconds?: number;
  created_at: string;
  updated_at: string;
  unread_count: number;
  muted: boolean;
  my_permissions: number;
}

export interface ChannelCategory {
  id: string;
  server_id: string;
  name: string;
  position: number;
  created_at: string;
}

export interface CategoryPositionItem {
  id: string;
  position: number;
}

export interface ChannelReorderItem {
  id: string;
  position: number;
  category_id: string | null;
}

export interface ChannelReadStateResponse {
  channel_id: string;
  last_read_at: string;
  muted: boolean;
}

export interface ChannelUnreadStateItem {
  channel_id: string;
  server_id: string;
  has_unread: boolean;
  mention_count: number;
}

export interface NotificationActor {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
}

export type NotificationKind = "mention" | "everyone" | "reply";

export interface InboxNotification {
  id: string;
  server_id: string;
  server_name: string;
  channel_id: string;
  channel_name: string;
  message_id: string;
  kind: NotificationKind;
  content_preview: string;
  is_read: boolean;
  created_at: string;
  actor: NotificationActor;
}

export interface ServerSummary {
  id: string;
  name: string;
  icon_url: string | null;
  owner_id: string;
  created_at: string;
  updated_at: string;
}

export interface ServerWithChannels extends ServerSummary {
  my_permissions: number;
  channels: Channel[];
}

export interface ServerMember {
  user_id: string;
  username: string;
  display_name: string | null;
  nickname?: string | null;
  avatar_url: string | null;
  banner_url?: string | null;
  banner_color?: string;
  bio?: string;
  pronouns?: string;
  role: string;
  status: string;
  custom_status_text?: string;
  custom_status_emoji?: string;
  custom_status_expires_at?: string | null;
  profile_accent_color?: string;
  activity?: UserActivity | null;
  created_at?: string;
  role_ids: string[];
  role_color: string | null;
  timeout_until: string | null;
  server_muted: boolean;
  server_deafened: boolean;
}

export interface Role {
  id: string;
  server_id: string;
  name: string;
  color: string | null;
  permissions: number;
  position: number;
  is_default: boolean;
  hoist: boolean;
  created_at: string;
}

export interface ChannelPermissionOverwrite {
  channel_id: string;
  role_id: string;
  allow_bits: number;
  deny_bits: number;
}

export interface ServerBan {
  server_id: string;
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  banned_by: string | null;
  reason: string | null;
  created_at: string;
}

export interface ServerSound {
  id: string;
  server_id: string;
  name: string;
  emoji: string;
  audio_url: string;
  uploaded_by: string | null;
  created_at: string;
}

export interface ServerEmoji {
  id: string;
  server_id: string;
  name: string;
  image_url: string;
  animated: boolean;
  is_animated: boolean;
  uploaded_by: string | null;
  created_at: string;
}

export interface MyServerEmoji extends ServerEmoji {
  server_name: string;
  server_icon_url: string | null;
}

export interface Invite {
  code: string;
  server_id: string;
  creator_id: string;
  max_uses: number | null;
  uses: number;
  expires_at: string | null;
  created_at: string;
  is_permanent: boolean;
  hours_until_permanent: number;
}

export interface ServerInviteDetail {
  code: string;
  server_id: string;
  creator_id: string;
  creator_username: string;
  creator_display_name: string | null;
  creator_avatar_url: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: string | null;
  created_at: string;
  is_permanent: boolean;
}

export interface MessageAuthor {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  role_color: string | null;
}

export interface MessageReplyPreview {
  id: string;
  author_display_name: string;
  content: string;
  message_type?: string;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  me_reacted: boolean;
  user_ids: string[];
}

export interface Attachment {
  id: string;
  message_id: string | null;
  uploader_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  url: string;
  created_at: string;
}

export interface PollOptionSummary {
  id: string;
  label: string;
  position: number;
  vote_count: number;
}

export interface PollSummary {
  id: string;
  message_id: string;
  channel_id: string;
  server_id: string;
  creator_id: string | null;
  question: string;
  allow_multiple: boolean;
  expires_at: string | null;
  closed_at: string | null;
  is_closed: boolean;
  total_votes: number;
  options: PollOptionSummary[];
  my_option_ids: string[];
  created_at: string;
}

export interface PollVoteResponse {
  poll_id: string;
  channel_id: string;
  message_id: string;
  total_votes: number;
  options: Array<{ id: string; vote_count: number }>;
  my_option_ids: string[];
  closed_at: string | null;
  is_closed: boolean;
}

export interface ThreadSummary {
  id: string;
  title: string;
  message_count: number;
  is_archived: boolean;
  is_locked: boolean;
  last_message_at: string;
}

export interface ThreadResponse {
  id: string;
  server_id: string;
  channel_id: string;
  parent_message_id: string;
  creator_id: string | null;
  creator_username: string | null;
  creator_display_name: string | null;
  creator_nickname: string | null;
  creator_avatar_url: string | null;
  title: string;
  is_archived: boolean;
  is_locked: boolean;
  message_count: number;
  last_message_at: string;
  created_at: string;
  archived_at: string | null;
}

export interface ThreadMessageResponse {
  id: string;
  thread_id: string;
  author_id: string | null;
  author_username: string | null;
  author_display_name: string | null;
  author_nickname: string | null;
  author_avatar_url: string | null;
  content: string;
  created_at: string;
  edited_at: string | null;
}

export interface Message {
  id: string;
  channel_id: string;
  author_id: string;
  content: string;
  message_type?: string;
  poll?: PollSummary;
  thread_summary?: ThreadSummary | null;
  edited_at: string | null;
  created_at: string;
  author: MessageAuthor;
  reply_to: MessageReplyPreview | null;
  is_pinned: boolean;
  pinned_at: string | null;
  pinned_by: string | null;
  reactions: MessageReactionSummary[];
  attachments: Attachment[];
  optimistic?: boolean;
  tempId?: string;
  sendFailed?: boolean;
  sendError?: string;
  replyToOriginal?: Message | null;
}

export interface VoiceTokenResponse {
  token: string;
  url: string;
}

export interface VoicePresenceState {
  server_id: string;
  channel_id: string;
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  muted: boolean;
  deafened: boolean;
}

export type ClientWsEvent =
  | {
      type: "send_message";
      channel_id: string;
      content: string;
      reply_to_id?: string | null;
      attachment_ids?: string[];
      client_temp_id?: string;
    }
  | {
      type: "edit_message";
      message_id: string;
      content: string;
      client_temp_id?: string;
    }
  | {
      type: "delete_message";
      message_id: string;
      client_temp_id?: string;
    }
  | {
      type: "typing";
      channel_id: string;
    }
  | {
      type: "toggle_reaction";
      channel_id: string;
      message_id: string;
      emoji: string;
      client_temp_id?: string;
    }
  | {
      type: "voice_join";
      channel_id: string;
      muted: boolean;
      deafened: boolean;
    }
  | {
      type: "voice_leave";
    }
  | {
      type: "voice_state_change";
      muted: boolean;
      deafened: boolean;
    }
  | {
      type: "play_sound";
      server_id: string;
      channel_id: string;
      sound_id: string;
    }
  | {
      type: "update_activity";
      name: string | null;
    };

export type ServerWsEvent =
  | {
      type: "ready";
      user_id: string;
      username: string;
    }
  | {
      type: "voice_states_sync";
      states: VoicePresenceState[];
    }
  | {
      type: "voice_state_update";
      server_id: string;
      channel_id: string | null;
      user_id: string;
      state: VoicePresenceState | null;
    }
  | {
      type: "message_created";
      server_id: string;
      message: Message;
      client_temp_id?: string;
    }
  | {
      type: "notification_created";
      id: string;
      server_id: string;
      server_name: string;
      channel_id: string;
      channel_name: string;
      message_id: string;
      kind: NotificationKind;
      content_preview: string;
      created_at: string;
      actor: NotificationActor;
    }
  | {
      type: "message_updated";
      server_id: string;
      message: Message;
    }
  | {
      type: "message_deleted";
      server_id: string;
      channel_id: string;
      message_id: string;
    }
  | {
      type: "message_pin_update";
      server_id: string;
      channel_id: string;
      message_id: string;
      is_pinned: boolean;
      pinned_at: string | null;
      pinned_by: string | null;
      message: Message | null;
    }
  | {
      type: "reaction_update";
      server_id: string;
      channel_id: string;
      message_id: string;
      reactions: MessageReactionSummary[];
    }
  | {
      type: "poll_updated";
      server_id: string;
      channel_id: string;
      message_id: string;
      poll_id: string;
      total_votes: number;
      closed_at: string | null;
      is_closed: boolean;
      options: Array<{ id: string; vote_count: number }>;
    }
  | {
      type: "thread_created";
      server_id: string;
      channel_id: string;
      thread: ThreadResponse;
    }
  | {
      type: "thread_updated";
      server_id: string;
      channel_id: string;
      thread: ThreadResponse;
    }
  | {
      type: "thread_deleted";
      server_id: string;
      channel_id: string;
      thread_id: string;
      parent_message_id: string;
    }
  | {
      type: "thread_message_created";
      server_id: string;
      channel_id: string;
      thread_id: string;
      parent_message_id: string;
      message_count: number;
      last_message_at: string;
      message: ThreadMessageResponse;
    }
  | {
      type: "thread_message_updated";
      server_id: string;
      channel_id: string;
      thread_id: string;
      message: ThreadMessageResponse;
    }
  | {
      type: "thread_message_deleted";
      server_id: string;
      channel_id: string;
      thread_id: string;
      parent_message_id: string;
      message_id: string;
      message_count: number;
    }
  | {
      type: "typing";
      server_id: string;
      channel_id: string;
      user_id: string;
      username: string;
    }
  | {
      type: "member_removed";
      server_id: string;
      user_id: string;
      action: string;
      reason: string | null;
    }
  | {
      type: "member_updated";
      server_id: string;
      user_id: string;
      role_ids: string[];
      role_color: string | null;
      timeout_until: string | null;
      server_muted: boolean;
      server_deafened: boolean;
    }
  | {
      type: "voice_moderation_action";
      server_id: string;
      user_id: string;
      server_muted: boolean;
      server_deafened: boolean;
      move_to_channel_id: string | null;
    }
  | {
      type: "channel_created";
      server_id: string;
      channel: Channel;
    }
  | {
      type: "channel_updated";
      server_id: string;
      channel: Channel;
    }
  | {
      type: "channel_deleted";
      server_id: string;
      channel_id: string;
    }
  | {
      type: "category_created";
      server_id: string;
      category: ChannelCategory;
    }
  | {
      type: "category_updated";
      server_id: string;
      category: ChannelCategory;
    }
  | {
      type: "category_deleted";
      server_id: string;
      category_id: string;
    }
  | {
      type: "channels_reordered";
      server_id: string;
      categories: CategoryPositionItem[];
      channels: ChannelReorderItem[];
    }
  | {
      type: "channel_permissions_updated";
      server_id: string;
      channel_id: string;
    }
  | {
      type: "server_updated";
      server_id: string;
      server: ServerSummary;
    }
  | {
      type: "server_deleted";
      server_id: string;
    }
  | {
      type: "roles_updated";
      server_id: string;
    }
  | {
      type: "member_roles_updated";
      server_id: string;
      user_id: string;
      role_ids: string[];
      role_color: string | null;
    }
  | {
      type: "member_nickname_updated";
      server_id: string;
      user_id: string;
      nickname: string | null;
    }
  | {
      type: "member_joined";
      server_id: string;
      member: ServerMember;
    }
  | {
      type: "user_profile_updated";
      user_id: string;
      username?: string;
      display_name: string | null;
      avatar_url: string | null;
      banner_url?: string | null;
      banner_color?: string;
      bio?: string;
      pronouns?: string;
      status: string;
      custom_status_text?: string;
      custom_status_emoji?: string;
      custom_status_expires_at?: string | null;
      profile_accent_color?: string;
    }
  | {
      type: "soundboard_updated";
      server_id: string;
    }
  | {
      type: "server_emoji_created";
      server_id: string;
      emoji: ServerEmoji;
    }
  | {
      type: "server_emoji_updated";
      server_id: string;
      emoji?: ServerEmoji;
    }
  | {
      type: "server_emoji_deleted";
      server_id: string;
      emoji_id: string;
    }
  | {
      type: "server_event_created";
      server_id: string;
      event: ServerEventResponse;
    }
  | {
      type: "server_event_updated";
      server_id: string;
      event: ServerEventResponse;
    }
  | {
      type: "server_event_deleted";
      server_id: string;
      event_id: string;
    }
  | {
      type: "server_event_rsvp_updated";
      server_id: string;
      event_id: string;
      user_id: string;
      rsvped: boolean;
      rsvp_count: number;
    }
  | {
      type: "role_menu_created";
      server_id: string;
      menu: RoleMenuResponse;
    }
  | {
      type: "role_menu_updated";
      server_id: string;
      menu: RoleMenuResponse;
    }
  | {
      type: "role_menu_deleted";
      server_id: string;
      menu_id: string;
    }
  | {
      type: "sound_played";
      server_id: string;
      channel_id: string;
      sound_id: string;
      name: string;
      emoji: string;
      audio_url: string;
      triggered_by_user_id: string;
      triggered_by_name: string;
    }
  | {
      type: "user_presence_updated";
      user_id: string;
      status: string;
    }
  | {
      type: "user_activity_updated";
      user_id: string;
      activity: UserActivity | null;
    }
  | {
      type: "friend_request_received";
      friendship: FriendshipItem;
    }
  | {
      type: "friend_request_accepted";
      friendship: FriendshipItem;
    }
  | {
      type: "friend_removed";
      user_id: string;
      peer_id: string;
    }
  | {
      type: "user_block_updated";
      blocker_id: string;
      blocked_id: string;
      blocked: boolean;
    }
  | {
      type: "dm_channel_created";
      channel: DmChannel;
    }
  | {
      type: "dm_group_created";
      channel: DmChannel;
    }
  | {
      type: "dm_group_updated";
      channel: DmChannel;
    }
  | {
      type: "dm_group_member_removed";
      dm_channel_id: string;
      user_id: string;
      new_owner_id: string | null;
      removed_by: string;
    }
  | {
      type: "dm_message_created";
      dm_channel_id: string;
      message: DmMessage;
    }
  | {
      type: "dm_message_updated";
      dm_channel_id: string;
      message: DmMessage;
    }
  | {
      type: "dm_message_deleted";
      dm_channel_id: string;
      message_id: string;
    }
  | {
      type: "dm_message_pin_update";
      dm_channel_id: string;
      message_id: string;
      is_pinned: boolean;
      pinned_at: string | null;
      pinned_by: string | null;
      message?: DmMessage;
    }
  | {
      type: "dm_reaction_updated";
      dm_channel_id: string;
      message_id: string;
      reactions: MessageReactionSummary[];
    }
  | {
      type: "dm_typing";
      dm_channel_id: string;
      user_id: string;
      username: string;
      display_name: string | null;
    }
  | {
      type: "dm_call_incoming";
      dm_channel_id: string;
      call_id: string;
      caller: PublicUserProfile;
      started_at: string;
    }
  | {
      type: "dm_call_accepted";
      dm_channel_id: string;
      call_id: string;
      accepted_by: string;
      accepted_at: string;
    }
  | {
      type: "dm_call_declined";
      dm_channel_id: string;
      call_id: string;
      declined_by: string;
    }
  | {
      type: "dm_call_ended";
      dm_channel_id: string;
      call_id: string;
      ended_by: string;
    }
  | {
      type: "dm_call_missed";
      dm_channel_id: string;
      call_id: string;
      caller_id: string;
    }
  | {
      type: "error";
      message: string;
      client_temp_id?: string;
    };

export interface FriendshipItem {
  id: string;
  peer: PublicUserProfile;
  requester_id: string;
  status: "pending" | "accepted" | string;
  created_at: string;
  updated_at: string;
}

export interface BlockedUserItem {
  user: PublicUserProfile;
  created_at: string;
}

export interface FriendsOverviewResponse {
  friends: FriendshipItem[];
  incoming_requests: FriendshipItem[];
  outgoing_requests: FriendshipItem[];
  blocked_users: BlockedUserItem[];
}

export type DmPeerLike = Partial<PublicUserProfile> & {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
};

export interface ActiveDmCall {
  call_id: string;
  dm_channel_id: string;
  caller_id: string;
  callee_id: string;
  status: "ringing" | "active" | string;
  started_at: string;
  accepted_at: string | null;
}

export interface DmChannel {
  id: string;
  is_group: boolean;
  name: string | null;
  owner_id: string | null;
  icon_url: string | null;
  peer: PublicUserProfile | null;
  members: PublicUserProfile[];
  last_message_at: string;
  last_message_preview: string | null;
  unread_count: number;
  is_blocked_by_me: boolean;
  is_blocked_by_peer: boolean;
  active_call: ActiveDmCall | null;
  created_at: string;
}

export interface RemoveGroupDmMemberResponse {
  dm_channel_id: string;
  user_id: string;
  new_owner_id: string | null;
  removed_by: string;
  channel_deleted: boolean;
}

export interface DmMessageReplyPreview {
  id: string;
  sender_display_name: string;
  content: string;
}

export interface DmCallMetadata {
  status: "ended" | "missed" | "declined";
  duration_secs: number;
  caller_id: string;
}

export type MessagePaginationParams =
  | { limit?: number; before?: string; after?: never; around?: never }
  | { limit?: number; after?: string; before?: never; around?: never }
  | { limit?: number; around?: string; before?: never; after?: never };

export interface DmMessage {
  id: string;
  dm_channel_id: string;
  sender_id: string;
  content: string;
  attachment_url: string | null;
  attachment_name: string | null;
  attachment_type: string | null;
  edited_at: string | null;
  created_at: string;
  pinned_at?: string | null;
  pinned_by?: string | null;
  message_type?: "default" | "call";
  call_metadata?: DmCallMetadata | null;
  reply_to: DmMessageReplyPreview | null;
  reactions: MessageReactionSummary[];
  attachments: Attachment[];
}

export interface DmCallTokenResponse {
  token: string;
  url: string;
  room: string;
}

export type MicMode = "voice_activity" | "push_to_talk";

export type ScreenShareQuality =
  | "720p60"
  | "1080p30"
  | "1080p60"
  | "1080p120"
  | "1440p60";
export type CameraQuality = "720p30" | "1080p30";
export type VoiceVideoSource = "camera" | "screen_share";

export interface VoiceParticipantState {
  identity: string;
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  isScreenSharing: boolean;
  isCameraOn: boolean;
  volume: number;
}

export type CaptureSourceKind = "screen" | "window";

export interface CaptureSource {
  id: string;
  kind: CaptureSourceKind;
  title: string;
  app_name: string | null;
  width: number;
  height: number;
  is_primary: boolean;
  pid: number | null;
  device_name?: string | null;
  hmonitor?: number | null;
  x?: number | null;
  y?: number | null;
  thumbnail: string;
}

export interface CaptureSourcesResponse {
  screens: CaptureSource[];
  windows: CaptureSource[];
}

export interface NativeShareConfig {
  livekit_url: string;
  token: string;
  source_kind: CaptureSourceKind;
  source_id: string;
  source_title: string;
  target_width: number;
  target_height: number;
  target_fps: number;
  max_bitrate_kbps: number;
  include_audio: boolean;
  source_pid: number | null;
  device_name?: string | null;
  hmonitor?: number | null;
  source_x?: number | null;
  source_y?: number | null;
  source_width?: number | null;
  source_height?: number | null;
  stream_mode?: "fps" | "detail";
}

export interface NativeScreenStats {
  fps: number;
  capture_fps?: number;
  sent_fps?: number;
  width: number;
  height: number;
  codec: string;
}

export type SearchHasFilter = "image" | "file" | "link";

export interface SearchAuthorSummary {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
}

export interface ServerMessageSearchItem extends Message {
  channel_name: string;
}

export interface DmMessageSearchItem extends DmMessage {
  author: SearchAuthorSummary | null;
}

export interface MessageSearchResponse<T> {
  total: number;
  items: T[];
}

export interface GifItem {
  id: string;
  title: string;
  preview_url: string;
  url: string;
  width: number;
  height: number;
}

export interface GifSearchResponse {
  configured: boolean;
  provider: string;
  items: GifItem[];
}

export type ServerEventStatus =
  | "scheduled"
  | "active"
  | "completed"
  | "cancelled";

export interface ServerEventResponse {
  id: string;
  server_id: string;
  channel_id: string | null;
  channel_name: string | null;
  channel_kind: "voice" | "text" | null;
  creator_id: string | null;
  creator_username: string | null;
  creator_display_name: string | null;
  creator_nickname: string | null;
  creator_avatar_url: string | null;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string | null;
  status: ServerEventStatus;
  rsvp_count: number;
  user_rsvped: boolean;
  created_at: string;
  updated_at: string;
}

export interface ServerEventRsvpUser {
  user_id: string;
  username: string;
  display_name: string | null;
  nickname: string | null;
  avatar_url: string | null;
  created_at: string;
}

export interface ServerEventRsvpStatusResponse {
  event_id: string;
  rsvp_count: number;
  user_rsvped: boolean;
}

export interface DeleteServerEventResponse {
  deleted: boolean;
  id: string;
}

export type RoleMenuSelectionMode = "single" | "multiple";

export interface RoleMenuItemInput {
  role_id: string;
  label?: string | null;
  emoji?: string | null;
  description?: string | null;
  position?: number;
}

export interface RoleMenuItemResponse {
  menu_id: string;
  role_id: string;
  role_name: string;
  role_color: string | null;
  role_position: number;
  label: string | null;
  emoji: string | null;
  description: string | null;
  position: number;
  is_assignable: boolean;
  assigned: boolean;
}

export interface RoleMenuResponse {
  id: string;
  server_id: string;
  title: string;
  description: string | null;
  selection_mode: RoleMenuSelectionMode;
  position: number;
  created_by: string | null;
  items: RoleMenuItemResponse[];
  created_at: string;
  updated_at: string;
}

export interface ToggleSelfRoleResponse {
  menu_id: string;
  role_id: string;
  assigned: boolean;
  removed_role_ids: string[];
  member_role_ids: string[];
}

export interface DeleteRoleMenuResponse {
  deleted: boolean;
  id: string;
}

export type AuditLogCategory =
  | "all"
  | "server"
  | "channel"
  | "thread"
  | "role"
  | "member"
  | "resource"
  | "invite"
  | "event";

export interface AuditLogItem {
  id: string;
  server_id: string;
  actor_id: string | null;
  actor_username: string | null;
  actor_display_name: string;
  actor_avatar_url: string | null;
  action_type: string;
  target_type: string;
  target_id: string | null;
  target_name: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogsResponse {
  logs: AuditLogItem[];
  has_more: boolean;
  next_before: string | null;
}
