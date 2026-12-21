import crypto from "node:crypto";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import { createTestRuntimeParams } from "@mudu/contracts";
import { createApiKey, createPool, registerUser, runMigrations } from "@mudu/db";
import { buildApiApp } from "../../apps/api/src/app.js";

export const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://mudu:mudu_dev_password@127.0.0.1:5432/mudu";
export const TEST_VALKEY_URL = process.env.VALKEY_URL ?? "redis://127.0.0.1:6379";

export async function createTestHarness() {
  const pool: Pool = createPool(TEST_DATABASE_URL);
  await runMigrations(pool);
  const redis = new Redis(TEST_VALKEY_URL, { maxRetriesPerRequest: null });
  const runtimeParams = createTestRuntimeParams();
  const app = await buildApiApp({
    pool,
    redis,
    valkeyUrl: TEST_VALKEY_URL,
    runtimeParams,
    stripeWebhookSecret: "whsec_test_secret",
    paypalWebhookSecret: "paypal_test_secret",
    adTokenHmacSecret: "0123456789abcdef0123456789abcdef",
    oauthKmsMasterKeyHex: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  });
  await app.ready();

  return {
    pool,
    redis,
    runtimeParams,
    app,
    async createUserWithKey(role: "advertiser" | "publisher" = "advertiser") {
      const email = `test_${crypto.randomBytes(8).toString("hex")}@mudu.test`;
      const user = await registerUser(pool, { email, password: "StrongPassword123!", role });
      const apiKey = await createApiKey(pool, user.id, "Test Key");
      return { user, rawApiKey: apiKey.rawKey };
    },
    async close() {
      await app.close();
      await redis.quit();
      await pool.end();
    },
  };
}
