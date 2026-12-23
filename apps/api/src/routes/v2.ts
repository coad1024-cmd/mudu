import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  SupplyModeSchema,
  V2ModifyWebsiteTrafficProjectSchema,
  V2ProjectFiltersBodySchema,
  V2WebsiteTrafficProjectSchema,
  normalizeYesNoFlag,
} from "@mudu/contracts";
import {
  ModeMismatchError,
  createProject,
  getProjectByUniqueKey,
  getUserV2Balance,
  listFilteredV2ProjectIds,
  modifyV2Project,
  projectRecordToV2,
  queryRealtimeStatsContract,
  queryStatsContract,
  resolveAndPinSafeTarget,
} from "@mudu/db";
import { createApiKeyAuthHook } from "../auth.js";

const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

export function registerV2Routes(app: FastifyInstance, deps: { pool: Pool; redis: Redis }) {
  app.register(async (v2) => {
    v2.addHook("preHandler", createApiKeyAuthHook(deps.pool, deps.redis, (req) => req.url.split("?")[0]!.replace(/^\/v2\//, "")));

    v2.get("/balance", async (request) => {
      return getUserV2Balance(deps.pool, request.currentUser!.id);
    });

    v2.get("/is-demo-allowed", async (request, reply) => {
      const q = request.query as { url?: string };
      if (!q.url) {
        return reply.status(400).send({ method: "is-demo-allowed", error: "Query parameter 'url' is required" });
      }
      try {
        await resolveAndPinSafeTarget(q.url);
        return { status: true };
      } catch (err) {
        return reply.status(400).send({
          method: "is-demo-allowed",
          error: err instanceof Error ? err.message : "Target URL rejected",
        });
      }
    });

    v2.post("/get-all-website-traffic-projects", async (request, reply) => {
      const q = request.query as { supply_mode?: string };
      let supplyMode;
      if (q.supply_mode !== undefined) {
        const parsed = SupplyModeSchema.safeParse(q.supply_mode);
        if (!parsed.success) {
          return reply.status(400).send({ method: "get-all-website-traffic-projects", error: "Unsupported supply_mode filter" });
        }
        supplyMode = parsed.data;
      }
      const parsedBody = V2ProjectFiltersBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        return reply.status(400).send({ method: "get-all-website-traffic-projects", error: "Invalid filters payload" });
      }
      return listFilteredV2ProjectIds(deps.pool, request.currentUser!.id, parsedBody.data?.filters ?? [], supplyMode);
    });

    v2.post("/get-website-traffic-project", async (request, reply) => {
      const q = request.query as { unique_id?: string };
      if (!q.unique_id) {
        return reply.status(400).send({ method: "get-website-traffic-project", error: "Query parameter 'unique_id' is required" });
      }
      const proj = await getProjectByUniqueKey(deps.pool, request.currentUser!.id, q.unique_id);
      if (!proj) {
        return reply.status(400).send({ method: "get-website-traffic-project", error: "Project not found" });
      }
      return projectRecordToV2(proj);
    });

    v2.post("/add-website-traffic-project", async (request, reply) => {
      const parsed = V2WebsiteTrafficProjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ method: "add-website-traffic-project", error: parsed.error.issues[0]?.message ?? "Invalid project payload" });
      }
      const d = parsed.data;
      const urls1 = (d["urls-1"] ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (urls1.length === 0) {
        return reply.status(400).send({ method: "add-website-traffic-project", error: "urls-1 requires at least one valid URL" });
      }
      try {
        const created = await createProject(deps.pool, request.currentUser!.id, {
          title: d.title ?? "Untitled Project",
          product_kind: "website_traffic",
          supply_mode: d.supply_mode ?? "synthetic",
          tier: "economy",
          speed: d.speed ?? 100,
          traffic_type: d.traffic_type ?? "direct",
          urls_1: urls1,
          urls_2: (d["urls-2"] ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          urls_3: (d["urls-3"] ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          keywords: (d.keywords ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          referrers: (d.referrers ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          social_links: (d.social_links ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          languages: (d.languages ?? "en-US").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          bounce_rate: d.bounce_rate ?? 20,
          return_rate: d.return_rate ?? 10,
          desktop_rate: d.desktop_rate ?? 60,
          time_on_page: d.time_on_page ?? "30sec",
          click_outbound_events: d.click_outbound_events ?? 0,
          form_submit_events: d.form_submit_events ?? 0,
          scroll_events: d.scroll_events ?? 0,
          geo_type: d.geo_type ?? "global",
          geo_targets: (d.geo ?? "").split(",").map((s) => s.trim()).filter(Boolean),
          geo_cities: [],
          day_of_week_weights: [100, 125, 143, 110, 100, 56, 66],
          rss_feed: d.rss_feed,
        });
        if (d.auto_renew !== undefined || d.shortener || d.ga_id) {
          await modifyV2Project(deps.pool, request.currentUser!.id, {
            unique_id: created.unique_key,
            auto_renew: normalizeYesNoFlag(d.auto_renew),
            shortener: d.shortener,
            ga_id: d.ga_id,
          });
        }
        return { "new-id": created.unique_key };
      } catch (err) {
        return reply.status(400).send({
          method: "add-website-traffic-project",
          error: err instanceof Error ? err.message : "Failed to create project",
        });
      }
    });

    v2.post("/modify-website-traffic-project", async (request, reply) => {
      const parsed = V2ModifyWebsiteTrafficProjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          method: "modify-website-traffic-project",
          error: parsed.error.issues[0]?.message ?? "Invalid modify payload",
        });
      }
      try {
        await modifyV2Project(deps.pool, request.currentUser!.id, parsed.data);
        return { status: "ok" };
      } catch (err) {
        return reply.status(400).send({
          method: "modify-website-traffic-project",
          error: err instanceof Error ? err.message : "Modify failed",
        });
      }
    });

    v2.post("/get-website-traffic-project-stats", async (request, reply) => {
      const q = request.query as { unique_id?: string; supply_mode?: string; from?: string; to?: string };
      if (!q.from || !q.to || !DATE_RX.test(q.from) || !DATE_RX.test(q.to)) {
        return reply.status(400).send({ method: "get-website-traffic-project-stats", error: "Valid 'from' and 'to' YYYY-MM-DD dates are required" });
      }
      let supplyMode;
      if (q.supply_mode !== undefined) {
        const parsed = SupplyModeSchema.safeParse(q.supply_mode);
        if (!parsed.success) {
          return reply.status(400).send({ method: "get-website-traffic-project-stats", error: "Unsupported supply_mode discriminator" });
        }
        supplyMode = parsed.data;
      }
      try {
        return await queryStatsContract(deps.pool, request.currentUser!.id, {
          uniqueId: q.unique_id,
          supplyMode,
          from: q.from,
          to: q.to,
        });
      } catch (err) {
        const msg = err instanceof ModeMismatchError || err instanceof Error ? err.message : "Failed to query stats";
        return reply.status(400).send({ method: "get-website-traffic-project-stats", error: msg });
      }
    });

    v2.post("/get-website-traffic-project-realtime-stats", async (request, reply) => {
      const q = request.query as { unique_id?: string; supply_mode?: string };
      let supplyMode;
      if (q.supply_mode !== undefined) {
        const parsed = SupplyModeSchema.safeParse(q.supply_mode);
        if (!parsed.success) {
          return reply.status(400).send({
            method: "get-website-traffic-project-realtime-stats",
            error: "Unsupported supply_mode discriminator",
          });
        }
        supplyMode = parsed.data;
      }
      try {
        return await queryRealtimeStatsContract(deps.pool, request.currentUser!.id, {
          uniqueId: q.unique_id,
          supplyMode,
        });
      } catch (err) {
        return reply.status(400).send({
          method: "get-website-traffic-project-realtime-stats",
          error: err instanceof Error ? err.message : "Failed to query realtime stats",
        });
      }
    });
  }, { prefix: "/v2" });
}
