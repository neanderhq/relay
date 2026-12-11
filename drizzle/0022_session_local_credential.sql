ALTER TABLE "sessions" ADD COLUMN "local_credential" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "legacy_managed_session" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE "sessions" SET "local_credential" = ("users"."managed_identity" IS NULL),
  "legacy_managed_session" = ("users"."managed_identity" IS NOT NULL)
FROM "users"
WHERE "users"."id" = "sessions"."user_id"
  AND "sessions"."provider_authenticated_at" IS NULL;
