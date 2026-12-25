-- 016_dm_pins_and_call_logs.sql: DM 1-1 message pins and call history log cards

ALTER TABLE dm_messages
    ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS pinned_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS message_type VARCHAR(32) NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS call_metadata JSONB;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'dm_messages'::regclass
          AND conname = 'chk_dm_messages_message_type'
    ) THEN
        ALTER TABLE dm_messages
            ADD CONSTRAINT chk_dm_messages_message_type
            CHECK (message_type IN ('default', 'call'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dm_messages_pinned
    ON dm_messages (dm_channel_id, pinned_at DESC)
    WHERE pinned_at IS NOT NULL;
