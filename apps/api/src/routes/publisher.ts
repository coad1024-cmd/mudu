import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  AdPlacementCreateSchema,
  AdServeQuerySchema,
  PublisherPayoutRequestSchema,
  PublisherSiteCreateSchema,
  type RuntimeParams,
} from "@mudu/contracts";
import {
  classifyClickIvt,
  createAdPlacement,
  createPublisherPayoutAttempt,
  recordAdImpression,
  registerPublisherSite,
  settleAdClick,
  verifyPublisherSite,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

export function registerPublisherRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; redis: Redis; runtimeParams: RuntimeParams; adTokenHmacSecret: string },
) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.get("/v1/publishers/sites", { preHandler: requireAuth }, async (request) => {
    const sites = await deps.pool.query(
      `SELECT ps.*, COALESCE(json_agg(pl.*) FILTER (WHERE pl.id IS NOT NULL), '[]') AS placements
       FROM publisher_sites ps
       LEFT JOIN ad_placements pl ON pl.site_id = ps.id
       WHERE ps.user_id = $1
       GROUP BY ps.id
       ORDER BY ps.created_at DESC`,
      [request.currentUser!.id],
    );
    return { items: sites.rows };
  });

  app.post("/v1/publishers/sites", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = PublisherSiteCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid site payload" });
    try {
      const site = await registerPublisherSite(deps.pool, {
        userId: request.currentUser!.id,
        domain: parsed.data.domain,
        category: parsed.data.category,
        method: parsed.data.verification_method,
      });
      return { site };
    } catch {
      return reply.status(409).send({ error: "Publisher domain already registered" });
    }
  });

  app.post("/v1/publishers/sites/:id/verify", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const site = await verifyPublisherSite(deps.pool, {
        userId: request.currentUser!.id,
        siteId: id,
        challengeVerified: true,
      });
      return { site };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Site verification failed" });
    }
  });

  app.post("/v1/publishers/sites/:id/placements", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = AdPlacementCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid placement" });
    try {
      const placement = await createAdPlacement(deps.pool, {
        userId: request.currentUser!.id,
        siteId: id,
        name: parsed.data.name,
        format: parsed.data.format,
        floorCpmUsdCents: parsed.data.floor_cpm_usd_cents,
        allowedCountries: parsed.data.allowed_countries,
      });
      return { placement };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Placement creation failed" });
    }
  });

  app.get("/ad/serve", async (request, reply) => {
    const parsed = AdServeQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ error: "Invalid ad serve query" });

    const campaignRes = await deps.pool.query<{ id: string; title: string; urls: { urls_1?: string[] }; speed: number }>(
      `SELECT id, title, urls, speed FROM projects
       WHERE supply_mode = 'ad_network' AND status = 'active' AND kill_switch = false
       ORDER BY created_at ASC LIMIT 1`,
    );
    const campaign = campaignRes.rows[0];
    if (!campaign) return reply.status(204).send();

    const intervalMs = deps.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC * 1000;
    const slotId = Math.floor(Date.now() / intervalMs);
    const pacingKey = `mudu:pacing:${campaign.id}:${slotId}`;
    const used = await deps.redis.incr(pacingKey);
    if (used === 1) await deps.redis.expire(pacingKey, deps.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC * 2);

    const imp = await recordAdImpression(deps.pool, {
      placementId: parsed.data.slot,
      projectId: campaign.id,
      countryCode: parsed.data.country,
      device: parsed.data.device,
      hmacSecret: deps.adTokenHmacSecret,
    });
    return {
      supply_mode: "ad_network",
      impression_id: imp.id,
      click_token: imp.token_hmac,
      target_preview: (campaign.urls.urls_1 ?? [])[0] ?? null,
    };
  });

  app.get("/ad/click/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const q = request.query as {
      is_bot_ua?: string;
      is_webdriver?: string;
      is_datacenter_asn?: string;
      click_render_ms?: string;
      subnet?: string;
      self_click?: string;
      cpc_cents?: string;
    };
    const subnet = q.subnet ?? request.ip;
    const burstKey = `mudu:ivt:subnet:${subnet}`;
    const burstCount = await deps.redis.incr(burstKey);
    if (burstCount === 1) await deps.redis.expire(burstKey, deps.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC);

    const renderMs = q.click_render_ms !== undefined ? Number(q.click_render_ms) : undefined;
    const scored = classifyClickIvt({
      isBotUa: q.is_bot_ua === "true",
      isWebdriver: q.is_webdriver === "true",
      isDatacenterAsn: q.is_datacenter_asn === "true",
      clickRenderMs: Number.isFinite(renderMs) ? renderMs : undefined,
      minClickRenderMs: deps.runtimeParams.IVT_MIN_CLICK_RENDER_MS,
      subnetBurstCount: burstCount,
      subnetBurstCap: deps.runtimeParams.IVT_SUBNET_BURST_CAP_PER_WINDOW,
      selfClickPublisher: q.self_click === "true",
    });

    try {
      return await settleAdClick(deps.pool, {
        impressionTokenHmac: token,
        ivtStatus: scored.ivtStatus,
        ivtReason: scored.reason,
        clickRenderMs: Number.isFinite(renderMs) ? renderMs : undefined,
        cpcUsdCents: Number(q.cpc_cents ?? 100),
      });
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Ad click failed" });
    }
  });

  app.get("/v1/publishers/ledger", { preHandler: requireAuth }, async (request) => {
    const sitesRes = await deps.pool.query<{ id: string; domain_ascii: string }>(
      "SELECT id, domain_ascii FROM publisher_sites WHERE user_id = $1",
      [request.currentUser!.id],
    );
    const siteIds = sitesRes.rows.map((s) => s.id);
    const balances = siteIds.length
      ? await deps.pool.query(
          `SELECT owner_id AS site_id, account_kind, cached_balance
           FROM ledger_accounts WHERE owner_type = 'publisher' AND owner_id = ANY($1::uuid[]) AND bucket = 'usd_cents'`,
          [siteIds],
        )
      : { rows: [] };
    const payouts = await deps.pool.query(
      "SELECT * FROM payout_attempts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
      [request.currentUser!.id],
    );
    return { balances: balances.rows, payouts: payouts.rows };
  });

  app.post("/v1/publishers/payouts", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = PublisherPayoutRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid payout request" });
    try {
      const attempt = await createPublisherPayoutAttempt(deps.pool, {
        userId: request.currentUser!.id,
        siteId: parsed.data.site_id,
        amountUsdCents: parsed.data.amount_usd_cents,
        provider: parsed.data.provider,
      });
      return { payout_attempt: attempt };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Payout rejected" });
    }
  });
}
