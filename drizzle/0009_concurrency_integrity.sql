DROP INDEX IF EXISTS "tickets_company_updated_idx";--> statement-breakpoint
CREATE INDEX "tickets_company_updated_idx" ON "tickets" ("company_id","updated_at");--> statement-breakpoint
DROP INDEX IF EXISTS "catalog_requests_company_updated_idx";--> statement-breakpoint
CREATE INDEX "catalog_requests_company_updated_idx" ON "catalog_requests" ("company_id","updated_at");--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_requests" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE "ticket_attachments" SET "storage_key" = 'legacy/' || "id";--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_attachments_storage_key_idx" ON "ticket_attachments" ("storage_key");
