-- 019_group_dms.sql: Group DMs (2..=10 members) with 100% 1-1 DM backward compatibility

ALTER TABLE dm_channels
    ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS name VARCHAR(64),
    ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS icon_url TEXT;

ALTER TABLE dm_channels
    ALTER COLUMN user_low_id DROP NOT NULL,
    ALTER COLUMN user_high_id DROP NOT NULL;

DO $$
DECLARE
    legacy_chk RECORD;
BEGIN
    FOR legacy_chk IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'dm_channels'::regclass
          AND contype = 'c'
          AND conname <> 'chk_dm_channels_kind_users'
    LOOP
        EXECUTE format('ALTER TABLE dm_channels DROP CONSTRAINT %I', legacy_chk.conname);
    END LOOP;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'dm_channels'::regclass
          AND conname = 'chk_dm_channels_kind_users'
    ) THEN
        ALTER TABLE dm_channels
            ADD CONSTRAINT chk_dm_channels_kind_users
            CHECK (
                (
                    is_group = FALSE
                    AND user_low_id IS NOT NULL
                    AND user_high_id IS NOT NULL
                    AND user_low_id < user_high_id
                )
                OR (
                    is_group = TRUE
                    AND user_low_id IS NULL
                    AND user_high_id IS NULL
                )
            );
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS dm_channel_members (
    dm_channel_id UUID NOT NULL REFERENCES dm_channels(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (dm_channel_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_dm_channel_members_user_id
    ON dm_channel_members (user_id);

-- Backfill existing 1-1 DM channels so unified membership queries work across 1-1 and Group DMs
INSERT INTO dm_channel_members (dm_channel_id, user_id, joined_at)
SELECT id, user_low_id, created_at
FROM dm_channels
WHERE is_group = FALSE AND user_low_id IS NOT NULL
UNION ALL
SELECT id, user_high_id, created_at
FROM dm_channels
WHERE is_group = FALSE AND user_high_id IS NOT NULL
ON CONFLICT (dm_channel_id, user_id) DO NOTHING;
