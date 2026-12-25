-- Live captures: a capture hook sends the same conversation again each time it grows.
-- capture_id ties every send to one transcript; revision counts the sends that changed it, so a notes bridge
-- can update a note it already filed; quiet_until holds the summary until the conversation has gone quiet.
ALTER TABLE transcripts ADD COLUMN capture_id TEXT;
ALTER TABLE transcripts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE transcripts ADD COLUMN quiet_until TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS transcripts_capture ON transcripts (capture_id) WHERE capture_id IS NOT NULL;
