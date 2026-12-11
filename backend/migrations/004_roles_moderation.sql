-- 004_roles_moderation.sql: Discord-style Roles, Channel Permission Overwrites, Server Bans, and Member Moderation

CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name VARCHAR(64) NOT NULL,
    color VARCHAR(16),
    permissions BIGINT NOT NULL DEFAULT 0,
    position INT NOT NULL DEFAULT 0,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_roles_server_id ON roles (server_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_server_default
    ON roles (server_id)
    WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS member_roles (
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_member_roles_server_user
    ON member_roles (server_id, user_id);
CREATE INDEX IF NOT EXISTS idx_member_roles_role_id
    ON member_roles (role_id);

CREATE TABLE IF NOT EXISTS channel_permission_overwrites (
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    allow_bits BIGINT NOT NULL DEFAULT 0,
    deny_bits BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_overwrites_channel_id
    ON channel_permission_overwrites (channel_id);

CREATE TABLE IF NOT EXISTS server_bans (
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    banned_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (server_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_server_bans_server_id ON server_bans (server_id);

ALTER TABLE server_members
    ADD COLUMN IF NOT EXISTS timeout_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS server_muted BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS server_deafened BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill default @everyone role (VIEW_CHANNEL | SEND_MESSAGES | ATTACH_FILES | CONNECT_VOICE | SPEAK_VOICE = 7936)
INSERT INTO roles (server_id, name, color, permissions, position, is_default)
SELECT s.id, '@everyone', NULL, 7936, 0, TRUE
FROM servers s
WHERE NOT EXISTS (
    SELECT 1 FROM roles r WHERE r.server_id = s.id AND r.is_default = TRUE
);
