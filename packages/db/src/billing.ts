import crypto from "node:crypto";
import type { Pool } from "pg";
import { type AccountBucket, computeTaxRatePct } from "@mudu/contracts";
import { SYSTEM_OWNER_ID, postLedgerTransaction } from "./ledger.js";
import { withTx } from "./pool.js";

const CREDIT_UNIT_PRICE_USD_CENTS: Record<Exclude<AccountBucket, "usd_cents">, number> = {
  economy: 1,
  pro: 2,
  expert: 3,
  testing_cu: 5,
  seo_checks: 15,
};

export async function createOrReusePaymentOrder(
  pool: Pool,
  params: {
    userId: string;
    checkoutToken: string;
    provider: "stripe" | "paypal" | "manual_invoice";
    bucket: Exclude<AccountBucket, "usd_cents">;
    creditsAmount: number;
    currency?: string;
    countryCode?: string;
    euVatId?: string;
    indiaGstin?: string;
  },
) {
  const unitCents = CREDIT_UNIT_PRICE_USD_CENTS[params.bucket];
  const subtotal = Math.max(100, Math.round((params.creditsAmount * unitCents) / 100));
  const taxPct = computeTaxRatePct({
    country_code: params.countryCode,
    eu_vat_id: params.euVatId,
    india_gstin: params.indiaGstin,
  });
  const tax = Math.round((subtotal * taxPct) / 100);
  const total = subtotal + tax;

  const res = await pool.query(
    `INSERT INTO payment_orders (
       user_id, checkout_token, provider, bucket, credits_amount,
       subtotal_usd_cents, tax_usd_cents, total_usd_cents, currency
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (checkout_token) DO UPDATE
       SET checkout_token = EXCLUDED.checkout_token
     RETURNING *`,
    [
      params.userId,
      params.checkoutToken,
      params.provider,
      params.bucket,
      params.creditsAmount,
      subtotal,
      tax,
      total,
      params.currency ?? "USD",
    ],
  );
  return res.rows[0]!;
}

export async function processPaymentWebhookIdempotent(
  pool: Pool,
  params: {
    provider: "stripe" | "paypal";
    providerEventId: string;
    eventType: "payment_intent.succeeded" | "charge.dispute.created" | "charge.refunded" | "payout.paid" | "payout.failed";
    rawPayload: string;
    paymentOrderId?: string;
    payoutAttemptId?: string;
  },
): Promise<{ deduplicated: boolean; action: string }> {
  const payloadSha = crypto.createHash("sha256").update(params.rawPayload, "utf8").digest("hex");

  return withTx(pool, async (client) => {
    const hookInsert = await client.query(
      `INSERT INTO payment_webhook_events (provider, provider_event_id, event_type, payload_sha256)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (provider, provider_event_id) DO NOTHING
       RETURNING id`,
      [params.provider, params.providerEventId, params.eventType, payloadSha],
    );
    if (hookInsert.rows.length === 0) {
      return { deduplicated: true, action: "ignored_duplicate" };
    }

    if (params.eventType === "payment_intent.succeeded") {
      if (!params.paymentOrderId) throw new Error("payment_order_id required for payment_intent.succeeded");
      const orderRes = await client.query<{
        id: string;
        user_id: string;
        bucket: AccountBucket;
        credits_amount: string;
        status: string;
      }>("SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE", [params.paymentOrderId]);
      const order = orderRes.rows[0];
      if (!order) throw new Error("Payment order not found");
      if (order.status !== "paid") {
        await client.query("UPDATE payment_orders SET status = 'paid' WHERE id = $1", [order.id]);
        const amount = Number(order.credits_amount);
        await postLedgerTransaction(client, {
          idempotencyKey: `webhook:${params.provider}:order:${order.id}:paid`,
          txType: "purchase",
          referenceType: "payment_order",
          referenceId: order.id,
          postings: [
            {
              ownerType: "system",
              ownerId: SYSTEM_OWNER_ID,
              accountKind: "stripe_clearing",
              bucket: order.bucket,
              amountSigned: -amount,
            },
            {
              ownerType: "user",
              ownerId: order.user_id,
              accountKind: "available",
              bucket: order.bucket,
              amountSigned: amount,
            },
          ],
        });
      }
      return { deduplicated: false, action: "credited_order" };
    }

    if (params.eventType === "charge.dispute.created" || params.eventType === "charge.refunded") {
      if (!params.paymentOrderId) throw new Error("payment_order_id required for dispute/refund");
      const orderRes = await client.query<{
        id: string;
        user_id: string;
        bucket: AccountBucket;
        credits_amount: string;
      }>("SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE", [params.paymentOrderId]);
      const order = orderRes.rows[0];
      if (!order) throw new Error("Payment order not found");

      await client.query("UPDATE payment_orders SET status = 'disputed' WHERE id = $1", [order.id]);
      const amount = Number(order.credits_amount);
      await postLedgerTransaction(client, {
        idempotencyKey: `webhook:${params.provider}:order:${order.id}:chargeback`,
        txType: "chargeback",
        referenceType: "payment_order",
        referenceId: order.id,
        allowNegativeAccountKinds: ["available", "stripe_clearing"],
        postings: [
          {
            ownerType: "user",
            ownerId: order.user_id,
            accountKind: "available",
            bucket: order.bucket,
            amountSigned: -amount,
          },
          {
            ownerType: "system",
            ownerId: SYSTEM_OWNER_ID,
            accountKind: "stripe_clearing",
            bucket: order.bucket,
            amountSigned: amount,
          },
        ],
      });

      await client.query(
        "UPDATE projects SET status = 'frozen_dispute', kill_switch = true, updated_at = now() WHERE user_id = $1 AND status = 'active'",
        [order.user_id],
      );
      await client.query(
        "UPDATE subscriptions SET status = 'reconciliation_required', updated_at = now() WHERE user_id = $1",
        [order.user_id],
      );
      return { deduplicated: false, action: "chargeback_recorded_and_account_frozen" };
    }

    return { deduplicated: false, action: "recorded_event" };
  });
}

export async function createSubscription(pool: Pool, userId: string, bucket: AccountBucket) {
  const res = await pool.query(
    "INSERT INTO subscriptions (user_id, bucket, status) VALUES ($1, $2, 'active') RETURNING *",
    [userId, bucket],
  );
  return res.rows[0]!;
}

export async function listSubscriptions(pool: Pool, userId: string) {
  const res = await pool.query("SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY created_at DESC", [userId]);
  return res.rows;
}

export async function transitionSubscription(
  pool: Pool,
  userId: string,
  subId: string,
  status: "active" | "paused" | "canceled" | "reconciliation_required",
) {
  const res = await pool.query(
    "UPDATE subscriptions SET status = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING *",
    [subId, userId, status],
  );
  return res.rows[0] ?? null;
}
