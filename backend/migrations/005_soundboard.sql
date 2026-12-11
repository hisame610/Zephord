CREATE TABLE IF NOT EXISTS server_sounds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name VARCHAR(40) NOT NULL,
    emoji VARCHAR(16) NOT NULL DEFAULT '🔊',
    audio_url TEXT NOT NULL,
    uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_server_sounds_server_id
    ON server_sounds (server_id, created_at ASC);
