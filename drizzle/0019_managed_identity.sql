ALTER TABLE "users" ADD COLUMN "managed_identity" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "users_managed_identity_idx" ON "users" ("managed_identity");
