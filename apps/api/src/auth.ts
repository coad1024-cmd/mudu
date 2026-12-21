import type { FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { type UserRecord, resolveApiKeyUser, resolveSessionUser } from "@mudu/db";

declare module "fastify" {
  interface FastifyRequest {
    currentUser?: UserRecord;
    rawBodyString?: string;
  }
}

export async function enforceRateLimit(
  redis: Redis,
  key: string,
  limitPerMinute = 120,
): Promise<{ allowed: boolean; remaining: number }> {
  const count = await redis.incr(`mudu:rl:${key}`);
  if (count === 1) {
    await redis.expire(`mudu:rl:${key}`, 60);
  }
  return { allowed: count <= limitPerMinute, remaining: Math.max(0, limitPerMinute - count) };
}

export function createApiKeyAuthHook(pool: Pool, redis: Redis, methodForError: (req: FastifyRequest) => string) {
  return async function apiKeyAuth(request: FastifyRequest, reply: FastifyReply) {
    const rawHeader = request.headers["api_key"];
    const apiKey = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!apiKey || typeof apiKey !== "string") {
      return reply.status(401).send({
        method: methodForError(request),
        error: "Missing or invalid API_KEY",
      });
    }
    const rl = await enforceRateLimit(redis, `v2:${apiKey.slice(0, 12)}`, 180);
    if (!rl.allowed) {
      return reply.status(429).send({
        method: methodForError(request),
        error: "Rate limit exceeded",
      });
    }
    const user = await resolveApiKeyUser(pool, apiKey);
    if (!user) {
      return reply.status(401).send({
        method: methodForError(request),
        error: "Invalid or revoked API_KEY",
      });
    }
    request.currentUser = user;
  };
}

export function createControlPlaneAuthHook(pool: Pool) {
  return async function controlAuth(request: FastifyRequest, reply: FastifyReply) {
    const bearer = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    const cookieToken = request.cookies?.mudu_sid;

    let user: UserRecord | null = null;
    if (cookieToken) {
      user = await resolveSessionUser(pool, cookieToken);
    }
    if (!user && bearer) {
      user = (await resolveSessionUser(pool, bearer)) ?? (await resolveApiKeyUser(pool, bearer));
    }
    if (!user) {
      return reply.status(401).send({ error: "Authentication required" });
    }
    request.currentUser = user;
  };
}
