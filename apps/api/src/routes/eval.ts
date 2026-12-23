import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { CreateEvalRunSchema, SupplyModeSchema } from "@mudu/contracts";
import {
  assertDomainAuthorizedForUrls,
  buildEvalReconciliationReport,
  createEvalRun,
  getEvalRun,
  listEvalRuns,
  purgeEvalRunSensitiveData,
  recordEvalAnalyticsIngestion,
  updateEvalRunStatus,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

export function registerEvalRoutes(app: FastifyInstance, deps: { pool: Pool }) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.get("/v1/eval-runs", { preHandler: requireAuth }, async (request) => {
    return { items: await listEvalRuns(deps.pool, request.currentUser!.id) };
  });

  app.post("/v1/eval-runs", { preHandler: requireAuth }, async (request, reply) => {
    const raw = (request.body ?? {}) as Record<string, unknown>;
    if (raw.supply_mode === "ad_network") {
      return reply.status(400).send({ error: "Evaluation harness cannot execute under supply_mode = 'ad_network'" });
    }
    const parsed = CreateEvalRunSchema.safeParse(raw);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid eval run payload" });
    }
    const modeCheck = SupplyModeSchema.safeParse(parsed.data.supply_mode);
    if (!modeCheck.success) return reply.status(400).send({ error: "Unsupported supply_mode" });

    // Require verified domain ownership when creating an authorized_test target run via API
    if (parsed.data.supply_mode === "authorized_test") {
      if (!parsed.data.project_id) {
        return reply.status(400).send({ error: "authorized_test eval runs via API require an authorized project_id" });
      }
      const projRes = await deps.pool.query<{ verified_domain_id: string | null }>(
        "SELECT verified_domain_id FROM projects WHERE id = $1 AND user_id = $2",
        [parsed.data.project_id, request.currentUser!.id],
      );
      if (projRes.rows.length === 0) return reply.status(404).send({ error: "Project not found" });
      try {
        await assertDomainAuthorizedForUrls(
          deps.pool,
          request.currentUser!.id,
          projRes.rows[0]!.verified_domain_id,
          [parsed.data.target_origin],
        );
      } catch (err) {
        return reply.status(400).send({ error: err instanceof Error ? err.message : "Target domain unauthorized" });
      }
    }

    const run = await createEvalRun(deps.pool, request.currentUser!.id, parsed.data);

    // For synthetic dry-run mode, simulate isolated `/debug/mp/collect` validation events cleanly
    if (parsed.data.scenario_kind === "synthetic_debug_mp") {
      for (let i = 0; i < parsed.data.requested_sessions; i++) {
        await recordEvalAnalyticsIngestion(deps.pool, {
          runId: run.id,
          collectorKind: "ga4_debug_validation",
          eventName: "page_view",
          clientId: `synth-debug-${i}`,
          userAgent: "Mudu-Synthetic-Validator/1.0",
          debugValidationValid: true,
        });
      }
      await updateEvalRunStatus(deps.pool, run.id, "completed");
      run.status = "completed";
    }

    const { run_salt: _hiddenSalt, ...safeRun } = run;
    return { run: safeRun };
  });

  app.get("/v1/eval-runs/:id/report", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const report = await buildEvalReconciliationReport(deps.pool, request.currentUser!.id, id);
      return { report };
    } catch (err) {
      return reply.status(404).send({ error: err instanceof Error ? err.message : "Report not found" });
    }
  });

  app.post("/v1/eval-runs/:id/stop", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = await getEvalRun(deps.pool, request.currentUser!.id, id);
    if (!existing) return reply.status(404).send({ error: "Evaluation run not found" });
    await updateEvalRunStatus(deps.pool, id, "stopped", "Stopped cleanly by operator stop control");
    return { ok: true, status: "stopped" };
  });

  app.post("/v1/eval-runs/:id/purge", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const purged = await purgeEvalRunSensitiveData(deps.pool, request.currentUser!.id, id);
      return { ok: true, status: purged.status, purged_at: purged.purged_at };
    } catch (err) {
      return reply.status(404).send({ error: err instanceof Error ? err.message : "Run not found" });
    }
  });
}
