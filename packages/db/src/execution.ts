import crypto from "node:crypto";
import type { Pool } from "pg";
import { type AccountBucket, type ExecutionAttemptState, assertValidExecutionTransition } from "@mudu/contracts";
import { SYSTEM_OWNER_ID, postLedgerTransaction } from "./ledger.js";
import { withTx } from "./pool.js";

export interface ExecutionAttemptRecord {
  id: string;
  project_id: string;
  window_slot: string;
  attempt_no: number;
  reservation_id: string;
  reserved_units: string;
  bucket: AccountBucket;
  worker_instance_id: string | null;
  state: ExecutionAttemptState;
  lease_expires_at: Date | null;
  outcome_note: string | null;
  settled_tx_id: string | null;
}

export class AttemptCeilingExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttemptCeilingExceededError";
  }
}

export async function createReservedExecutionAttempt(
  pool: Pool,
  params: {
    userId: string;
    projectId: string;
    windowSlot: string;
    reservedUnits: number;
    bucket: AccountBucket;
    maxAttemptsPerSlot: number;
  },
): Promise<ExecutionAttemptRecord> {
  return withTx(pool, async (client) => {
    const countRes = await client.query<{ cnt: string }>(
      "SELECT COUNT(*)::bigint AS cnt FROM execution_attempts WHERE project_id = $1 AND window_slot = $2",
      [params.projectId, params.windowSlot],
    );
    const attemptNo = Number(countRes.rows[0]!.cnt) + 1;
    if (attemptNo > params.maxAttemptsPerSlot) {
      throw new AttemptCeilingExceededError(
        `Slot ${params.windowSlot} reached MAX_ATTEMPTS_PER_SLOT (${params.maxAttemptsPerSlot})`,
      );
    }

    const reservationId = crypto.randomUUID();
    await postLedgerTransaction(client, {
      idempotencyKey: `reserve:${reservationId}`,
      txType: "reserve",
      referenceType: "execution_attempt",
      referenceId: reservationId,
      postings: [
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "available",
          bucket: params.bucket,
          amountSigned: -params.reservedUnits,
        },
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "reserved_hold",
          bucket: params.bucket,
          amountSigned: params.reservedUnits,
        },
      ],
    });

    const ins = await client.query<ExecutionAttemptRecord>(
      `INSERT INTO execution_attempts (project_id, window_slot, attempt_no, reservation_id, reserved_units, bucket, state)
       VALUES ($1, $2, $3, $4, $5, $6, 'reserved')
       RETURNING *`,
      [params.projectId, params.windowSlot, attemptNo, reservationId, params.reservedUnits, params.bucket],
    );
    return ins.rows[0]!;
  });
}

export async function transitionExecutionAttempt(
  pool: Pool,
  params: {
    attemptId: string;
    toState: ExecutionAttemptState;
    workerInstanceId?: string;
    leaseTtlSec?: number;
    outcomeNote?: string;
  },
): Promise<ExecutionAttemptRecord> {
  return withTx(pool, async (client) => {
    const curRes = await client.query<ExecutionAttemptRecord>(
      "SELECT * FROM execution_attempts WHERE id = $1 FOR UPDATE",
      [params.attemptId],
    );
    const cur = curRes.rows[0];
    if (!cur) throw new Error(`Execution attempt not found: ${params.attemptId}`);

    assertValidExecutionTransition(cur.state, params.toState);

    const upd = await client.query<ExecutionAttemptRecord>(
      `UPDATE execution_attempts
       SET state = $2,
           worker_instance_id = COALESCE($3, worker_instance_id),
           lease_expires_at = CASE
             WHEN $4::integer IS NOT NULL THEN now() + ($4 || ' seconds')::interval
             ELSE lease_expires_at
           END,
           outcome_note = COALESCE($5, outcome_note),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [
        params.attemptId,
        params.toState,
        params.workerInstanceId ?? null,
        params.leaseTtlSec ?? null,
        params.outcomeNote ?? null,
      ],
    );
    return upd.rows[0]!;
  });
}

/**
 * Transitions expired in-flight worker executions (`executing_external`) to `indeterminate_crash`
 * so stalled workers do not masquerade as unexecuted zero-side-effect tasks.
 */
export async function sweepExpiredExecutionLeases(pool: Pool): Promise<ExecutionAttemptRecord[]> {
  const res = await pool.query<ExecutionAttemptRecord>(
    `UPDATE execution_attempts
     SET state = 'indeterminate_crash',
         outcome_note = COALESCE(outcome_note, 'Worker lease expired during executing_external'),
         updated_at = now()
     WHERE state = 'executing_external' AND lease_expires_at < now()
     RETURNING *`,
  );
  return res.rows;
}

/**
 * Finishes idempotent double-entry settlement per reservation_id:
 * - 'succeeded': consumes reserved_hold into system platform_revenue
 * - 'failed' | 'indeterminate_crash': runs refund_unverified back to customer available balance
 */
export async function settleExecutionAttempt(
  pool: Pool,
  attemptId: string,
): Promise<{ attempt: ExecutionAttemptRecord; deduplicated: boolean; outcomePolicy: "charged" | "refund_unverified" }> {
  return withTx(pool, async (client) => {
    const res = await client.query<ExecutionAttemptRecord & { user_id: string }>(
      `SELECT ea.*, p.user_id
       FROM execution_attempts ea
       JOIN projects p ON p.id = ea.project_id
       WHERE ea.id = $1 FOR UPDATE`,
      [attemptId],
    );
    const attempt = res.rows[0];
    if (!attempt) throw new Error(`Execution attempt not found: ${attemptId}`);

    if (attempt.state === "settled") {
      return {
        attempt,
        deduplicated: true,
        outcomePolicy: attempt.outcome_note?.includes("refund_unverified") ? "refund_unverified" : "charged",
      };
    }

    assertValidExecutionTransition(attempt.state, "settled");

    const units = Number(attempt.reserved_units);
    const charged = attempt.state === "succeeded";
    const outcomePolicy = charged ? "charged" : "refund_unverified";

    const tx = await postLedgerTransaction(client, {
      idempotencyKey: `settlement:${attempt.reservation_id}`,
      txType: charged ? "settlement" : "refund",
      referenceType: "execution_attempt",
      referenceId: attempt.id,
      metadata: { prior_state: attempt.state, policy: outcomePolicy },
      postings: charged
        ? [
            {
              ownerType: "user",
              ownerId: attempt.user_id,
              accountKind: "reserved_hold",
              bucket: attempt.bucket,
              amountSigned: -units,
            },
            {
              ownerType: "system",
              ownerId: SYSTEM_OWNER_ID,
              accountKind: "platform_revenue",
              bucket: attempt.bucket,
              amountSigned: units,
            },
          ]
        : [
            {
              ownerType: "user",
              ownerId: attempt.user_id,
              accountKind: "reserved_hold",
              bucket: attempt.bucket,
              amountSigned: -units,
            },
            {
              ownerType: "user",
              ownerId: attempt.user_id,
              accountKind: "available",
              bucket: attempt.bucket,
              amountSigned: units,
            },
          ],
    });

    const upd = await client.query<ExecutionAttemptRecord>(
      `UPDATE execution_attempts
       SET state = 'settled',
           settled_tx_id = $2,
           outcome_note = COALESCE(outcome_note || '; ', '') || $3,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [attempt.id, tx.transactionId, outcomePolicy],
    );
    return { attempt: upd.rows[0]!, deduplicated: tx.deduplicated, outcomePolicy };
  });
}
