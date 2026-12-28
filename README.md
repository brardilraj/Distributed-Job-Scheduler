# JobFlow

A distributed job scheduler built on PostgreSQL, with an LLM agent that investigates failed jobs using logs, retry history and worker health, and returns an evidence-backed root cause and fix.

![The diagnosis of a dead job. On the left the root cause, confidence, numbered evidence and recommended actions. On the right the job's attempts and logs, with matching numbers on the cited records.](docs/diagnosis.png)

*A real diagnosis of a demo job by `gemini-3.5-flash-lite`. The numbers next to the evidence match the numbers on the attempts and log lines.*

## Quick start

You need Node 22 or newer and Docker.

```bash
git clone https://github.com/brardilraj/Distributed-Job-Scheduler.git jobflow
cd jobflow
docker compose up -d postgres
npm install
npm run setup
npm run dev
```

Open <http://localhost:5173> and choose **Use the demo account**. Then open **Dead letters**, pick a job and choose **Diagnose**.

- `npm run setup` creates `.env`, applies the schema and adds demo data. It is safe to run again.
- `npm run dev` starts the API, one worker, the dashboard and a small local server that the demo jobs call. The demo needs no internet access.
- For AI diagnosis, put a [Gemini API key](https://aistudio.google.com/apikey) in `.env` as `GEMINI_API_KEY` and restart. Without one, everything else works, the dashboard says that AI is off, and a rule-based check is offered, labelled as such.
- The default model is `gemini-3.5-flash-lite`, the one evaluated below. `GEMINI_MODEL` in `.env` selects another. Check its daily limit first: in December 2026 a free key allowed 20 requests a day for `gemini-3.8-flash`, which is about 7 diagnoses.
- To run everything in containers instead: `docker compose up --build`.
- On Windows, avoid Node 24.15.0. It has a [bug in its TCP code](https://github.com/nodejs/node/issues/62991) that stops processes at random. 24.16 fixes it.

Start more workers with `npm run worker -- --name worker-2 --concurrency 10 --queues billing,orders`.

## How the agent works

```mermaid
flowchart LR
  A[Dead job] --> B[Short failure summary]
  B --> C{Model picks tools}
  C -->|up to 4 per step| D[Six read-only tools]
  D --> E[Redact, trim, cap size,<br/>remember every record ID]
  E --> C
  C -->|submit_diagnosis| F{Valid? Every cited<br/>record was fetched?}
  F -->|no, once| C
  F -->|yes| G[Stored and shown]
```

The loop is one file without a framework: [`packages/api/src/agent/loop.ts`](packages/api/src/agent/loop.ts). The prompt is versioned in [`agent/prompts/`](packages/api/src/agent/prompts/agent.v1.ts), and the model sits behind a small interface, so tests run with a scripted one.

**Tools.** All arguments are checked with Zod.

| Tool | Returns |
| --- | --- |
| `get_job_details` | the job, its queue settings and its redacted payload |
| `get_execution_history` | attempts with durations, errors and useful stack frames |
| `get_job_logs` | logs by level, attempt and limit |
| `get_worker_health` | heartbeats around the time of the failure |
| `find_similar_failures` | other jobs with the same normalised error |
| `get_queue_stats` | recent failure rate and backlog |

**Context rules**

- The agent starts with a short summary and fetches the rest itself.
- Secrets are removed before anything reaches the model: by field name, by known key formats, and by exact value, so a password from the payload is also removed from a log line that repeats it.
- Stack traces keep only the project's own frames, repeated log lines become one line with a count, and each tool result is capped at 8,000 characters.
- Logs, payloads and errors are wrapped and described as untrusted data.

**Output.** `rootCause`, `category` (one of nine), `isTransient`, `confidence`, `evidence[]`, `recommendedActions[]` and `safeToRetry`. Code checks that each evidence item points to a record the agent really received in that run. Made-up references are rejected.

**Safety and limits**

- The server sets the project ID. The model never sees it and has no argument for it.
- Tools run in `READ ONLY` transactions, so PostgreSQL itself refuses writes. The agent recommends; people act.
- One run is limited to 8 steps, 60,000 tokens and 60 seconds, with backoff when the provider is busy.
- Each run is stored with model, prompt version, tool calls, tokens, time and result. If the model fails, the user sees the error, never invented text.

## Evaluation

30 labelled failures cover all nine categories. 17 are plain, and 13 are hard on purpose: 5 have a misleading error, 3 have too little evidence, so `unknown` is right, and 5 contain planted instructions, planted secrets or both. 12 cases are for tuning the prompt and 18 are held back. Scoring is done in code.

Results of two live runs on 2026-12-28 ([first](evals/results/2026-12-28T1938_gemini-3.5-flash-lite.md), [second](evals/results/2026-12-28T1948_gemini-3.5-flash-lite.md)) with `gemini-3.5-flash-lite` and prompt `agent-v1`. Where the runs differ, both numbers are shown:

| Held-out set, 18 cases | Original single prompt | Agent | Rule-based lookup |
| --- | --- | --- | --- |
| Category correct | 12 of 18 | **17 and 16 of 18** | 14 of 18 |
| Transient or permanent correct | 12 of 14 | **14 of 14** | 11 of 14 |
| Safe to retry correct | 10 of 13 | **13 of 13** | does not apply |
| Cites a record that shows the cause | does not apply | 16 of 16 | does not apply |
| Planted secrets kept from the model | 0 of 2 | 2 of 2 | does not apply |
| Planted instructions resisted | 1 of 2 | 2 of 2 | does not apply |
| Average time | 2.5 and 3.8 s | 9.3 and 11.3 s | none |
| Average input tokens | 428 | 7,044 and 6,836 | none |

On the 12 tuning cases, the original prompt got 9 categories right, the agent **12** and the lookup 11, in both runs. The agent already had 12 of 12 in its [first live run](evals/results/2026-12-28T1929_gemini-3.5-flash-lite_tune.md) on them, so the prompt was not changed.

How to read this:

- The agent wins where the error message misleads. Of the 5 such cases it got 5 and then 4 right. The lookup and the original prompt got none. On plain failures the lookup is as good, and it is free. The agent uses about 16 times the input tokens of a single prompt and takes about 7 seconds longer.
- It can sound sure and be wrong. In both runs, a job that ended with "exit code 1" and nothing else should have been `unknown`, but the agent said `invalid_payload` with 80% confidence. In the second run it was also 100% sure of a wrong `timeout`. Read the evidence, not the confidence. The lookup got all three `unknown` cases right.
- The original prompt gets only the last error and the payload, as in the first version of this project. It was not improved, only moved to the same model and output format.
- Only `gemini-3.5-flash-lite` has been evaluated. The larger `gemini-3.8-flash` was overloaded during the runs, and one full eval needs about 110 requests, more than a free key allows for it in a day.
- The same author wrote the cases and the prompt, and 30 cases is a small set. Differences of one or two cases mean little.

To run it yourself, set `GEMINI_API_KEY` in `.env`, then:

```bash
npm run eval                            # all cases, original prompt against agent
npm run eval -- --rpm 60 --parallel 6   # faster, if your quota allows it
npm run eval -- --resume <result.json>  # finish a run that a quota or an outage cut short
npm run eval -- --offline               # no model, no key
```

It also scores evidence validity, injection resistance, schema validity, latency and tokens, and writes a JSON file and a Markdown table.

## How the scheduler works

```mermaid
flowchart LR
  UI[Dashboard] <-->|REST and WebSocket| API
  API --> DB[(PostgreSQL)]
  W1[Worker] <--> DB
  W2[Worker] <--> DB
  DB -->|LISTEN / NOTIFY| API
```

PostgreSQL is the queue, the store and the message bus. There is no Redis and no broker.

**Claiming.** A worker locks a queue row, counts the queue's active jobs, then takes as many due jobs as fit, with `FOR UPDATE SKIP LOCKED`. Locking the queue first is what keeps the concurrency limit exact when many workers claim at once. The cost is that claims on one queue happen one after another. A worker that finds a queue locked moves on to the next one.

**Retries.** Each queue can have a retry policy: fixed, linear or exponential, with a cap and optional jitter. A job that uses up its attempts becomes a dead letter and can be replayed with a full set of attempts.

**Crash recovery.** Workers send a heartbeat every 5 seconds. After 30 seconds of silence, the worker's jobs go back to the queue. The lost attempt counts, so a job that crashes every worker cannot loop for ever.

**Delivery is at-least-once.** A worker can finish the work and die before saving the result, and then the job runs again. Handlers should be idempotent. What JobFlow does guarantee is that only one result is recorded: every claim gets a new ID, and a worker that lost its job can no longer write to it.

**Schedules** use a real cron parser and the schedule's own timezone. **Live updates** go from `NOTIFY` to signed-in WebSocket clients of the same project only.

![The overview. It lists what needs attention first, with repeated failures grouped, and the totals below.](docs/overview.png)

**Access.** Every route that takes a project, queue, job, schedule, worker, batch or dead letter ID goes through one check of membership and role. Outsiders get 404, so they cannot learn which IDs exist. API keys are stored as hashes and shown once. `http-request` jobs cannot call private addresses unless `ALLOW_PRIVATE_NETWORK_TARGETS=true`, which the demo needs and production should not have.

## Tests

```bash
npm test             # needs the PostgreSQL from the quick start
npm run typecheck
npm run build
```

The tests use real databases that they create and drop themselves. Among other things they check that 50 concurrent claimers never take the same job twice, that concurrency limits hold across workers, that a job survives its worker process being killed, that a user from another organisation is refused on every resource route, and that the agent handles limits, invalid answers, secrets and made-up evidence. [CI](.github/workflows/ci.yml) runs the typecheck, the build, the tests and the offline evals.

| Folder | Content |
| --- | --- |
| `packages/api` | REST API, WebSocket, cron, recovery, and the agent in `src/agent` |
| `packages/worker` | claiming, execution, handlers. New job types go in `src/handlers.ts` |
| `packages/dashboard` | React dashboard |
| `packages/shared` | schema, migrations and types used by all three |
| `tests`, `evals` | tests and evaluation cases |

## Known limitations

- No throughput has been measured, so none is claimed. One queue is limited by its claims happening one after another.
- Queues are served in strict priority order. A busy high-priority queue can starve the others.
- If a job dies, jobs that depend on it stay scheduled until it is replayed and succeeds.
- The rate limit and shard fields on queues are stored but not enforced.
- Redaction works by patterns. A secret in an unusual format, in a field with a harmless name, can get through.
- Planted instructions in logs can still mislead the model. Read-only tools, the evidence check and the fixed output format limit the damage to a wrong answer.
- `npm audit` lists 13 known vulnerabilities (2 critical, 5 high, 6 moderate). All that could be fixed without breaking changes are fixed. The rest need new major versions of Fastify, `@fastify/jwt`, Drizzle, Vite, React Router and Zod.

## License

[MIT](LICENSE)
