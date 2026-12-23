import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadRuntimeParams } from "@mudu/contracts";
import { createPool } from "@mudu/db";
import { runCrashRecoverySweep } from "./crash-sweeper.js";
import { runSyntheticSimulationTick } from "./mode-a-simulator.js";
import { runAuthorizedTestJob } from "./mode-b-runner.js";

export * from "./ssrf-guard.js";
export * from "./mode-a-simulator.js";
export * from "./mode-b-runner.js";
export * from "./crash-sweeper.js";
export * from "./eval-harness-runner.js";

export function startTestingWorkers() {
  const runtimeParams = loadRuntimeParams();
  const pool = createPool();
  const connection = new Redis(process.env.VALKEY_URL ?? "redis://127.0.0.1:6379", { maxRetriesPerRequest: null });

  const syntheticWorker = new Worker(
    "synthetic-telemetry",
    async (job) => {
      const { userId, projectId, hits, visits, bucketDate, gaMeasurementId } = job.data as {
        userId: string;
        projectId: string;
        hits: number;
        visits: number;
        bucketDate?: string;
        gaMeasurementId?: string;
      };
      return runSyntheticSimulationTick({
        pool,
        redis: connection,
        userId,
        projectId,
        hits,
        visits,
        bucketDate,
        gaMeasurementId,
      });
    },
    { connection },
  );

  const authorizedWorker = new Worker(
    "authorized-browser-load",
    async (job) => {
      const { userId, projectId, windowSlot, reservedUnits, allowedDomains } = job.data as {
        userId: string;
        projectId: string;
        windowSlot: string;
        reservedUnits: number;
        allowedDomains: string[];
      };
      return runAuthorizedTestJob({
        pool,
        redis: connection,
        runtimeParams,
        userId,
        projectId,
        windowSlot,
        reservedUnits,
        allowedDomains,
      });
    },
    { connection },
  );

  const sweepTimer = setInterval(() => {
    void runCrashRecoverySweep(pool).catch((err) => console.error("Crash sweep error:", err));
  }, runtimeParams.EXECUTION_LEASE_TTL_SEC * 1000);

  return {
    close: async () => {
      clearInterval(sweepTimer);
      await syntheticWorker.close();
      await authorizedWorker.close();
      await connection.quit();
      await pool.end();
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startTestingWorkers();
  console.log("@mudu/worker-testing started");
}
