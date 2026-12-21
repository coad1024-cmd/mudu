import type { Redis } from "ioredis";
import type { IvtStatus, RuntimeParams } from "@mudu/contracts";
import { classifyClickIvt } from "@mudu/db";

export async function evaluateAdClickIvt(params: {
  redis: Redis;
  runtimeParams: RuntimeParams;
  subnetPrefix: string;
  isBotUa?: boolean;
  isWebdriver?: boolean;
  isDatacenterAsn?: boolean;
  clickRenderMs?: number;
  selfClickPublisher: boolean;
}): Promise<{ ivtStatus: IvtStatus; reason: string | null }> {
  const burstKey = `mudu:ivt:subnet:${params.subnetPrefix}`;
  const burstCount = await params.redis.incr(burstKey);
  if (burstCount === 1) {
    await params.redis.expire(burstKey, params.runtimeParams.AD_PACING_BUCKET_INTERVAL_SEC);
  }

  return classifyClickIvt({
    isBotUa: params.isBotUa,
    isWebdriver: params.isWebdriver,
    isDatacenterAsn: params.isDatacenterAsn,
    clickRenderMs: params.clickRenderMs,
    minClickRenderMs: params.runtimeParams.IVT_MIN_CLICK_RENDER_MS,
    subnetBurstCount: burstCount,
    subnetBurstCap: params.runtimeParams.IVT_SUBNET_BURST_CAP_PER_WINDOW,
    selfClickPublisher: params.selfClickPublisher,
  });
}
