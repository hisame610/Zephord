use axum::extract::ws::Message;
use chrono::Utc;
use dashmap::DashMap;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::models::{sound::ServerSound, user::UserActivity};
use crate::ws::protocol::{ServerWsEvent, VoiceParticipantState};

const WS_CHANNEL_CAPACITY: usize = 256;
pub const MAX_WS_CONNECTIONS_PER_USER: usize = 5;
const MAX_SOUND_CACHE: usize = 500;
const MAX_SOUND_COOLDOWNS: usize = 2_000;
const MAX_ACTIVITY_COOLDOWNS: usize = 2_000;
const SOUND_COOLDOWN_EVICT_AGE: Duration = Duration::from_secs(60);
const ACTIVITY_COOLDOWN_EVICT_AGE: Duration = Duration::from_secs(60);
const SOUND_CACHE_EVICT_AGE: Duration = Duration::from_secs(30 * 60);
const ACTIVITY_COOLDOWN_WINDOW: Duration = Duration::from_millis(1500);
const ACTIVITY_MAX_UPDATES_PER_WINDOW: u8 = 2;

#[derive(Clone)]
struct CachedSound {
    sound: ServerSound,
    last_used: Instant,
}

#[derive(Clone, Copy)]
struct ActivityRateWindow {
    window_started: Instant,
    count: u8,
}

#[derive(Default)]
pub struct WsHub {
    connections: DashMap<Uuid, HashMap<Uuid, mpsc::Sender<Message>>>,
    voice_states: DashMap<Uuid, VoiceParticipantState>,
    activities: DashMap<Uuid, UserActivity>,
    activity_cooldowns: DashMap<Uuid, ActivityRateWindow>,
    sound_cooldowns: DashMap<Uuid, Instant>,
    sound_cache: DashMap<Uuid, CachedSound>,
}

impl WsHub {
    pub fn new() -> Self {
        Self {
            connections: DashMap::new(),
            voice_states: DashMap::new(),
            activities: DashMap::new(),
            activity_cooldowns: DashMap::new(),
            sound_cooldowns: DashMap::new(),
            sound_cache: DashMap::new(),
        }
    }

    pub fn connection_count(&self, user_id: Uuid) -> usize {
        self.connections
            .get(&user_id)
            .map_or(0, |conns| conns.len())
    }

    pub fn try_register(
        &self,
        user_id: Uuid,
        max_connections_per_user: usize,
    ) -> Option<(Uuid, mpsc::Receiver<Message>)> {
        let mut entry = self.connections.entry(user_id).or_default();
        if entry.len() >= max_connections_per_user {
            return None;
        }
        let conn_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel(WS_CHANNEL_CAPACITY);
        entry.insert(conn_id, tx);
        Some((conn_id, rx))
    }

    pub fn disconnect_user(&self, user_id: Uuid) {
        self.connections.remove(&user_id);
        self.activities.remove(&user_id);
        self.activity_cooldowns.remove(&user_id);
    }

    pub fn set_activity(&self, user_id: Uuid, name: String) -> (UserActivity, bool) {
        match self.activities.entry(user_id) {
            dashmap::mapref::entry::Entry::Occupied(mut entry) => {
                if entry.get().name == name {
                    (entry.get().clone(), false)
                } else {
                    let next = UserActivity {
                        name,
                        started_at: Utc::now(),
                    };
                    entry.insert(next.clone());
                    (next, true)
                }
            }
            dashmap::mapref::entry::Entry::Vacant(entry) => {
                let next = UserActivity {
                    name,
                    started_at: Utc::now(),
                };
                entry.insert(next.clone());
                (next, true)
            }
        }
    }

    pub fn clear_activity(&self, user_id: Uuid) -> bool {
        let had = self.activities.remove(&user_id).is_some();
        if !self.is_user_online(user_id) {
            self.activity_cooldowns.remove(&user_id);
        }
        had
    }

    pub fn get_activity(&self, user_id: Uuid) -> Option<UserActivity> {
        self.activities.get(&user_id).map(|e| e.value().clone())
    }

    pub fn get_visible_activity(
        &self,
        user_id: Uuid,
        effective_status: &str,
    ) -> Option<UserActivity> {
        if effective_status == "offline" || !self.is_user_online(user_id) {
            return None;
        }
        self.get_activity(user_id)
    }

    pub fn check_and_record_activity_cooldown(
        &self,
        user_id: Uuid,
        allow_burst_clear: bool,
    ) -> bool {
        let now = Instant::now();
        if let Some(mut entry) = self.activity_cooldowns.get_mut(&user_id) {
            if now.duration_since(entry.window_started) >= ACTIVITY_COOLDOWN_WINDOW {
                entry.window_started = now;
                entry.count = 1;
                return true;
            }
            if entry.count < ACTIVITY_MAX_UPDATES_PER_WINDOW {
                entry.count += 1;
                return true;
            }
            if allow_burst_clear {
                entry.count = entry.count.saturating_add(1);
                return true;
            }
            return false;
        }

        if self.activity_cooldowns.len() >= MAX_ACTIVITY_COOLDOWNS {
            self.activity_cooldowns.retain(|_, win| {
                now.duration_since(win.window_started) < ACTIVITY_COOLDOWN_EVICT_AGE
            });
            if self.activity_cooldowns.len() >= MAX_ACTIVITY_COOLDOWNS {
                if let Some(oldest_key) = self
                    .activity_cooldowns
                    .iter()
                    .min_by_key(|entry| entry.value().window_started)
                    .map(|entry| *entry.key())
                {
                    self.activity_cooldowns.remove(&oldest_key);
                }
            }
        }

        self.activity_cooldowns.insert(
            user_id,
            ActivityRateWindow {
                window_started: now,
                count: 1,
            },
        );
        true
    }

    pub fn unregister(&self, user_id: Uuid, conn_id: Uuid) {
        let should_remove_user = if let Some(mut user_conns) = self.connections.get_mut(&user_id) {
            user_conns.remove(&conn_id);
            user_conns.is_empty()
        } else {
            false
        };

        if should_remove_user {
            self.connections.remove_if(&user_id, |_, conns| conns.is_empty());
        }
    }

    pub fn set_voice_state(&self, state: VoiceParticipantState) -> Option<VoiceParticipantState> {
        self.voice_states.insert(state.user_id, state)
    }

    pub fn remove_voice_state(&self, user_id: Uuid) -> Option<VoiceParticipantState> {
        self.voice_states.remove(&user_id).map(|(_, state)| state)
    }

    pub fn remove_voice_state_if_server(
        &self,
        user_id: Uuid,
        server_id: Uuid,
    ) -> Option<VoiceParticipantState> {
        self.voice_states
            .remove_if(&user_id, |_, state| state.server_id == server_id)
            .map(|(_, state)| state)
    }

    pub fn remove_channel_voice_states(
        &self,
        server_id: Uuid,
        channel_id: Uuid,
    ) -> Vec<VoiceParticipantState> {
        let target_users: Vec<Uuid> = self
            .voice_states
            .iter()
            .filter(|entry| {
                let st = entry.value();
                st.server_id == server_id && st.channel_id == channel_id
            })
            .map(|entry| *entry.key())
            .collect();

        let mut removed = Vec::with_capacity(target_users.len());
        for uid in target_users {
            if let Some((_, st)) = self.voice_states.remove_if(&uid, |_, state| {
                state.server_id == server_id && state.channel_id == channel_id
            }) {
                removed.push(st);
            }
        }
        removed
    }

    pub fn remove_server_state(&self, server_id: Uuid) -> Vec<VoiceParticipantState> {
        let target_users: Vec<Uuid> = self
            .voice_states
            .iter()
            .filter(|entry| entry.value().server_id == server_id)
            .map(|entry| *entry.key())
            .collect();

        let mut removed = Vec::with_capacity(target_users.len());
        for uid in target_users {
            if let Some((_, st)) = self
                .voice_states
                .remove_if(&uid, |_, state| state.server_id == server_id)
            {
                removed.push(st);
            }
        }

        self.sound_cache
            .retain(|_, entry| entry.sound.server_id != server_id);

        removed
    }

    pub fn apply_voice_moderation(
        &self,
        server_id: Uuid,
        user_id: Uuid,
        server_muted: bool,
        server_deafened: bool,
        move_to_channel_id: Option<Uuid>,
    ) -> Option<VoiceParticipantState> {
        if let Some(mut entry) = self.voice_states.get_mut(&user_id) {
            if entry.server_id != server_id {
                return None;
            }
            entry.muted = server_muted || server_deafened;
            entry.deafened = server_deafened;
            entry.server_muted = server_muted || server_deafened;
            if let Some(target_channel_id) = move_to_channel_id {
                entry.channel_id = target_channel_id;
            }
            Some(entry.clone())
        } else {
            None
        }
    }

    pub fn remove_voice_state_on_disconnect(
        &self,
        user_id: Uuid,
        conn_id: Uuid,
    ) -> Option<VoiceParticipantState> {
        self.voice_states
            .remove_if(&user_id, |_, state| {
                state.conn_id == conn_id || !self.connections.contains_key(&user_id)
            })
            .map(|(_, state)| state)
    }

    pub fn update_voice_speaker_flags(
        &self,
        user_id: Uuid,
        muted: bool,
        deafened: bool,
        can_speak: bool,
        server_muted: bool,
    ) -> Option<VoiceParticipantState> {
        if let Some(mut entry) = self.voice_states.get_mut(&user_id) {
            entry.muted = muted;
            entry.deafened = deafened;
            entry.can_speak = can_speak;
            entry.server_muted = server_muted;
            Some(entry.clone())
        } else {
            None
        }
    }

    pub fn update_voice_profile(
        &self,
        user_id: Uuid,
        display_name: Option<String>,
        avatar_url: Option<String>,
    ) {
        if let Some(mut entry) = self.voice_states.get_mut(&user_id) {
            entry.display_name = display_name;
            entry.avatar_url = avatar_url;
        }
    }

    pub fn get_user_voice_state(&self, user_id: Uuid) -> Option<VoiceParticipantState> {
        self.voice_states.get(&user_id).map(|e| e.value().clone())
    }

    pub fn get_voice_channel_members(&self, server_id: Uuid, channel_id: Uuid) -> Vec<Uuid> {
        self.voice_states
            .iter()
            .filter(|entry| {
                let st = entry.value();
                st.server_id == server_id && st.channel_id == channel_id
            })
            .map(|entry| *entry.key())
            .collect()
    }

    pub fn check_and_record_sound_cooldown(&self, user_id: Uuid, cooldown: Duration) -> bool {
        let now = Instant::now();
        if let Some(last) = self.sound_cooldowns.get(&user_id) {
            if now.duration_since(*last.value()) < cooldown {
                return false;
            }
        }
        if !self.sound_cooldowns.contains_key(&user_id)
            && self.sound_cooldowns.len() >= MAX_SOUND_COOLDOWNS
        {
            self.sound_cooldowns
                .retain(|_, ts| now.duration_since(*ts) < SOUND_COOLDOWN_EVICT_AGE);
            if self.sound_cooldowns.len() >= MAX_SOUND_COOLDOWNS {
                if let Some(oldest_key) = self
                    .sound_cooldowns
                    .iter()
                    .min_by_key(|entry| *entry.value())
                    .map(|entry| *entry.key())
                {
                    self.sound_cooldowns.remove(&oldest_key);
                }
            }
        }
        self.sound_cooldowns.insert(user_id, now);
        true
    }

    fn evict_sound_cache_if_needed(&self, now: Instant) {
        if self.sound_cache.len() < MAX_SOUND_CACHE {
            return;
        }
        self.sound_cache
            .retain(|_, entry| now.duration_since(entry.last_used) < SOUND_CACHE_EVICT_AGE);
        while self.sound_cache.len() >= MAX_SOUND_CACHE {
            let Some(oldest_key) = self
                .sound_cache
                .iter()
                .min_by_key(|entry| entry.value().last_used)
                .map(|entry| *entry.key())
            else {
                break;
            };
            self.sound_cache.remove(&oldest_key);
        }
    }

    pub fn cache_sound(&self, sound: &ServerSound) {
        let now = Instant::now();
        if !self.sound_cache.contains_key(&sound.id) {
            self.evict_sound_cache_if_needed(now);
        }
        self.sound_cache.insert(
            sound.id,
            CachedSound {
                sound: sound.clone(),
                last_used: now,
            },
        );
    }

    pub fn cache_sounds(&self, sounds: &[ServerSound]) {
        for sound in sounds {
            self.cache_sound(sound);
        }
    }

    pub fn get_cached_sound(&self, sound_id: Uuid, server_id: Uuid) -> Option<ServerSound> {
        let mut entry = self.sound_cache.get_mut(&sound_id)?;
        if entry.sound.server_id != server_id {
            return None;
        }
        entry.last_used = Instant::now();
        Some(entry.sound.clone())
    }

    pub fn remove_cached_sound(&self, sound_id: Uuid) {
        self.sound_cache.remove(&sound_id);
    }

    pub fn get_voice_states_for_channels(
        &self,
        channel_ids: &HashSet<Uuid>,
    ) -> Vec<VoiceParticipantState> {
        if channel_ids.is_empty() {
            return Vec::new();
        }
        self.voice_states
            .iter()
            .filter(|entry| channel_ids.contains(&entry.value().channel_id))
            .map(|entry| entry.value().clone())
            .collect()
    }

    pub fn is_user_online(&self, user_id: Uuid) -> bool {
        self.connections.contains_key(&user_id)
    }

    fn try_send_message(tx: &mpsc::Sender<Message>, msg: Message, user_id: Uuid) {
        if let Err(mpsc::error::TrySendError::Full(_)) = tx.try_send(msg) {
            tracing::debug!(user_id = %user_id, "Dropping WS message for slow-reader connection");
        }
    }

    pub fn send_to_user(&self, user_id: Uuid, event: &ServerWsEvent) {
        let Ok(payload) = serde_json::to_string(event) else {
            tracing::error!("Failed to serialize WebSocket event for user");
            return;
        };

        if let Some(user_conns) = self.connections.get(&user_id) {
            for tx in user_conns.values() {
                Self::try_send_message(tx, Message::Text(payload.clone().into()), user_id);
            }
        }
    }

    pub fn send_to_connection(&self, user_id: Uuid, conn_id: Uuid, event: &ServerWsEvent) {
        let Ok(payload) = serde_json::to_string(event) else {
            tracing::error!("Failed to serialize WebSocket event for single connection");
            return;
        };

        if let Some(user_conns) = self.connections.get(&user_id) {
            if let Some(tx) = user_conns.get(&conn_id) {
                Self::try_send_message(tx, Message::Text(payload.into()), user_id);
            }
        }
    }

    pub fn broadcast_to_users(&self, user_ids: &[Uuid], event: &ServerWsEvent) {
        let Ok(payload) = serde_json::to_string(event) else {
            tracing::error!("Failed to serialize WebSocket broadcast event");
            return;
        };

        for user_id in user_ids {
            if let Some(user_conns) = self.connections.get(user_id) {
                for tx in user_conns.values() {
                    Self::try_send_message(tx, Message::Text(payload.clone().into()), *user_id);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration as ChronoDuration;

    #[test]
    fn set_activity_preserves_started_at_on_same_name_and_updates_on_change() {
        let hub = WsHub::new();
        let user_id = Uuid::new_v4();

        let (first, changed) = hub.set_activity(user_id, "Liên Minh Huyền Thoại".to_string());
        assert!(changed);
        assert_eq!(first.name, "Liên Minh Huyền Thoại");

        // Rewind stored timestamp slightly so any accidental overwrite would be observable
        let earlier = first.started_at - ChronoDuration::seconds(10);
        hub.activities.get_mut(&user_id).unwrap().started_at = earlier;

        let (dup, dup_changed) = hub.set_activity(user_id, "Liên Minh Huyền Thoại".to_string());
        assert!(!dup_changed);
        assert_eq!(dup.name, "Liên Minh Huyền Thoại");
        assert_eq!(dup.started_at, earlier);

        let (switched, switch_changed) = hub.set_activity(user_id, "Valorant".to_string());
        assert!(switch_changed);
        assert_eq!(switched.name, "Valorant");
        assert!(switched.started_at > earlier);
    }

    #[test]
    fn get_visible_activity_hides_when_offline_or_ws_disconnected() {
        let hub = WsHub::new();
        let user_id = Uuid::new_v4();
        hub.set_activity(user_id, "Black Myth: Wukong".to_string());

        // Not connected on WS -> hidden even if status string is "online"
        assert!(hub.get_visible_activity(user_id, "online").is_none());

        let (conn_id, _rx) = hub
            .try_register(user_id, MAX_WS_CONNECTIONS_PER_USER)
            .expect("register ws connection");

        assert_eq!(
            hub.get_visible_activity(user_id, "online")
                .as_ref()
                .map(|a| a.name.as_str()),
            Some("Black Myth: Wukong")
        );
        assert_eq!(
            hub.get_visible_activity(user_id, "dnd")
                .as_ref()
                .map(|a| a.name.as_str()),
            Some("Black Myth: Wukong")
        );
        assert!(hub.get_visible_activity(user_id, "offline").is_none());

        hub.unregister(user_id, conn_id);
        assert!(!hub.is_user_online(user_id));
        assert!(hub.get_visible_activity(user_id, "online").is_none());
    }

    #[test]
    fn clear_activity_and_disconnect_user_remove_ram_entries() {
        let hub = WsHub::new();
        let user_a = Uuid::new_v4();
        let user_b = Uuid::new_v4();

        let _reg_a = hub.try_register(user_a, MAX_WS_CONNECTIONS_PER_USER);
        let _reg_b = hub.try_register(user_b, MAX_WS_CONNECTIONS_PER_USER);

        hub.set_activity(user_a, "Counter-Strike 2".to_string());
        assert!(hub.clear_activity(user_a));
        assert!(!hub.clear_activity(user_a));
        assert!(hub.get_activity(user_a).is_none());

        hub.set_activity(user_b, "Elden Ring".to_string());
        let _ = hub.check_and_record_activity_cooldown(user_b, false);
        hub.disconnect_user(user_b);
        assert!(!hub.is_user_online(user_b));
        assert!(hub.get_activity(user_b).is_none());
        assert!(!hub.activity_cooldowns.contains_key(&user_b));
    }

    #[test]
    fn activity_cooldown_throttles_rapid_sets_but_never_blocks_clear() {
        let hub = WsHub::new();
        let user_id = Uuid::new_v4();

        assert!(hub.check_and_record_activity_cooldown(user_id, false));
        assert!(hub.check_and_record_activity_cooldown(user_id, false));
        assert!(!hub.check_and_record_activity_cooldown(user_id, false));
        // Clearing on game exit is always permitted even inside a full window
        assert!(hub.check_and_record_activity_cooldown(user_id, true));
    }
}
