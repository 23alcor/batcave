ALTER TABLE tasks ADD COLUMN duration_minutes INTEGER CHECK (duration_minutes IS NULL OR (duration_minutes BETWEEN 1 AND 1440 AND duration_minutes = CAST(duration_minutes AS INTEGER)));
