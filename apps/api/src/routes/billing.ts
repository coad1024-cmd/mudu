import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  ConvertCreditsRequestSchema,
  CreatePaymentIntentRequestSchema,
  WebhookEventPayloadSchema,
} from "@mudu/contracts";
import {
  convertUserCredits,
  createOrReusePaymentOrder,
  createSubscription,
  getUserV2Balance,
  listSubscriptions,
  processPaymentWebhookIdempotent,
  transitionSubscription,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

function verifyHmacSig(secret: string, rawBody: string, headerSig: string | undefined): boolean {
  if (!headerSig) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  if (expected.length !== headerSig.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(headerSig, "utf8"));
}

export function registerBillingRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; stripeWebhookSecret: string; paypalWebhookSecret: string },
) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.get("/v1/billing/balances", { preHandler: requireAuth }, async (request) => {
    const accountsRes = await deps.pool.query(
      "SELECT account_kind, bucket, cached_balance FROM ledger_accounts WHERE owner_type = 'user' AND owner_id = $1",
      [request.currentUser!.id],
    );
    const v2 = await getUserV2Balance(deps.pool, request.currentUser!.id);
    return { v2, accounts: accountsRes.rows };
  });

  app.get("/v1/billing/history", { preHandler: requireAuth }, async (request) => {
    const res = await deps.pool.query(
      `SELECT lt.id, lt.tx_type, lt.reference_type, lt.reference_id, lt.created_at,
              le.amount_signed, le.balance_after, la.account_kind, la.bucket
       FROM ledger_entries le
       JOIN ledger_transactions lt ON lt.id = le.transaction_id
       JOIN ledger_accounts la ON la.id = le.account_id
       WHERE la.owner_type = 'user' AND la.owner_id = $1
       ORDER BY lt.created_at DESC
       LIMIT 100`,
      [request.currentUser!.id],
    );
    return { items: res.rows };
  });

  app.post("/v1/billing/convert-credits", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = ConvertCreditsRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid conversion payload" });
    }
    try {
      const result = await convertUserCredits(deps.pool, {
        idempotencyKey: `conv:${request.currentUser!.id}:${crypto.randomUUID()}`,
        userId: request.currentUser!.id,
        fromTier: parsed.data.from_tier,
        toTier: parsed.data.to_tier,
        credits: parsed.data.credits,
      });
      return result;
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Conversion rejected" });
    }
  });

  app.post("/v1/billing/checkout/stripe-intent", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreatePaymentIntentRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid checkout payload" });
    }
    const order = await createOrReusePaymentOrder(deps.pool, {
      userId: request.currentUser!.id,
      checkoutToken: parsed.data.checkout_token,
      provider: "stripe",
      bucket: parsed.data.bucket,
      creditsAmount: parsed.data.credits_amount,
      currency: parsed.data.currency,
      countryCode: parsed.data.country_code,
      euVatId: parsed.data.eu_vat_id,
      indiaGstin: parsed.data.india_gstin,
    });
    return { order };
  });

  app.post("/v1/billing/checkout/paypal-order", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreatePaymentIntentRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid PayPal checkout payload" });
    }
    const order = await createOrReusePaymentOrder(deps.pool, {
      userId: request.currentUser!.id,
      checkoutToken: parsed.data.checkout_token,
      provider: "paypal",
      bucket: parsed.data.bucket,
      creditsAmount: parsed.data.credits_amount,
      currency: parsed.data.currency,
      countryCode: parsed.data.country_code,
      euVatId: parsed.data.eu_vat_id,
      indiaGstin: parsed.data.india_gstin,
    });
    return { order };
  });

  app.get("/v1/subscriptions", { preHandler: requireAuth }, async (request) => {
    return { items: await listSubscriptions(deps.pool, request.currentUser!.id) };
  });

  app.post("/v1/subscriptions", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z.object({ bucket: z.enum(["economy", "pro", "expert", "testing_cu", "seo_checks"]) }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "Invalid bucket" });
    return { subscription: await createSubscription(deps.pool, request.currentUser!.id, parsed.data.bucket) };
  });

  app.patch("/v1/subscriptions/:id/state", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = z.object({ status: z.enum(["active", "paused", "canceled", "reconciliation_required"]) }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "Invalid state" });
    const sub = await transitionSubscription(deps.pool, request.currentUser!.id, id, parsed.data.status);
    if (!sub) return reply.status(404).send({ error: "Subscription not found" });
    return { subscription: sub };
  });

  const handleWebhook = (provider: "stripe" | "paypal", secret: string) =>
    app.post(`/v1/webhooks/${provider}`, async (request, reply) => {
      const rawBody = request.rawBodyString ?? JSON.stringify(request.body ?? {});
      const sigHeader = request.headers["x-mudu-webhook-sig"];
      const sig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
      if (!verifyHmacSig(secret, rawBody, sig)) {
        return reply.status(401).send({ error: "Invalid webhook signature" });
      }
      const parsed = WebhookEventPayloadSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid webhook payload" });
      }
      const res = await processPaymentWebhookIdempotent(deps.pool, {
        provider,
        providerEventId: parsed.data.provider_event_id,
        eventType: parsed.data.event_type,
        rawPayload: rawBody,
        paymentOrderId: parsed.data.payment_order_id,
        payoutAttemptId: parsed.data.payout_attempt_id,
      });
      return res;
    });

  handleWebhook("stripe", deps.stripeWebhookSecret);
  handleWebhook("paypal", deps.paypalWebhookSecret);
}
