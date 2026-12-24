use axum::extract::ws::Message;
use dashmap::DashMap;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::models::sound::ServerSound;
use crate::ws::protocol::{ServerWsEvent, VoiceParticipantState};

const WS_CHANNEL_CAPACITY: usize = 256;
pub const MAX_WS_CONNECTIONS_PER_USER: usize = 5;
const MAX_SOUND_CACHE: usize = 500;
const MAX_SOUND_COOLDOWNS: usize = 2_000;
const SOUND_COOLDOWN_EVICT_AGE: Duration = Duration::from_secs(60);
const SOUND_CACHE_EVICT_AGE: Duration = Duration::from_secs(30 * 60);

#[derive(Clone)]
struct CachedSound {
    sound: ServerSound,
    last_used: Instant,
}

#[derive(Default)]
pub struct WsHub {
    connections: DashMap<Uuid, HashMap<Uuid, mpsc::Sender<Message>>>,
    voice_states: DashMap<Uuid, VoiceParticipantState>,
    sound_cooldowns: DashMap<Uuid, Instant>,
    sound_cache: DashMap<Uuid, CachedSound>,
}

impl WsHub {
    pub fn new() -> Self {
        Self {
            connections: DashMap::new(),
            voice_states: DashMap::new(),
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

    pub fn update_voice_flags(
        &self,
        user_id: Uuid,
        muted: bool,
        deafened: bool,
    ) -> Option<VoiceParticipantState> {
        if let Some(mut entry) = self.voice_states.get_mut(&user_id) {
            entry.muted = muted;
            entry.deafened = deafened;
            Some(entry.clone())
        } else {
            None
        }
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
