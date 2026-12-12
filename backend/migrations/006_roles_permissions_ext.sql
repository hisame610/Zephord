-- 006_roles_permissions_ext.sql: Role hoist, default gray color, and separated Text/Voice permission bitmask backfill

ALTER TABLE roles
    ADD COLUMN IF NOT EXISTS hoist BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE roles
    ALTER COLUMN color SET DEFAULT '#99AAB5';

-- Backfill new default @everyone permissions:
-- CREATE_INVITE (1<<15 = 32768)
-- | ADD_REACTIONS (1<<17 = 131072)
-- | READ_MESSAGE_HISTORY (1<<18 = 262144)
-- | MENTION_EVERYONE (1<<19 = 524288)
-- | STREAM_VIDEO (1<<20 = 1048576)
-- | USE_SOUNDBOARD (1<<21 = 2097152)
-- = 4030464
UPDATE roles
SET permissions = permissions | 4030464
WHERE is_default = TRUE;

-- Backfill DEAFEN_MEMBERS (1<<22 = 4194304) for roles that already had MUTE_MEMBERS (1<<13 = 8192)
UPDATE roles
SET permissions = permissions | 4194304
WHERE (permissions & 8192) <> 0;

-- Backfill MANAGE_SOUNDBOARD (1<<16 = 65536) for roles that already had MANAGE_SERVER (1<<1 = 2)
UPDATE roles
SET permissions = permissions | 65536
WHERE (permissions & 2) <> 0;
