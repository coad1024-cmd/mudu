import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadRuntimeParams } from "@mudu/contracts";
import { createPool, maturePublisherEarnings } from "@mudu/db";

export * from "./pacing.js";
export * from "./ivt-filter.js";
export * from "./backlink-monitor.js";

export function startAdServerWorkers() {
  const runtimeParams = loadRuntimeParams();
  const pool = createPool();
  const connection = new Redis(process.env.VALKEY_URL ?? "redis://127.0.0.1:6379", { maxRetriesPerRequest: null });

  const maturationTimer = setInterval(() => {
    void maturePublisherEarnings(pool, runtimeParams.PUBLISHER_EARNINGS_HOLD_DAYS).catch((err) =>
      console.error("Publisher maturation error:", err),
    );
  }, 60 * 1000);

  const worker = new Worker(
    "gsc-dataforseo-backlink-sync",
    async (job) => {
      if (job.name === "mature-publisher-earnings") {
        const matured = await maturePublisherEarnings(pool, runtimeParams.PUBLISHER_EARNINGS_HOLD_DAYS);
        return { matured };
      }
      return { ok: true };
    },
    { connection },
  );

  return {
    close: async () => {
      clearInterval(maturationTimer);
      await worker.close();
      await connection.quit();
      await pool.end();
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startAdServerWorkers();
  console.log("@mudu/worker-adserver started");
}
