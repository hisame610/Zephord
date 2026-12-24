-- 014_security_and_indexes.sql: Orphaned notification cleanup, FK cascade on notifications.message_id, and case-insensitive user indexes

DELETE FROM notifications
WHERE message_id IS NOT NULL
  AND message_id NOT IN (SELECT id FROM messages);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'notifications'::regclass
          AND contype = 'f'
          AND (
              conname = 'fk_notifications_message_id'
              OR confrelid = 'messages'::regclass
          )
    ) THEN
        ALTER TABLE notifications
            ADD CONSTRAINT fk_notifications_message_id
            FOREIGN KEY (message_id)
            REFERENCES messages(id)
            ON DELETE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_notifications_message_id
    ON notifications (message_id);

CREATE INDEX IF NOT EXISTS idx_users_lower_email
    ON users (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_users_lower_username
    ON users (LOWER(username));
