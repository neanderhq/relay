CREATE INDEX recovery_tokens_user_created_idx ON recovery_tokens (user_id, created_at);
--> statement-breakpoint
CREATE INDEX delivery_jobs_public_reset_schedule_idx ON delivery_jobs (kind, next_at)
  WHERE event_key LIKE 'password-reset:%';
