const { drizzle } = require('drizzle-orm/postgres-js');
const postgres = require('postgres');
const { sql } = require('drizzle-orm');
const queryClient = postgres('postgresql://jobscheduler:jobscheduler_secret@localhost:5432/jobscheduler');
const db = drizzle(queryClient);
async function run() {
  const workerId = '123e4567-e89b-12d3-a456-426614174000'; // mock uuid
  const queueIds = [
    '322e9509-5342-4ca5-b680-2ea219a83375',
    'f4672b2f-c627-4338-ab7e-4efbc172f5b9',
    '79d8a17a-4cab-411f-8c99-85906c683d68',
    '51e75c8a-d52a-42ec-b439-7110be3feb70'
  ];

  try {
    const updateResult = await db.execute(sql`
        WITH concurrency_check AS (
          SELECT
            q.id as queue_id,
            q.concurrency_limit,
            COUNT(j_running.id) as running_count
          FROM queues q
          LEFT JOIN jobs j_running ON j_running.queue_id = q.id
            AND j_running.status IN ('running', 'claimed')
          WHERE q.id = ANY(${queueIds}::uuid[])
            AND q.paused = false
          GROUP BY q.id, q.concurrency_limit
        ),
        claimable AS (
          SELECT j.id
          FROM jobs j
          INNER JOIN concurrency_check cc ON cc.queue_id = j.queue_id
          WHERE j.queue_id = ANY(${queueIds}::uuid[])
            AND j.status = 'queued'
            AND j.run_at <= NOW()
            AND cc.running_count < cc.concurrency_limit
            AND (
              j.depends_on IS NULL OR
              j.depends_on = '{}'::uuid[]
              OR (
                SELECT bool_and(dep.status = 'completed')
                FROM jobs dep
                WHERE dep.id = ANY(j.depends_on)
              )
            )
          ORDER BY j.priority ASC, j.run_at ASC
          LIMIT 1
          FOR UPDATE OF j SKIP LOCKED
        )
        UPDATE jobs
        SET
          status     = 'claimed',
          claimed_at = NOW(),
          worker_id  = ${workerId},
          updated_at = NOW()
        FROM claimable
        WHERE jobs.id = claimable.id
        RETURNING jobs.*
    `);
    console.log('UpdateResult:', updateResult);
  } catch (err) {
    console.error('Error:', err);
  }
  process.exit(0);
}
run();
