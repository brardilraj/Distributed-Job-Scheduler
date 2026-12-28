import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  bigint,
  doublePrecision,
  jsonb,
  timestamp,
  primaryKey,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { JobStatus, LogLevel, OrgRole, WorkerStatus } from "../status";
import type { RetryStrategy } from "../retry";
import type { Diagnosis, DiagnosisRunStatus, DiagnosisStep, ResolvedEvidence } from "../diagnosis";

// ─── Users ───────────────────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique().notNull(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  globalRole: text("global_role").notNull().default("member"), // 'admin' | 'member'
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

// ─── Organizations ────────────────────────────────────────────────────────────

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").unique().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// ─── Organization Members (RBAC) ──────────────────────────────────────────────

export const orgMembers = pgTable(
  "org_members",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<OrgRole>().notNull().default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.orgId, t.userId] }),
  })
);

// ─── Projects ─────────────────────────────────────────────────────────────────

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    // Only a SHA-256 hash is stored. The key itself is shown once, on creation.
    apiKeyHash: text("api_key_hash").unique().notNull(),
    apiKeyPrefix: text("api_key_prefix").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgSlugUniq: uniqueIndex("projects_org_slug_uniq").on(t.orgId, t.slug),
  })
);

// ─── Retry Policies ───────────────────────────────────────────────────────────

export const retryPolicies = pgTable("retry_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  strategy: text("strategy").$type<RetryStrategy>().notNull().default("exponential"),
  maxAttempts: integer("max_attempts").notNull().default(3),
  initialDelayMs: bigint("initial_delay_ms", { mode: "number" }).notNull().default(1000),
  maxDelayMs: bigint("max_delay_ms", { mode: "number" }).notNull().default(60000),
  multiplier: doublePrecision("multiplier").notNull().default(2.0),
  jitter: boolean("jitter").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// ─── Queues ───────────────────────────────────────────────────────────────────

export const queues = pgTable(
  "queues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    priority: integer("priority").notNull().default(5), // 1 = highest
    concurrencyLimit: integer("concurrency_limit").notNull().default(10),
    rateLimitCount: integer("rate_limit_count"), // max jobs per window
    rateLimitWindowMs: bigint("rate_limit_window_ms", { mode: "number" }),
    paused: boolean("paused").notNull().default(false),
    retryPolicyId: uuid("retry_policy_id").references(() => retryPolicies.id),
    shardKey: text("shard_key"),
    deadLetterQueueEnabled: boolean("dlq_enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    projectNameUniq: uniqueIndex("queues_project_name_uniq").on(t.projectId, t.name),
    projectIdx: index("queues_project_idx").on(t.projectId),
  })
);

// ─── Jobs ─────────────────────────────────────────────────────────────────────

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),

    // Allowed changes are listed in JOB_TRANSITIONS (status.ts)
    status: text("status").$type<JobStatus>().notNull().default("queued"),

    // Priority (lower = higher priority)
    priority: integer("priority").notNull().default(5),

    // Retry tracking
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),

    // Scheduling
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),

    // Execution timestamps
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),

    // Worker assignment
    workerId: uuid("worker_id"),
    // Set on every claim and cleared when the claim ends. A worker may only write
    // a result while this still matches its own claim, so a worker that lost the
    // job to recovery cannot overwrite the newer run.
    currentExecutionId: uuid("current_execution_id"),

    // Cron / recurring
    cronExpression: text("cron_expression"),
    scheduledJobId: uuid("scheduled_job_id"),

    // Batch support
    batchId: uuid("batch_id"),

    // Workflow dependencies
    dependsOn: uuid("depends_on").array().default(sql`'{}'::uuid[]`),

    // Idempotency
    idempotencyKey: text("idempotency_key"),

    // Results
    result: jsonb("result"),
    errorMessage: text("error_message"),
    errorStack: text("error_stack"),

    // Timing metrics
    elapsedMs: bigint("elapsed_ms", { mode: "number" }),

    // Metadata
    tags: text("tags").array().default(sql`'{}'::text[]`),
    metadata: jsonb("metadata"),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    // THE most critical index — used by atomic claim query
    queueStatusRunAt: index("jobs_queue_status_runat_idx").on(t.queueId, t.status, t.runAt),
    statusIdx: index("jobs_status_idx").on(t.status),
    workerIdx: index("jobs_worker_idx").on(t.workerId),
    batchIdx: index("jobs_batch_idx").on(t.batchId),
    idempotencyIdx: uniqueIndex("jobs_idempotency_uniq").on(t.queueId, t.idempotencyKey),
    createdAtIdx: index("jobs_created_at_idx").on(t.createdAt),
  })
);

// ─── Job Executions ───────────────────────────────────────────────────────────

export const jobExecutions = pgTable(
  "job_executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    workerId: uuid("worker_id"),
    attemptNumber: integer("attempt_number").notNull(),
    status: text("status").$type<"running" | "completed" | "failed">().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    durationMs: bigint("duration_ms", { mode: "number" }),
    errorMessage: text("error_message"),
    errorStack: text("error_stack"),
    // Error with IDs and numbers removed, so repeated failures can be matched
    errorSignature: text("error_signature"),
    result: jsonb("result"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    jobAttemptIdx: index("executions_job_attempt_idx").on(t.jobId, t.attemptNumber),
    signatureIdx: index("executions_signature_idx").on(t.errorSignature, t.completedAt),
  })
);

// ─── Workers ──────────────────────────────────────────────────────────────────

export const workers = pgTable(
  "workers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull(),
    pid: integer("pid").notNull(),
    status: text("status").$type<WorkerStatus>().notNull().default("idle"),
    concurrency: integer("concurrency").notNull().default(5),
    currentJobs: integer("current_jobs").notNull().default(0),
    queues: text("queues").array().default(sql`'{}'::text[]`),
    lastHeartbeat: timestamp("last_heartbeat", { withTimezone: true }).defaultNow(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).defaultNow(),
    // Set on a clean shutdown. A silent worker without it has crashed.
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    metadata: jsonb("metadata"),
  },
  (t) => ({
    heartbeatIdx: index("workers_heartbeat_idx").on(t.lastHeartbeat),
    projectIdx: index("workers_project_idx").on(t.projectId),
    statusIdx: index("workers_status_idx").on(t.status),
  })
);

// ─── Worker Heartbeats (time-series) ─────────────────────────────────────────

export const workerHeartbeats = pgTable(
  "worker_heartbeats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    currentJobs: integer("current_jobs").notNull().default(0),
    memoryMb: doublePrecision("memory_mb"),
    cpuPercent: doublePrecision("cpu_percent"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    workerTimeIdx: index("heartbeats_worker_time_idx").on(t.workerId, t.recordedAt),
  })
);

// ─── Job Logs ─────────────────────────────────────────────────────────────────

export const jobLogs = pgTable(
  "job_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    executionId: uuid("execution_id").references(() => jobExecutions.id),
    level: text("level").$type<LogLevel>().notNull().default("info"),
    message: text("message").notNull(),
    metadata: jsonb("metadata"),
    loggedAt: timestamp("logged_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    jobTimeIdx: index("logs_job_time_idx").on(t.jobId, t.loggedAt),
  })
);

// ─── Dead Letter Queue ────────────────────────────────────────────────────────

export const deadLetterQueue = pgTable(
  "dead_letter_queue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    finalError: text("final_error"),
    finalStack: text("final_stack"),
    attemptCount: integer("attempt_count").notNull(),
    // Written by the old single-prompt feature, sometimes with hardcoded text.
    // No longer read or written. Kept so that upgrading does not drop data.
    legacyAiSummary: text("ai_summary"),
    reviewed: boolean("reviewed").notNull().default(false),
    requeuedAt: timestamp("requeued_at", { withTimezone: true }),
    movedAt: timestamp("moved_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    queueMovedIdx: index("dlq_queue_moved_idx").on(t.queueId, t.movedAt),
    reviewedIdx: index("dlq_reviewed_idx").on(t.reviewed),
  })
);

// ─── Scheduled Jobs (Cron Templates) ─────────────────────────────────────────

export const scheduledJobs = pgTable(
  "scheduled_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    cronExpression: text("cron_expression").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    enabled: boolean("enabled").notNull().default(true),
    timezone: text("timezone").notNull().default("UTC"),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    queueEnabledIdx: index("scheduled_queue_enabled_idx").on(t.queueId, t.enabled),
    nextRunIdx: index("scheduled_next_run_idx").on(t.nextRunAt),
  })
);

// ─── Batch Jobs ───────────────────────────────────────────────────────────────

export const batchJobs = pgTable("batch_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  queueId: uuid("queue_id")
    .notNull()
    .references(() => queues.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  totalJobs: integer("total_jobs").notNull().default(0),
  completedJobs: integer("completed_jobs").notNull().default(0),
  failedJobs: integer("failed_jobs").notNull().default(0),
  status: text("status").$type<"pending" | "running" | "completed" | "partial">().notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

// ─── Queue Events (Event-Driven) ──────────────────────────────────────────────

export const queueEvents = pgTable(
  "queue_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload"),
    processed: boolean("processed").notNull().default(false),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    unprocessedIdx: index("events_unprocessed_idx").on(t.queueId, t.processed, t.createdAt),
  })
);

// ─── Diagnosis Runs (LLM agent) ───────────────────────────────────────────────

export const diagnosisRuns = pgTable(
  "diagnosis_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    dlqId: uuid("dlq_id")
      .notNull()
      .references(() => deadLetterQueue.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: text("status").$type<DiagnosisRunStatus>().notNull().default("running"),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    steps: jsonb("steps").$type<DiagnosisStep[]>().notNull().default(sql`'[]'::jsonb`),
    output: jsonb("output").$type<Diagnosis<ResolvedEvidence>>(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    latencyMs: integer("latency_ms"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => ({
    dlqCreatedIdx: index("diagnosis_dlq_created_idx").on(t.dlqId, t.createdAt),
    // At most one run in progress per dead letter entry
    oneRunning: uniqueIndex("diagnosis_one_running_uniq").on(t.dlqId).where(sql`status = 'running'`),
  })
);

// ─── Relations ────────────────────────────────────────────────────────────────

export const usersRelations = relations(users, ({ many }) => ({
  orgMemberships: many(orgMembers),
}));

export const organizationsRelations = relations(organizations, ({ many }) => ({
  members: many(orgMembers),
  projects: many(projects),
}));

export const orgMembersRelations = relations(orgMembers, ({ one }) => ({
  org: one(organizations, { fields: [orgMembers.orgId], references: [organizations.id] }),
  user: one(users, { fields: [orgMembers.userId], references: [users.id] }),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  org: one(organizations, { fields: [projects.orgId], references: [organizations.id] }),
  queues: many(queues),
  workers: many(workers),
}));

export const queuesRelations = relations(queues, ({ one, many }) => ({
  project: one(projects, { fields: [queues.projectId], references: [projects.id] }),
  retryPolicy: one(retryPolicies, { fields: [queues.retryPolicyId], references: [retryPolicies.id] }),
  jobs: many(jobs),
  scheduledJobs: many(scheduledJobs),
  dlqEntries: many(deadLetterQueue),
}));

export const jobsRelations = relations(jobs, ({ one, many }) => ({
  queue: one(queues, { fields: [jobs.queueId], references: [queues.id] }),
  executions: many(jobExecutions),
  logs: many(jobLogs),
  dlqEntry: one(deadLetterQueue, { fields: [jobs.id], references: [deadLetterQueue.jobId] }),
}));

// ─── Type Exports ─────────────────────────────────────────────────────────────

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Organization = typeof organizations.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Queue = typeof queues.$inferSelect;
export type NewQueue = typeof queues.$inferInsert;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type Worker = typeof workers.$inferSelect;
export type JobExecution = typeof jobExecutions.$inferSelect;
export type JobLog = typeof jobLogs.$inferSelect;
export type DeadLetterEntry = typeof deadLetterQueue.$inferSelect;
export type ScheduledJob = typeof scheduledJobs.$inferSelect;
export type BatchJob = typeof batchJobs.$inferSelect;
export type RetryPolicyRow = typeof retryPolicies.$inferSelect;
export type DiagnosisRun = typeof diagnosisRuns.$inferSelect;
