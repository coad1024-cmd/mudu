import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  InsufficientFundsError,
  SYSTEM_OWNER_ID,
  convertUserCredits,
  ensureLedgerAccount,
  getUserBucketBalance,
  grantUserCredits,
  reserveUserCredits,
  withTx,
} from "@mudu/db";
import { createTestHarness } from "./helpers.js";

describe("Double-Entry Financial Ledger Invariants", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("enforces zero-sum DB trigger and append-only immutability", async () => {
    const { user } = await harness.createUserWithKey();

    await expect(
      withTx(harness.pool, async (client) => {
        const acct = await ensureLedgerAccount(client, "user", user.id, "available", "economy");
        const txRes = await client.query<{ id: string }>(
          `INSERT INTO ledger_transactions (idempotency_key, tx_type, reference_type, reference_id)
           VALUES ($1, 'purchase', 'test', 'bad') RETURNING id`,
          [`bad:${crypto.randomUUID()}`],
        );
        await client.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, amount_signed, balance_after)
           VALUES ($1, $2, 100, 100)`,
          [txRes.rows[0]!.id, acct],
        );
      }),
    ).rejects.toThrow();

    await grantUserCredits(harness.pool, {
      idempotencyKey: `grant:${user.id}:immut`,
      userId: user.id,
      bucket: "economy",
      amount: 500,
    });

    await expect(
      harness.pool.query("UPDATE ledger_entries SET amount_signed = 999 WHERE id IN (SELECT id FROM ledger_entries LIMIT 1)"),
    ).rejects.toThrow(/append-only/);
  });

  it("handles 100 concurrent debit/reserve calls with zero negative balance or lost updates", async () => {
    const { user } = await harness.createUserWithKey();
    await grantUserCredits(harness.pool, {
      idempotencyKey: `grant:${user.id}:race`,
      userId: user.id,
      bucket: "testing_cu",
      amount: 10,
    });

    const attempts = Array.from({ length: 100 }, (_, i) =>
      reserveUserCredits(harness.pool, {
        idempotencyKey: `race:${user.id}:${i}`,
        userId: user.id,
        bucket: "testing_cu",
        amount: 1,
        referenceId: `slot-${i}`,
      }),
    );
    const settled = await Promise.allSettled(attempts);
    const okCount = settled.filter((s) => s.status === "fulfilled").length;
    const failedCount = settled.filter((s) => s.status === "rejected" && s.reason instanceof InsufficientFundsError).length;

    expect(okCount).toBe(10);
    expect(failedCount).toBe(90);

    const available = await getUserBucketBalance(harness.pool, user.id, "available", "testing_cu");
    const held = await getUserBucketBalance(harness.pool, user.id, "reserved_hold", "testing_cu");
    expect(available).toBe(0);
    expect(held).toBe(10);

    // Check global accounting conservation across this user's clearing + accounts
    const clearingRes = await harness.pool.query<{ total: string }>(
      "SELECT SUM(amount_signed)::bigint AS total FROM ledger_entries",
    );
    expect(Number(clearingRes.rows[0]!.total)).toBe(0);
    expect(SYSTEM_OWNER_ID).toBeTruthy();
  });

  it("converts Economy/Pro/Expert credits using exact 1:2:3 floor ratios", async () => {
    const { user } = await harness.createUserWithKey();
    await grantUserCredits(harness.pool, {
      idempotencyKey: `grant:${user.id}:conv`,
      userId: user.id,
      bucket: "economy",
      amount: 100,
    });

    const r1 = await convertUserCredits(harness.pool, {
      idempotencyKey: `c1:${user.id}`,
      userId: user.id,
      fromTier: "economy",
      toTier: "pro",
      credits: 100,
    });
    expect(r1.credited).toBe(50);

    const r2 = await convertUserCredits(harness.pool, {
      idempotencyKey: `c2:${user.id}`,
      userId: user.id,
      fromTier: "pro",
      toTier: "expert",
      credits: 50,
    });
    expect(r2.credited).toBe(33); // floor(50 * 2 / 3)
  });
});
