-- 023_role_menus.sql: Self-assign role menus and menu items

CREATE TABLE IF NOT EXISTS server_role_menus (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    title VARCHAR(80) NOT NULL,
    description VARCHAR(300),
    selection_mode VARCHAR(16) NOT NULL DEFAULT 'multiple'
        CHECK (selection_mode IN ('single', 'multiple')),
    position INTEGER NOT NULL DEFAULT 0,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS server_role_menu_items (
    menu_id UUID NOT NULL REFERENCES server_role_menus(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    label VARCHAR(60),
    emoji VARCHAR(64),
    description VARCHAR(120),
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (menu_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_server_role_menus_server_pos
    ON server_role_menus (server_id, position ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_server_role_menu_items_role
    ON server_role_menu_items (role_id);
