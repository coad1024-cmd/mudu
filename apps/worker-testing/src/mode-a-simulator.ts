import crypto from "node:crypto";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import { WsProjectEventSchema } from "@mudu/contracts";
import { recordSyntheticTelemetry } from "@mudu/db";

export async function runSyntheticSimulationTick(params: {
  pool: Pool;
  redis: Redis;
  userId: string;
  projectId: string;
  hits: number;
  visits: number;
  bucketDate?: string;
  gaMeasurementId?: string;
  eventId?: string;
}) {
  const bucketDate = params.bucketDate ?? new Date().toISOString().slice(0, 10);
  const eventId = params.eventId ?? crypto.randomUUID();

  const res = await recordSyntheticTelemetry(params.pool, {
    projectId: params.projectId,
    eventId,
    bucketDate,
    hits: params.hits,
    visits: params.visits,
    meta: {
      supply_mode: "synthetic",
      ga_validation_endpoint: params.gaMeasurementId ? "https://www.google-analytics.com/debug/mp/collect" : null,
    },
  });

  if (res.inserted) {
    const frame = WsProjectEventSchema.parse({
      event: "realtime.updated",
      project_id: params.projectId,
      supply_mode: "synthetic",
      revision: Date.now(),
      payload: {
        traffic_type: "hits",
        hits: params.hits,
        visits: params.visits,
      },
    });
    await params.redis.publish(`mudu:ws:user:${params.userId}`, JSON.stringify(frame));
  }

  return { inserted: res.inserted, eventId };
}
