-- 018_server_admin_enhancements.sql: Per-server nicknames and text channel slowmode

ALTER TABLE server_members
    ADD COLUMN IF NOT EXISTS nickname VARCHAR(32);

ALTER TABLE channels
    ADD COLUMN IF NOT EXISTS slowmode_seconds INTEGER NOT NULL DEFAULT 0
    CHECK (slowmode_seconds >= 0 AND slowmode_seconds <= 21600);
