ALTER TABLE "projects" DROP CONSTRAINT "projects_api_key_unique";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN IF EXISTS "api_key";