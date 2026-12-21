import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getUserBucketBalance } from "@mudu/db";
import { createTestHarness } from "./helpers.js";

function signPayload(secret: string, body: string): string {
  return crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

describe("Billing Webhooks Idempotency & Chargeback Freeze", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("credits once across 5x replayed Stripe webhooks and freezes account on dispute", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey();
    const checkoutToken = crypto.randomBytes(32).toString("hex");

    const orderRes = await harness.app.inject({
      method: "POST",
      url: "/v1/billing/checkout/stripe-intent",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        checkout_token: checkoutToken,
        bucket: "pro",
        credits_amount: 500,
        currency: "USD",
        country_code: "DE",
      },
    });
    expect(orderRes.statusCode).toBe(200);
    const order = orderRes.json().order;
    expect(Number(order.tax_usd_cents)).toBeGreaterThan(0);

    // Create active campaign to test chargeback suspension
    const projRes = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        title: "Active Before Dispute",
        supply_mode: "synthetic",
        urls_1: ["https://93.184.216.34/"],
      },
    });
    const projectId = projRes.json().project.id;

    // Bad webhook sig -> 401
    const paidPayload = JSON.stringify({
      provider_event_id: `evt_paid_${order.id}`,
      event_type: "payment_intent.succeeded",
      payment_order_id: order.id,
    });
    const badSig = await harness.app.inject({
      method: "POST",
      url: "/v1/webhooks/stripe",
      headers: { "content-type": "application/json", "x-mudu-webhook-sig": "deadbeef" },
      payload: paidPayload,
    });
    expect(badSig.statusCode).toBe(401);

    // Replay valid paid webhook 5x -> single ledger credit
    const sigPaid = signPayload("whsec_test_secret", paidPayload);
    for (let i = 0; i < 5; i++) {
      const resp = await harness.app.inject({
        method: "POST",
        url: "/v1/webhooks/stripe",
        headers: { "content-type": "application/json", "x-mudu-webhook-sig": sigPaid },
        payload: paidPayload,
      });
      expect(resp.statusCode).toBe(200);
      expect(resp.json().deduplicated).toBe(i > 0);
    }

    expect(await getUserBucketBalance(harness.pool, user.id, "available", "pro")).toBe(500);

    // Chargeback dispute freezes project and posts reversing transaction
    const disputePayload = JSON.stringify({
      provider_event_id: `evt_dispute_${order.id}`,
      event_type: "charge.dispute.created",
      payment_order_id: order.id,
    });
    const disputeRes = await harness.app.inject({
      method: "POST",
      url: "/v1/webhooks/stripe",
      headers: {
        "content-type": "application/json",
        "x-mudu-webhook-sig": signPayload("whsec_test_secret", disputePayload),
      },
      payload: disputePayload,
    });
    expect(disputeRes.statusCode).toBe(200);
    expect(await getUserBucketBalance(harness.pool, user.id, "available", "pro")).toBe(0);

    const projCheck = await harness.pool.query<{ status: string; kill_switch: boolean }>(
      "SELECT status, kill_switch FROM projects WHERE id = $1",
      [projectId],
    );
    expect(projCheck.rows[0]?.status).toBe("frozen_dispute");
    expect(projCheck.rows[0]?.kill_switch).toBe(true);
  });
});
