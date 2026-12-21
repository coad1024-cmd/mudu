import { Redis } from "ioredis";
import { loadRuntimeParams } from "@mudu/contracts";
import { createPool, runMigrations } from "@mudu/db";
import { buildApiApp } from "./app.js";

async function start() {
  const runtimeParams = loadRuntimeParams();
  const pool = createPool(process.env.DATABASE_URL);
  await runMigrations(pool);
  const valkeyUrl = process.env.VALKEY_URL ?? "redis://127.0.0.1:6379";
  const redis = new Redis(valkeyUrl, { maxRetriesPerRequest: null });

  const app = await buildApiApp({ pool, redis, valkeyUrl, runtimeParams });
  const port = Number(process.env.API_PORT ?? 3001);
  const host = process.env.API_HOST ?? "0.0.0.0";
  await app.listen({ port, host });
  console.log(`Mudu API listening on http://${host}:${port}`);
}

start().catch((err) => {
  console.error("Failed to start @mudu/api:", err);
  process.exit(1);
});
