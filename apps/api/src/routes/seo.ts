import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  BacklinkMonitorCreateSchema,
  GscConnectSchema,
  KeywordResearchCreateSchema,
  LocalSeoCreateSchema,
} from "@mudu/contracts";
import {
  createBacklinkMonitor,
  createKeywordResearchOrder,
  createLocalSeoProject,
  fetchWithSsrfGuard,
  listBacklinkMonitors,
  recordBacklinkSnapshot,
  saveGscConnection,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

export function registerSeoRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; oauthKmsMasterKeyHex: string },
) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.get("/v1/seo/gsc", { preHandler: requireAuth }, async (request) => {
    const res = await deps.pool.query(
      "SELECT id, site_url, created_at FROM gsc_connections WHERE user_id = $1 ORDER BY created_at DESC",
      [request.currentUser!.id],
    );
    return { items: res.rows };
  });

  app.post("/v1/seo/gsc", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = GscConnectSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid GSC payload" });
    const conn = await saveGscConnection(deps.pool, {
      userId: request.currentUser!.id,
      siteUrl: parsed.data.site_url,
      refreshToken: parsed.data.oauth_refresh_token,
      masterKeyHex: deps.oauthKmsMasterKeyHex,
    });
    return { connection: conn };
  });

  app.post("/v1/seo/local-projects", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = LocalSeoCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid Local SEO payload" });
    const item = await createLocalSeoProject(deps.pool, {
      userId: request.currentUser!.id,
      placeId: parsed.data.place_id,
      businessName: parsed.data.business_name,
      keywords: parsed.data.keywords,
    });
    return { project: item };
  });

  app.get("/v1/seo/keyword-research", { preHandler: requireAuth }, async (request) => {
    const res = await deps.pool.query(
      "SELECT * FROM keyword_research_orders WHERE user_id = $1 ORDER BY created_at DESC",
      [request.currentUser!.id],
    );
    return { items: res.rows };
  });

  app.post("/v1/seo/keyword-research", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = KeywordResearchCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid Keyword Research payload" });
    const order = await createKeywordResearchOrder(deps.pool, {
      userId: request.currentUser!.id,
      seedKeyword: parsed.data.seed_keyword,
      countryCode: parsed.data.country_code,
      researchSize: parsed.data.research_size,
    });
    return { order };
  });

  /** Backlink Monitoring ONLY (outreach / paid placement marketplace excluded). */
  app.get("/v1/backlink-monitors", { preHandler: requireAuth }, async (request) => {
    return { items: await listBacklinkMonitors(deps.pool, request.currentUser!.id) };
  });

  app.post("/v1/backlink-monitors", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = BacklinkMonitorCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid monitor payload" });
    const monitor = await createBacklinkMonitor(deps.pool, {
      userId: request.currentUser!.id,
      sourceUrl: parsed.data.source_url,
      expectedTargetUrl: parsed.data.expected_target_url,
      expectedAnchorText: parsed.data.expected_anchor_text,
      requireDofollow: parsed.data.require_dofollow,
    });
    return { monitor };
  });

  app.post("/v1/backlink-monitors/:id/check", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const monRes = await deps.pool.query<{ id: string; source_url: string; expected_target_url: string }>(
      "SELECT id, source_url, expected_target_url FROM backlink_monitors WHERE id = $1 AND user_id = $2",
      [id, request.currentUser!.id],
    );
    const mon = monRes.rows[0];
    if (!mon) return reply.status(404).send({ error: "Backlink monitor not found" });
    try {
      const resp = await fetchWithSsrfGuard(mon.source_url);
      const escaped = mon.expected_target_url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(`<a\\b([^>]*href=["']${escaped}["'][^>]*)>(.*?)</a>`, "is");
      const m = rx.exec(resp.body);
      const rel = m?.[1]?.match(/rel=["']([^"']+)["']/i)?.[1]?.split(/\s+/).filter(Boolean) ?? [];
      const anchor = m?.[2] ? m[2].replace(/<[^>]+>/g, "").trim() : null;
      const updated = await recordBacklinkSnapshot(deps.pool, {
        monitorId: mon.id,
        httpStatus: resp.status,
        targetLinkPresent: Boolean(m),
        relAttributes: rel,
        anchorTextObserved: anchor,
      });
      return { monitor: updated };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "SSRF or fetch check failed" });
    }
  });
}
