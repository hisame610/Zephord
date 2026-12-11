use axum::extract::ws::Message;
use dashmap::DashMap;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::models::sound::ServerSound;
use crate::ws::protocol::{ServerWsEvent, VoiceParticipantState};

#[derive(Default)]
pub struct WsHub {
    connections: DashMap<Uuid, HashMap<Uuid, mpsc::UnboundedSender<Message>>>,
    voice_states: DashMap<Uuid, VoiceParticipantState>,
    sound_cooldowns: DashMap<Uuid, Instant>,
    sound_cache: DashMap<Uuid, ServerSound>,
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

    pub fn register(&self, user_id: Uuid) -> (Uuid, mpsc::UnboundedReceiver<Message>) {
        let conn_id = Uuid::new_v4();
        let (tx, rx) = mpsc::unbounded_channel();
        self.connections
            .entry(user_id)
            .or_default()
            .insert(conn_id, tx);
        (conn_id, rx)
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
        self.sound_cooldowns.insert(user_id, now);
        true
    }

    pub fn cache_sound(&self, sound: &ServerSound) {
        self.sound_cache.insert(sound.id, sound.clone());
    }

    pub fn cache_sounds(&self, sounds: &[ServerSound]) {
        for sound in sounds {
            self.sound_cache.insert(sound.id, sound.clone());
        }
    }

    pub fn get_cached_sound(&self, sound_id: Uuid, server_id: Uuid) -> Option<ServerSound> {
        self.sound_cache
            .get(&sound_id)
            .filter(|entry| entry.value().server_id == server_id)
            .map(|entry| entry.value().clone())
    }

    pub fn remove_cached_sound(&self, sound_id: Uuid) {
        self.sound_cache.remove(&sound_id);
    }

    pub fn get_voice_states_for_servers(&self, server_ids: &[Uuid]) -> Vec<VoiceParticipantState> {
        if server_ids.is_empty() {
            return Vec::new();
        }
        let server_set: HashSet<Uuid> = server_ids.iter().copied().collect();
        self.voice_states
            .iter()
            .filter(|entry| server_set.contains(&entry.value().server_id))
            .map(|entry| entry.value().clone())
            .collect()
    }

    pub fn is_user_online(&self, user_id: Uuid) -> bool {
        self.connections.contains_key(&user_id)
    }

    pub fn send_to_user(&self, user_id: Uuid, event: &ServerWsEvent) {
        let Ok(payload) = serde_json::to_string(event) else {
            tracing::error!("Failed to serialize WebSocket event for user");
            return;
        };

        if let Some(user_conns) = self.connections.get(&user_id) {
            for tx in user_conns.values() {
                let _ = tx.send(Message::Text(payload.clone().into()));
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
                let _ = tx.send(Message::Text(payload.into()));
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
                    let _ = tx.send(Message::Text(payload.clone().into()));
                }
            }
        }
    }
}
