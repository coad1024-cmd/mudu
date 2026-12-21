import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { z } from "zod";
import { type RuntimeParams } from "@mudu/contracts";
import {
  createApiKey,
  createSession,
  grantUserCredits,
  listApiKeys,
  registerUser,
  revokeApiKey,
  verifyUserCredentials,
} from "@mudu/db";
import { createControlPlaneAuthHook } from "../auth.js";

const AuthCredentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum(["advertiser", "publisher"]).optional(),
  country_code: z.string().length(2).optional(),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; redis: Redis; runtimeParams: RuntimeParams },
) {
  const requireAuth = createControlPlaneAuthHook(deps.pool);

  app.post("/v1/auth/register", async (request, reply) => {
    const parsed = AuthCredentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid registration payload" });
    }
    try {
      const user = await registerUser(deps.pool, {
        email: parsed.data.email,
        password: parsed.data.password,
        role: parsed.data.role,
        countryCode: parsed.data.country_code,
      });
      await grantUserCredits(deps.pool, {
        idempotencyKey: `welcome:${user.id}:economy`,
        userId: user.id,
        bucket: "economy",
        amount: 2000,
      });
      const sessionToken = await createSession(deps.pool, user.id);
      reply.setCookie("mudu_sid", sessionToken, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        maxAge: 86400 * 7,
      });
      return { user, session_token: sessionToken };
    } catch {
      return reply.status(409).send({ error: "Account email already registered" });
    }
  });

  app.post("/v1/auth/login", async (request, reply) => {
    const parsed = AuthCredentialsSchema.pick({ email: true, password: true }).safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Email and password required" });
    }
    const user = await verifyUserCredentials(deps.pool, parsed.data.email, parsed.data.password);
    if (!user) {
      return reply.status(401).send({ error: "Invalid email or password" });
    }
    const sessionToken = await createSession(deps.pool, user.id);
    reply.setCookie("mudu_sid", sessionToken, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      maxAge: 86400 * 7,
    });
    return { user, session_token: sessionToken };
  });

  app.get("/v1/auth/me", { preHandler: requireAuth }, async (request) => {
    return { user: request.currentUser };
  });

  app.get("/v1/api-keys", { preHandler: requireAuth }, async (request) => {
    return { items: await listApiKeys(deps.pool, request.currentUser!.id) };
  });

  app.post("/v1/api-keys", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z.object({ title: z.string().min(1).max(80) }).safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "API key title is required" });
    }
    const key = await createApiKey(deps.pool, request.currentUser!.id, parsed.data.title);
    return { key };
  });

  app.delete("/v1/api-keys/:id", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const revoked = await revokeApiKey(deps.pool, request.currentUser!.id, id);
    if (!revoked) return reply.status(404).send({ error: "API key not found" });
    return { ok: true };
  });

  app.post("/v1/ws/ticket", { preHandler: requireAuth }, async (request) => {
    const ticket = crypto.randomBytes(24).toString("hex");
    const ttl = deps.runtimeParams.WS_TICKET_TTL_SEC;
    await deps.redis.set(`mudu:ws_ticket:${ticket}`, request.currentUser!.id, "EX", ttl);
    return { ticket, expires_in_sec: ttl };
  });
}
