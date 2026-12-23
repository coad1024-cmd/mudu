import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { z } from "zod";
import {
  CreateProjectSchema,
  SupplyModeSchema,
  VerifiedDomainCreateSchema,
  WsProjectEventSchema,
  type RuntimeParams,
} from "@mudu/contracts";
import {
  ModeMismatchError,
  createOrResetVerifiedDomain,
  createProject,
  getProjectById,
  listProjects,
  queryRealtimeStatsContract,
  queryStatsContract,
  recordSyntheticTelemetry,
  scanVerifiedProjectCounters,
  setProjectKillSwitch,
  setProjectStatus,
  verifyDomainOwnership,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; redis: Redis; runtimeParams: RuntimeParams },
) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.get("/v1/verified-domains", { preHandler: requireAuth }, async (request) => {
    const res = await deps.pool.query(
      "SELECT id, domain_ascii, verification_method, token, status, verified_at, expires_at FROM verified_domains WHERE user_id = $1 ORDER BY created_at DESC",
      [request.currentUser!.id],
    );
    return { items: res.rows };
  });

  app.post("/v1/verified-domains", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = VerifiedDomainCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid domain payload" });
    }
    const domain = await createOrResetVerifiedDomain(
      deps.pool,
      request.currentUser!.id,
      parsed.data.domain,
      parsed.data.verification_method,
    );
    return { domain };
  });

  app.post("/v1/verified-domains/:id/verify", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const domain = await verifyDomainOwnership(deps.pool, {
        userId: request.currentUser!.id,
        domainId: id,
        ttlDays: deps.runtimeParams.VERIFIED_DOMAIN_TTL_DAYS,
      });
      return { domain };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Verification failed" });
    }
  });

  app.get("/v1/projects", { preHandler: requireAuth }, async (request, reply) => {
    const q = request.query as { supply_mode?: string };
    let supplyMode;
    if (q.supply_mode !== undefined) {
      const parsed = SupplyModeSchema.safeParse(q.supply_mode);
      if (!parsed.success) return reply.status(400).send({ error: "Unsupported supply_mode filter" });
      supplyMode = parsed.data;
    }
    return { items: await listProjects(deps.pool, request.currentUser!.id, supplyMode) };
  });

  app.post("/v1/projects", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreateProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid project payload" });
    }
    try {
      const project = await createProject(deps.pool, request.currentUser!.id, parsed.data);
      return { project };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Project creation rejected" });
    }
  });

  app.patch("/v1/projects/:id", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as Record<string, unknown> | undefined;
    const existing = await getProjectById(deps.pool, request.currentUser!.id, id);
    if (!existing) return reply.status(404).send({ error: "Project not found" });

    if (body?.supply_mode !== undefined && body.supply_mode !== existing.supply_mode) {
      return reply.status(400).send({ error: `projects.supply_mode is immutable ('${existing.supply_mode}')` });
    }
    const upd = await deps.pool.query(
      "UPDATE projects SET title = COALESCE($3, title), speed = COALESCE($4, speed), updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING *",
      [id, request.currentUser!.id, typeof body?.title === "string" ? body.title : null, typeof body?.speed === "number" ? body.speed : null],
    );
    return { project: upd.rows[0] };
  });

  app.post("/v1/projects/:id/pause", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const proj = await setProjectStatus(deps.pool, request.currentUser!.id, id, "paused");
    if (!proj) return reply.status(404).send({ error: "Project not found" });
    await deps.redis.set(`mudu:kill:project:${proj.id}`, "1", "EX", 3600);
    return { project: proj };
  });

  app.post("/v1/projects/:id/resume", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const proj = await setProjectStatus(deps.pool, request.currentUser!.id, id, "active");
    if (!proj) return reply.status(404).send({ error: "Project not found" });
    await deps.redis.del(`mudu:kill:project:${proj.id}`);
    return { project: proj };
  });

  app.post("/v1/projects/:id/kill-switch", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "Boolean 'enabled' required" });
    const proj = await setProjectKillSwitch(deps.pool, request.currentUser!.id, id, parsed.data.enabled);
    if (!proj) return reply.status(404).send({ error: "Project not found" });
    if (parsed.data.enabled) {
      await deps.redis.set(`mudu:kill:project:${proj.id}`, "1");
    } else {
      await deps.redis.del(`mudu:kill:project:${proj.id}`);
    }
    return { project: proj };
  });

  app.post("/v1/projects/:id/simulate", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const proj = await getProjectById(deps.pool, request.currentUser!.id, id);
    if (!proj) return reply.status(404).send({ error: "Project not found" });
    if (proj.supply_mode !== "synthetic") {
      return reply.status(400).send({ error: "Simulation ticks only allowed for supply_mode = 'synthetic'" });
    }
    const parsed = z
      .object({
        hits: z.number().int().positive().default(12),
        visits: z.number().int().positive().default(6),
      })
      .safeParse(request.body ?? {});
    const hits = parsed.success ? parsed.data.hits : 12;
    const visits = parsed.success ? parsed.data.visits : 6;
    const eventId = crypto.randomUUID();
    const bucketDate = new Date().toISOString().slice(0, 10);
    await recordSyntheticTelemetry(deps.pool, { projectId: proj.id, eventId, bucketDate, hits, visits });
    const wsFrame = WsProjectEventSchema.parse({
      event: "realtime.updated",
      project_id: proj.id,
      supply_mode: "synthetic",
      revision: Date.now(),
      payload: { traffic_type: "hits", hits, visits },
    });
    await deps.redis.publish(`mudu:ws:user:${request.currentUser!.id}`, JSON.stringify(wsFrame));
    return { supply_mode: "synthetic", event_id: eventId, hits, visits };
  });

  app.post("/v1/projects/:id/scan-counters", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const counters = await scanVerifiedProjectCounters(deps.pool, {
        userId: request.currentUser!.id,
        projectId: id,
      });
      return { counters };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Counter scan failed" });
    }
  });

  app.get("/v1/projects/:id/stats", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const proj = await getProjectById(deps.pool, request.currentUser!.id, id);
    if (!proj) return reply.status(404).send({ error: "Project not found" });
    const q = request.query as { from?: string; to?: string };
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
    try {
      return await queryStatsContract(deps.pool, request.currentUser!.id, {
        uniqueId: proj.unique_key,
        from,
        to,
      });
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : "Failed to query stats" });
    }
  });

  app.get("/v1/analytics/stats", { preHandler: requireAuth }, async (request, reply) => {
    const q = request.query as { supply_mode?: string; from?: string; to?: string };
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
    let supplyMode;
    if (q.supply_mode !== undefined) {
      const parsed = SupplyModeSchema.safeParse(q.supply_mode);
      if (!parsed.success) return reply.status(400).send({ error: "Unsupported supply_mode" });
      supplyMode = parsed.data;
    }
    try {
      const [historical, realtime] = await Promise.all([
        supplyMode
          ? queryStatsContract(deps.pool, request.currentUser!.id, { supplyMode, from, to })
          : queryStatsContract(deps.pool, request.currentUser!.id, { from, to }),
        queryRealtimeStatsContract(deps.pool, request.currentUser!.id, { supplyMode }),
      ]);
      return { historical, realtime };
    } catch (err) {
      const status = err instanceof ModeMismatchError ? 400 : 500;
      return reply.status(status).send({ error: err instanceof Error ? err.message : "Analytics error" });
    }
  });
}
