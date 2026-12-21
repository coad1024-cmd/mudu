import type { Pool } from "pg";
import { settleExecutionAttempt, sweepExpiredExecutionLeases } from "@mudu/db";

/**
 * Finds expired `executing_external` leases (e.g. worker SIGKILL/OOM mid-flight),
 * marks them `indeterminate_crash` cleanly, and runs idempotent `refund_unverified` settlement.
 */
export async function runCrashRecoverySweep(pool: Pool) {
  const crashed = await sweepExpiredExecutionLeases(pool);
  const settledResults = [];
  for (const attempt of crashed) {
    const settled = await settleExecutionAttempt(pool, attempt.id);
    settledResults.push({
      attemptId: attempt.id,
      slot: attempt.window_slot,
      attemptNo: attempt.attempt_no,
      outcomePolicy: settled.outcomePolicy,
    });
  }
  return { crashedCount: crashed.length, settledResults };
}
