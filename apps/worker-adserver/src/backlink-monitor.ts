import type { Pool } from "pg";
import type { RuntimeParams } from "@mudu/contracts";
import { recordBacklinkSnapshot } from "@mudu/db";

export async function checkBacklinkMonitorTarget(params: {
  pool: Pool;
  monitorId: string;
  expectedTargetUrl: string;
  fetcher: () => Promise<{ status: number; html: string }>;
  runtimeParams: RuntimeParams;
}) {
  const res = await params.fetcher();
  const escapedTarget = params.expectedTargetUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const anchorRx = new RegExp(`<a\\b([^>]*href=["']${escapedTarget}["'][^>]*)>(.*?)</a>`, "is");
  const match = anchorRx.exec(res.html);
  const relMatch = match?.[1]?.match(/rel=["']([^"']+)["']/i);
  const relAttributes = relMatch?.[1] ? relMatch[1].split(/\s+/).filter(Boolean) : [];
  const anchorTextObserved = match?.[2] ? match[2].replace(/<[^>]+>/g, "").trim() : null;

  return recordBacklinkSnapshot(params.pool, {
    monitorId: params.monitorId,
    httpStatus: res.status,
    targetLinkPresent: Boolean(match),
    relAttributes,
    anchorTextObserved,
  });
}
