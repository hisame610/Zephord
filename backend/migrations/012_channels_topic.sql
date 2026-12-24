-- 012_channels_topic.sql: Add optional topic column to channels

ALTER TABLE channels
    ADD COLUMN IF NOT EXISTS topic TEXT;
