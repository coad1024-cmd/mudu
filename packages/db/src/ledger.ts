import type { Pool, PoolClient } from "pg";
import {
  type AccountBucket,
  type AccountKind,
  type BalanceResponse,
  type LedgerTxType,
  type TrafficCreditTier,
  convertCredits,
} from "@mudu/contracts";
import { withTx } from "./pool.js";

export const SYSTEM_OWNER_ID = "00000000-0000-0000-0000-000000000000";

export interface LedgerPostingInput {
  ownerType: "user" | "publisher" | "system";
  ownerId: string;
  accountKind: AccountKind;
  bucket: AccountBucket;
  amountSigned: number;
}

export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientFundsError";
  }
}

export async function ensureLedgerAccount(
  client: PoolClient,
  ownerType: "user" | "publisher" | "system",
  ownerId: string,
  accountKind: AccountKind,
  bucket: AccountBucket,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO ledger_accounts (owner_type, owner_id, account_kind, bucket)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (owner_type, owner_id, account_kind, bucket)
     DO UPDATE SET version = ledger_accounts.version
     RETURNING id`,
    [ownerType, ownerId, accountKind, bucket],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to ensure ledger account");
  }
  return row.id;
}

/**
 * Append an atomic double-entry transaction cleanly with deadlock-free canonical lock ordering.
 * Guarantees per-bucket SUM(amount_signed) = 0 and blocks duplicate idempotency keys.
 */
export async function postLedgerTransaction(
  client: PoolClient,
  params: {
    idempotencyKey: string;
    txType: LedgerTxType;
    referenceType: string;
    referenceId: string;
    metadata?: Record<string, unknown>;
    postings: LedgerPostingInput[];
    allowNegativeAccountKinds?: AccountKind[];
  },
): Promise<{ transactionId: string; deduplicated: boolean }> {
  if (params.postings.length < 2) {
    throw new Error("Ledger transaction requires at least two postings");
  }

  // Application-level zero-sum pre-check (also enforced by PostgreSQL DEFERRABLE trigger)
  const sumsByBucket = new Map<AccountBucket, number>();
  for (const p of params.postings) {
    if (!Number.isInteger(p.amountSigned) || p.amountSigned === 0) {
      throw new Error("Posting amountSigned must be a non-zero integer");
    }
    sumsByBucket.set(p.bucket, (sumsByBucket.get(p.bucket) ?? 0) + p.amountSigned);
  }
  for (const [bucket, sum] of sumsByBucket.entries()) {
    if (sum !== 0) {
      throw new Error(`Unbalanced ledger postings for bucket ${bucket}: sum=${sum}`);
    }
  }

  // Idempotency claim: insert transaction first; conflict means already committed cleanly
  const existingTx = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (idempotency_key, tx_type, reference_type, reference_id, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [
      params.idempotencyKey,
      params.txType,
      params.referenceType,
      params.referenceId,
      JSON.stringify(params.metadata ?? {}),
    ],
  );

  if (existingTx.rows.length === 0) {
    const found = await client.query<{ id: string }>(
      "SELECT id FROM ledger_transactions WHERE idempotency_key = $1",
      [params.idempotencyKey],
    );
    return { transactionId: found.rows[0]!.id, deduplicated: true };
  }
  const transactionId = existingTx.rows[0]!.id;

  // Resolve account IDs and lock in sorted ID order to eliminate deadlocks under high concurrency
  const resolvedPostings: Array<LedgerPostingInput & { accountId: string }> = [];
  for (const p of params.postings) {
    const accountId = await ensureLedgerAccount(client, p.ownerType, p.ownerId, p.accountKind, p.bucket);
    resolvedPostings.push({ ...p, accountId });
  }

  const uniqueAccountIds = [...new Set(resolvedPostings.map((p) => p.accountId))].sort();
  const lockedBalances = new Map<string, bigint>();
  const lockedKinds = new Map<string, AccountKind>();

  for (const accountId of uniqueAccountIds) {
    const lockRes = await client.query<{ cached_balance: string; account_kind: AccountKind }>(
      "SELECT cached_balance, account_kind FROM ledger_accounts WHERE id = $1 FOR UPDATE",
      [accountId],
    );
    const row = lockRes.rows[0]!;
    lockedBalances.set(accountId, BigInt(row.cached_balance));
    lockedKinds.set(accountId, row.account_kind);
  }

  const allowNeg = new Set<AccountKind>(params.allowNegativeAccountKinds ?? ["stripe_clearing", "refunds_expense"]);

  for (const p of resolvedPostings) {
    const current = lockedBalances.get(p.accountId)!;
    const next = current + BigInt(p.amountSigned);
    const kind = lockedKinds.get(p.accountId)!;
    if (next < 0n && !allowNeg.has(kind)) {
      throw new InsufficientFundsError(`Insufficient funds in ${kind} account (${p.bucket}): balance=${current}, delta=${p.amountSigned}`);
    }
    lockedBalances.set(p.accountId, next);

    await client.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, amount_signed, balance_after)
       VALUES ($1, $2, $3, $4)`,
      [transactionId, p.accountId, p.amountSigned, next.toString()],
    );
    await client.query(
      `UPDATE ledger_accounts SET cached_balance = $1, version = version + 1 WHERE id = $2`,
      [next.toString(), p.accountId],
    );
  }

  return { transactionId, deduplicated: false };
}

export async function getUserBucketBalance(
  pool: Pool,
  userId: string,
  accountKind: AccountKind,
  bucket: AccountBucket,
): Promise<number> {
  const res = await pool.query<{ cached_balance: string }>(
    `SELECT cached_balance FROM ledger_accounts
     WHERE owner_type = 'user' AND owner_id = $1 AND account_kind = $2 AND bucket = $3`,
    [userId, accountKind, bucket],
  );
  return res.rows[0] ? Number(res.rows[0].cached_balance) : 0;
}

export async function getUserV2Balance(pool: Pool, userId: string): Promise<BalanceResponse> {
  const res = await pool.query<{ bucket: AccountBucket; cached_balance: string }>(
    `SELECT bucket, cached_balance FROM ledger_accounts
     WHERE owner_type = 'user' AND owner_id = $1 AND account_kind = 'available'`,
    [userId],
  );
  const map = new Map<AccountBucket, number>();
  for (const row of res.rows) {
    map.set(row.bucket, Number(row.cached_balance));
  }
  return {
    economy: map.get("economy") ?? 0,
    professional: map.get("pro") ?? 0,
    expert: map.get("expert") ?? 0,
    seo_clicks: map.get("seo_checks") ?? 0,
    backlinks: 0, // Backlink marketplace excluded; monitoring shares seo_checks quota
  };
}

export async function grantUserCredits(
  pool: Pool,
  params: {
    idempotencyKey: string;
    userId: string;
    bucket: AccountBucket;
    amount: number;
    txType?: LedgerTxType;
    referenceType?: string;
    referenceId?: string;
  },
): Promise<{ transactionId: string; deduplicated: boolean }> {
  return withTx(pool, (client) =>
    postLedgerTransaction(client, {
      idempotencyKey: params.idempotencyKey,
      txType: params.txType ?? "purchase",
      referenceType: params.referenceType ?? "credit_grant",
      referenceId: params.referenceId ?? params.userId,
      postings: [
        {
          ownerType: "system",
          ownerId: SYSTEM_OWNER_ID,
          accountKind: "stripe_clearing",
          bucket: params.bucket,
          amountSigned: -params.amount,
        },
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "available",
          bucket: params.bucket,
          amountSigned: params.amount,
        },
      ],
    }),
  );
}

/**
 * Atomically converts user available credits across Economy/Pro/Expert (`1:2:3` ratios).
 * Note: conversion pairs bucket-balanced debit/credit cleanly against system clearing buckets.
 */
export async function convertUserCredits(
  pool: Pool,
  params: {
    idempotencyKey: string;
    userId: string;
    fromTier: TrafficCreditTier;
    toTier: TrafficCreditTier;
    credits: number;
  },
): Promise<{ transactionId: string; debited: number; credited: number }> {
  const credited = convertCredits(params.credits, params.fromTier, params.toTier);
  if (credited <= 0) {
    throw new Error("Converted credit output must be at least 1 unit");
  }
  const res = await withTx(pool, (client) =>
    postLedgerTransaction(client, {
      idempotencyKey: params.idempotencyKey,
      txType: "conversion",
      referenceType: "tier_conversion",
      referenceId: params.userId,
      postings: [
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "available",
          bucket: params.fromTier,
          amountSigned: -params.credits,
        },
        {
          ownerType: "system",
          ownerId: SYSTEM_OWNER_ID,
          accountKind: "stripe_clearing",
          bucket: params.fromTier,
          amountSigned: params.credits,
        },
        {
          ownerType: "system",
          ownerId: SYSTEM_OWNER_ID,
          accountKind: "stripe_clearing",
          bucket: params.toTier,
          amountSigned: -credited,
        },
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "available",
          bucket: params.toTier,
          amountSigned: credited,
        },
      ],
    }),
  );
  return { transactionId: res.transactionId, debited: params.credits, credited };
}

export async function reserveUserCredits(
  pool: Pool,
  params: {
    idempotencyKey: string;
    userId: string;
    bucket: AccountBucket;
    amount: number;
    referenceId: string;
  },
): Promise<{ transactionId: string; deduplicated: boolean }> {
  return withTx(pool, (client) =>
    postLedgerTransaction(client, {
      idempotencyKey: params.idempotencyKey,
      txType: "reserve",
      referenceType: "execution_reservation",
      referenceId: params.referenceId,
      postings: [
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "available",
          bucket: params.bucket,
          amountSigned: -params.amount,
        },
        {
          ownerType: "user",
          ownerId: params.userId,
          accountKind: "reserved_hold",
          bucket: params.bucket,
          amountSigned: params.amount,
        },
      ],
    }),
  );
}
