CREATE TABLE IF NOT EXISTS "diagnosis_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"dlq_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output" jsonb,
	"error_code" text,
	"error_message" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "job_executions" ADD COLUMN "error_signature" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "current_execution_id" uuid;--> statement-breakpoint
-- Edited by hand: hash the existing keys in place, so keys already in use keep working.
ALTER TABLE "projects" ADD COLUMN "api_key_hash" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "api_key_prefix" text;--> statement-breakpoint
UPDATE "projects" SET
	"api_key_hash" = encode(sha256(convert_to("api_key", 'UTF8')), 'hex'),
	"api_key_prefix" = left("api_key", 7);--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "api_key_hash" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "api_key_prefix" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "workers" ADD COLUMN "stopped_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "diagnosis_runs" ADD CONSTRAINT "diagnosis_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "diagnosis_runs" ADD CONSTRAINT "diagnosis_runs_dlq_id_dead_letter_queue_id_fk" FOREIGN KEY ("dlq_id") REFERENCES "public"."dead_letter_queue"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "diagnosis_runs" ADD CONSTRAINT "diagnosis_runs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "diagnosis_runs" ADD CONSTRAINT "diagnosis_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "diagnosis_dlq_created_idx" ON "diagnosis_runs" USING btree ("dlq_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "diagnosis_one_running_uniq" ON "diagnosis_runs" USING btree ("dlq_id") WHERE status = 'running';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "executions_signature_idx" ON "job_executions" USING btree ("error_signature","completed_at");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_api_key_hash_unique" UNIQUE("api_key_hash");