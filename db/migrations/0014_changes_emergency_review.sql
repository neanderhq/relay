ALTER TYPE change_status ADD VALUE IF NOT EXISTS 'rolled_back';
ALTER TABLE changes ADD COLUMN emergency_reviewed_at timestamp with time zone;
