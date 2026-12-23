import Fastify from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import fastifyWebsocket from "@fastify/websocket";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { type RuntimeParams, createTestRuntimeParams } from "@mudu/contracts";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBillingRoutes } from "./routes/billing.js";
import { registerEvalRoutes } from "./routes/eval.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerPublisherRoutes } from "./routes/publisher.js";
import { registerSeoRoutes } from "./routes/seo.js";
import { registerV2Routes } from "./routes/v2.js";
import { registerWsRoutes } from "./routes/ws.js";

export interface ApiAppOptions {
  pool: Pool;
  redis: Redis;
  valkeyUrl: string;
  runtimeParams?: RuntimeParams;
  stripeWebhookSecret?: string;
  paypalWebhookSecret?: string;
  adTokenHmacSecret?: string;
  oauthKmsMasterKeyHex?: string;
}

export async function buildApiApp(opts: ApiAppOptions) {
  const runtimeParams = opts.runtimeParams ?? createTestRuntimeParams();
  const app = Fastify({ logger: false });

  // Preserve exact raw JSON body string for HMAC webhook signature verification
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body: string, done) => {
    req.rawBodyString = body;
    try {
      done(null, body ? JSON.parse(body) : {});
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  await app.register(fastifyCors, {
    origin: true,
    credentials: true,
  });
  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);

  app.get("/health", async () => ({ status: "ok", service: "mudu-api" }));

  registerV2Routes(app, { pool: opts.pool, redis: opts.redis });
  registerAuthRoutes(app, { pool: opts.pool, redis: opts.redis, runtimeParams });
  registerProjectRoutes(app, { pool: opts.pool, redis: opts.redis, runtimeParams });
  registerEvalRoutes(app, { pool: opts.pool });
  registerBillingRoutes(app, {
    pool: opts.pool,
    stripeWebhookSecret: opts.stripeWebhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_local_dev_placeholder",
    paypalWebhookSecret: opts.paypalWebhookSecret ?? process.env.PAYPAL_WEBHOOK_SECRET ?? "paypal_local_dev_placeholder",
  });
  registerPublisherRoutes(app, {
    pool: opts.pool,
    redis: opts.redis,
    runtimeParams,
    adTokenHmacSecret: opts.adTokenHmacSecret ?? process.env.AD_TOKEN_HMAC_SECRET ?? "dev-ad-hmac-secret-placeholder-32b",
  });
  registerSeoRoutes(app, {
    pool: opts.pool,
    oauthKmsMasterKeyHex:
      opts.oauthKmsMasterKeyHex ??
      process.env.OAUTH_KMS_MASTER_KEY_HEX ??
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  });
  registerWsRoutes(app, { redis: opts.redis, valkeyUrl: opts.valkeyUrl });

  return app;
}
