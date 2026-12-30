-- 020_custom_emojis.sql: Upgrade server_emojis with storage_path, animated column, case-insensitive unique name index, ASC ordering index, and verify reaction emoji column widths

CREATE TABLE IF NOT EXISTS server_emojis (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name VARCHAR(32) NOT NULL,
    image_url TEXT NOT NULL,
    storage_path TEXT,
    animated BOOLEAN NOT NULL DEFAULT FALSE,
    uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing table created by 010_server_emojis.sql safely
ALTER TABLE server_emojis
    ADD COLUMN IF NOT EXISTS storage_path TEXT;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'server_emojis'
          AND column_name = 'is_animated'
    ) AND NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'server_emojis'
          AND column_name = 'animated'
    ) THEN
        ALTER TABLE server_emojis RENAME COLUMN is_animated TO animated;
    END IF;
END $$;

ALTER TABLE server_emojis
    ADD COLUMN IF NOT EXISTS animated BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill storage_path for legacy rows whose image_url points to project Supabase Storage
UPDATE server_emojis
SET storage_path = SUBSTRING(
    SPLIT_PART(image_url, '?', 1)
    FROM '/storage/v1/object/public/[^/]+/(.+)$'
)
WHERE storage_path IS NULL
  AND image_url LIKE '%/storage/v1/object/public/%';

-- Drop legacy case-sensitive constraint from 010_server_emojis.sql in favor of case-insensitive unique index
ALTER TABLE server_emojis
    DROP CONSTRAINT IF EXISTS server_emojis_server_id_name_key;

-- Disambiguate any pre-existing case-insensitive duplicates before building the unique index
WITH ranked AS (
    SELECT
        id,
        ROW_NUMBER() OVER (
            PARTITION BY server_id, LOWER(name)
            ORDER BY created_at ASC, id ASC
        ) AS rn
    FROM server_emojis
)
UPDATE server_emojis se
SET name = LEFT(se.name, 25) || '_' || SUBSTR(REPLACE(se.id::text, '-', ''), 1, 6)
FROM ranked r
WHERE se.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_server_emojis_server_lower_name
    ON server_emojis (server_id, LOWER(name));

-- Replace legacy DESC index from 010_server_emojis.sql with ASC index matching GET /emojis ordering
DROP INDEX IF EXISTS idx_server_emojis_server_created;
CREATE INDEX IF NOT EXISTS idx_server_emojis_server_created
    ON server_emojis (server_id, created_at ASC);

-- Ensure reaction emoji columns can store ce:<uuid> (39 chars); 010 already widened to VARCHAR(128), only widen if < 64
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'message_reactions'
          AND column_name = 'emoji'
          AND character_maximum_length IS NOT NULL
          AND character_maximum_length < 64
    ) THEN
        ALTER TABLE message_reactions ALTER COLUMN emoji TYPE VARCHAR(64);
    END IF;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'dm_reactions'
          AND column_name = 'emoji'
          AND character_maximum_length IS NOT NULL
          AND character_maximum_length < 64
    ) THEN
        ALTER TABLE dm_reactions ALTER COLUMN emoji TYPE VARCHAR(64);
    END IF;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'dm_message_reactions'
          AND column_name = 'emoji'
          AND character_maximum_length IS NOT NULL
          AND character_maximum_length < 64
    ) THEN
        ALTER TABLE dm_message_reactions ALTER COLUMN emoji TYPE VARCHAR(64);
    END IF;
END $$;
