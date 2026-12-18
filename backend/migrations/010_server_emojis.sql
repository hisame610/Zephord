-- 010_server_emojis.sql: Custom Server Emojis & Widen Reaction Emoji Columns

CREATE TABLE IF NOT EXISTS server_emojis (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name VARCHAR(32) NOT NULL,
    image_url TEXT NOT NULL,
    is_animated BOOLEAN NOT NULL DEFAULT FALSE,
    uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(server_id, name)
);

CREATE INDEX IF NOT EXISTS idx_server_emojis_server_created
    ON server_emojis (server_id, created_at DESC);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'message_reactions'
          AND column_name = 'emoji'
    ) THEN
        ALTER TABLE message_reactions ALTER COLUMN emoji TYPE VARCHAR(128);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'reactions'
          AND column_name = 'emoji'
    ) THEN
        ALTER TABLE reactions ALTER COLUMN emoji TYPE VARCHAR(128);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'dm_reactions'
          AND column_name = 'emoji'
    ) THEN
        ALTER TABLE dm_reactions ALTER COLUMN emoji TYPE VARCHAR(128);
    END IF;
END $$;
