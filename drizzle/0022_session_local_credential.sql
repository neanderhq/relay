ALTER TABLE "sessions" ADD COLUMN "local_credential" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE "sessions" SET "local_credential" = true
FROM "users"
WHERE "users"."id" = "sessions"."user_id"
  AND "users"."managed_identity" IS NULL
  AND "sessions"."provider_authenticated_at" IS NULL;
