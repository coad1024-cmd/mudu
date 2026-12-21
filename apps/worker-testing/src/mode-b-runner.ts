import crypto from "node:crypto";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import type { RuntimeParams } from "@mudu/contracts";
import {
  createReservedExecutionAttempt,
  getProjectById,
  recordAuthorizedTestSample,
  setProjectStatus,
  settleExecutionAttempt,
  transitionExecutionAttempt,
} from "@mudu/db";
import { type HostLookupFn, fetchWithSsrfGuard, resolveAndPinSafeTarget } from "./ssrf-guard.js";

export interface HttpStepExecutorResult {
  status: number;
  durationMs: number;
}

export type SafeJourneyExecutor = (params: {
  urls: string[];
  allowedDomains: string[];
  lookupHost?: HostLookupFn;
  killCheck: () => Promise<boolean>;
}) => Promise<HttpStepExecutorResult>;

export const defaultSafeHttpJourneyExecutor: SafeJourneyExecutor = async ({
  urls,
  allowedDomains,
  lookupHost,
  killCheck,
}) => {
  const started = Date.now();
  let lastStatus = 200;
  for (const url of urls) {
    if (await killCheck()) {
      throw new Error("ABORTED_BY_KILL_SWITCH");
    }
    const resp = await fetchWithSsrfGuard(url, { allowedDomains, lookupHost });
    lastStatus = resp.status;
    if (resp.status >= 500) {
      throw new Error(`TARGET_HTTP_${resp.status}`);
    }
  }
  return { status: lastStatus, durationMs: Date.now() - started };
};

export async function isKillSwitchActive(redis: Redis, projectId: string): Promise<boolean> {
  const [globalFlag, projectFlag] = await Promise.all([
    redis.get("mudu:kill:global"),
    redis.get(`mudu:kill:project:${projectId}`),
  ]);
  return globalFlag === "1" || projectFlag === "1";
}

export async function isCircuitBreakerOpen(redis: Redis, verifiedDomainId: string): Promise<boolean> {
  return (await redis.get(`mudu:breaker:open:${verifiedDomainId}`)) === "1";
}

export async function recordTargetFailureForBreaker(
  redis: Redis,
  verifiedDomainId: string,
  params: RuntimeParams,
): Promise<{ tripped: boolean; count: number }> {
  const countKey = `mudu:breaker:fail:${verifiedDomainId}`;
  const count = await redis.incr(countKey);
  if (count === 1) {
    await redis.expire(countKey, params.TARGET_BREAKER_WINDOW_SEC);
  }
  if (count >= params.TARGET_BREAKER_FAILURE_THRESHOLD) {
    await redis.set(`mudu:breaker:open:${verifiedDomainId}`, "1", "EX", params.TARGET_BREAKER_COOLDOWN_SEC);
    return { tripped: true, count };
  }
  return { tripped: false, count };
}

/**
 * Executes an ephemeral Playwright journey where EVERY subresource & redirect request
 * runs through resolveAndPinSafeTarget via page.route before Chromium touches a socket.
 */
export async function executePlaywrightSafeJourney(opts: {
  urls: string[];
  allowedDomains: string[];
  lookupHost?: HostLookupFn;
  killCheck: () => Promise<boolean>;
}): Promise<HttpStepExecutorResult> {
  const { chromium } = await import("playwright");
  const started = Date.now();
  const browser = await chromium.launch({ headless: true });
  let lastStatus = 200;
  try {
    const context = await browser.newContext();
    await context.route("**/*", async (route) => {
      try {
        await resolveAndPinSafeTarget(route.request().url(), {
          allowedDomains: opts.allowedDomains,
          lookupHost: opts.lookupHost,
        });
        await route.continue();
      } catch {
        await route.abort("accessdenied");
      }
    });
    const page = await context.newPage();
    for (const url of opts.urls) {
      if (await opts.killCheck()) {
        throw new Error("ABORTED_BY_KILL_SWITCH");
      }
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 10000 });
      lastStatus = response?.status() ?? 0;
      if (lastStatus >= 500) {
        throw new Error(`TARGET_HTTP_${lastStatus}`);
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }
  return { status: lastStatus, durationMs: Date.now() - started };
}

export async function runAuthorizedTestJob(params: {
  pool: Pool;
  redis: Redis;
  runtimeParams: RuntimeParams;
  userId: string;
  projectId: string;
  windowSlot: string;
  reservedUnits: number;
  allowedDomains: string[];
  workerInstanceId?: string;
  lookupHost?: HostLookupFn;
  executor?: SafeJourneyExecutor;
}) {
  const project = await getProjectById(params.pool, params.userId, params.projectId);
  if (!project || project.supply_mode !== "authorized_test") {
    throw new Error("Authorized testing project not found");
  }
  if (project.status !== "active" || project.kill_switch || (await isKillSwitchActive(params.redis, project.id))) {
    return { status: "aborted_paused_or_killed" as const };
  }
  if (project.verified_domain_id && (await isCircuitBreakerOpen(params.redis, project.verified_domain_id))) {
    return { status: "aborted_circuit_breaker_open" as const };
  }

  const urlsObj = project.urls as { urls_1?: string[]; urls_2?: string[]; urls_3?: string[] };
  const journeyUrls = [...(urlsObj.urls_1 ?? []), ...(urlsObj.urls_2 ?? []), ...(urlsObj.urls_3 ?? [])];

  const attempt = await createReservedExecutionAttempt(params.pool, {
    userId: params.userId,
    projectId: project.id,
    windowSlot: params.windowSlot,
    reservedUnits: params.reservedUnits,
    bucket: "testing_cu",
    maxAttemptsPerSlot: params.runtimeParams.MAX_ATTEMPTS_PER_SLOT,
  });

  await transitionExecutionAttempt(params.pool, {
    attemptId: attempt.id,
    toState: "lease_acquired",
    workerInstanceId: params.workerInstanceId ?? "worker-testing-1",
    leaseTtlSec: params.runtimeParams.EXECUTION_LEASE_TTL_SEC,
  });

  await transitionExecutionAttempt(params.pool, {
    attemptId: attempt.id,
    toState: "executing_external",
    leaseTtlSec: params.runtimeParams.EXECUTION_LEASE_TTL_SEC,
  });

  const executor = params.executor ?? defaultSafeHttpJourneyExecutor;
  try {
    const res = await executor({
      urls: journeyUrls,
      allowedDomains: params.allowedDomains,
      lookupHost: params.lookupHost,
      killCheck: () => isKillSwitchActive(params.redis, project.id),
    });

    await recordAuthorizedTestSample(params.pool, {
      projectId: project.id,
      attemptId: attempt.id,
      eventId: crypto.randomUUID(),
      bucketDate: new Date().toISOString().slice(0, 10),
      hits: journeyUrls.length,
      visits: 1,
      durationMs: res.durationMs,
      httpStatus: res.status,
    });

    await transitionExecutionAttempt(params.pool, {
      attemptId: attempt.id,
      toState: "succeeded",
      outcomeNote: `http_${res.status}`,
    });
    const settled = await settleExecutionAttempt(params.pool, attempt.id);
    return { status: "succeeded" as const, attemptId: attempt.id, settled };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (project.verified_domain_id && msg.startsWith("TARGET_HTTP_")) {
      const br = await recordTargetFailureForBreaker(params.redis, project.verified_domain_id, params.runtimeParams);
      if (br.tripped) {
        await setProjectStatus(params.pool, params.userId, project.id, "degraded_backoff");
      }
    }
    await transitionExecutionAttempt(params.pool, {
      attemptId: attempt.id,
      toState: "failed",
      outcomeNote: msg,
    });
    const settled = await settleExecutionAttempt(params.pool, attempt.id);
    return { status: "failed_refunded" as const, attemptId: attempt.id, reason: msg, settled };
  }
}
