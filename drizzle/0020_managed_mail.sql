CREATE TABLE "managed_mail_receipts" (
  "receipt_id" text PRIMARY KEY NOT NULL,
  "result" text NOT NULL,
  "processed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "managed_mail_inbox" (
  "address" text PRIMARY KEY NOT NULL,
  "cursor" text
);--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD COLUMN "managed_request" text;--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD COLUMN "managed_receipt_seen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD COLUMN "managed_claim" uuid;--> statement-breakpoint
CREATE INDEX "delivery_jobs_provider_id_idx" ON "delivery_jobs" ("company_id", "provider_id");--> statement-breakpoint
-- A pre-migration direct attempt cannot be reconciled using a new provider key.
UPDATE "delivery_jobs" AS job
SET "status" = 'uncertain',
    "last_error" = 'Historical provider attempt requires reconciliation',
    "next_at" = TIMESTAMPTZ '9999-12-31T00:00:00Z'
WHERE job.status IN ('pending', 'retry', 'processing', 'failed', 'not_configured')
  AND (job.status IN ('retry', 'processing') OR job.attempts > 0 OR EXISTS (
    SELECT 1 FROM delivery_attempts AS attempt
    WHERE attempt.job_id = job.id
      AND attempt.status NOT IN ('not_configured', 'qa_blocked')
  ));
