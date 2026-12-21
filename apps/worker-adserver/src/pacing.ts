import type { Redis } from "ioredis";
import type { RuntimeParams } from "@mudu/contracts";

/**
 * Atomic Valkey token-bucket campaign pacing matching calibrated bucket intervals
 * (`AD_PACING_BUCKET_INTERVAL_SEC`) and day/hour schedule weights.
 */
export async function allocatePacingToken(params: {
  redis: Redis;
  runtimeParams: RuntimeParams;
  projectId: string;
  dailyBudgetTokens: number;
  dayWeightPct?: number;
  hourWeightPct?: number;
  nowMs?: number;
}): Promise<{ allowed: boolean; bucketKey: string; remainingInBucket: number; bucketAllowance: number }> {
  const now = params.nowMs ?? Date.now();
  const intervalMs = params.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC * 1000;
  const bucketsPerDay = Math.max(1, Math.floor(86400 / params.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC));
  const slotId = Math.floor(now / intervalMs);
  const weightFactor = ((params.dayWeightPct ?? 100) / 100) * ((params.hourWeightPct ?? 100) / 100);
  const bucketAllowance = Math.max(1, Math.round((params.dailyBudgetTokens / bucketsPerDay) * weightFactor));

  const bucketKey = `mudu:pacing:${params.projectId}:${slotId}`;
  const used = await params.redis.incr(bucketKey);
  if (used === 1) {
    await params.redis.expire(bucketKey, params.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC * 2);
  }
  const allowed = used <= bucketAllowance;
  return {
    allowed,
    bucketKey,
    remainingInBucket: Math.max(0, bucketAllowance - used),
    bucketAllowance,
  };
}
