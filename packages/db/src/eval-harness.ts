import crypto from "node:crypto";
import type { Pool } from "pg";
import {
  type CreateEvalRunInput,
  type EvalReconciliationReport,
  type EvalScenarioKind,
  type EvalSupplyMode,
  type TagCounterScanResult,
} from "@mudu/contracts";
import { assertDomainAuthorizedForUrls } from "./domains.js";
import { getProjectById } from "./projects.js";
import { type HostLookupFn, type SafeHttpRequester, fetchWithSsrfGuard } from "./ssrf.js";

export interface EvalRunRecord {
  id: string;
  user_id: string;
  project_id: string | null;
  supply_mode: EvalSupplyMode;
  scenario_kind: EvalScenarioKind;
  target_origin: string;
  fixture_tag: string;
  run_salt: string | null;
  retention_ttl_hours: number;
  status: "running" | "completed" | "stopped" | "purged";
  stop_reason: string | null;
  created_at: Date;
  purged_at: Date | null;
}

export function detectInstalledCountersFromHtml(scannedUrl: string, httpStatus: number, html: string): TagCounterScanResult {
  const gaIds = new Set<string>();
  const gaRx = /\b(G-[A-Z0-9]{6,})\b/g;
  for (const m of html.matchAll(gaRx)) {
    if (m[1]) gaIds.add(m[1]);
  }
  const hasGtag = gaIds.size > 0 || /googletagmanager\.com\/gtag\/js|local-gtag\.js/i.test(html);
  const jetpack = /stats\.wp\.com|jetpack\.wordpress\.com/i.test(html);
  const histats = /histats\.com/i.test(html);
  const comscore = /scorecardresearch\.com|comscore\.com/i.test(html);
  const statcounter = /statcounter\.com\/counter/i.test(html);

  return {
    scanned_url: scannedUrl,
    http_status: httpStatus,
    google_analytics: { found: hasGtag, ids: [...gaIds] },
    wordpress_jetpack: { found: jetpack, ids: [] },
    histats: { found: histats, ids: [] },
    comscore: { found: comscore, ids: [] },
    statcounter: { found: statcounter, ids: [] },
  };
}

export async function scanVerifiedProjectCounters(
  pool: Pool,
  params: {
    userId: string;
    projectId: string;
    lookupHost?: HostLookupFn;
    requester?: SafeHttpRequester;
  },
): Promise<TagCounterScanResult> {
  const project = await getProjectById(pool, params.userId, params.projectId);
  if (!project) throw new Error("Project not found");
  const urls = (project.urls as { urls_1?: string[] }).urls_1 ?? [];
  const targetUrl = urls[0];
  if (!targetUrl) throw new Error("Project has no primary target URL");

  // Always enforce explicit tenant domain verification before outbound scan
  const dom = await assertDomainAuthorizedForUrls(pool, params.userId, project.verified_domain_id, [targetUrl]);
  const resp = await fetchWithSsrfGuard(targetUrl, {
    allowedDomains: [dom.domain_ascii],
    lookupHost: params.lookupHost,
    requester: params.requester,
  });
  return detectInstalledCountersFromHtml(resp.finalUrl, resp.status, resp.body);
}

export function hashIpWithSalt(runSalt: string, rawIp: string): string {
  return crypto.createHmac("sha256", runSalt).update(rawIp, "utf8").digest("hex");
}

export async function createEvalRun(
  pool: Pool,
  userId: string,
  input: CreateEvalRunInput,
): Promise<EvalRunRecord> {
  const runSalt = crypto.randomBytes(32).toString("hex");
  const res = await pool.query<EvalRunRecord>(
    `INSERT INTO eval_harness_runs (
       user_id, project_id, supply_mode, scenario_kind, target_origin, fixture_tag, run_salt, retention_ttl_hours
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      userId,
      input.project_id ?? null,
      input.supply_mode,
      input.scenario_kind,
      input.target_origin,
      input.fixture_tag,
      runSalt,
      input.retention_ttl_hours,
    ],
  );
  return res.rows[0]!;
}

export async function getEvalRun(pool: Pool, userId: string, runId: string): Promise<EvalRunRecord | null> {
  const res = await pool.query<EvalRunRecord>(
    "SELECT * FROM eval_harness_runs WHERE id = $1 AND user_id = $2",
    [runId, userId],
  );
  return res.rows[0] ?? null;
}

export async function listEvalRuns(pool: Pool, userId: string): Promise<Array<Omit<EvalRunRecord, "run_salt">>> {
  const res = await pool.query<Omit<EvalRunRecord, "run_salt">>(
    `SELECT id, user_id, project_id, supply_mode, scenario_kind, target_origin,
            fixture_tag, retention_ttl_hours, status, stop_reason, created_at, purged_at
     FROM eval_harness_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId],
  );
  return res.rows;
}

export async function updateEvalRunStatus(
  pool: Pool,
  runId: string,
  status: "running" | "completed" | "stopped" | "purged",
  stopReason?: string,
) {
  await pool.query(
    "UPDATE eval_harness_runs SET status = $2, stop_reason = COALESCE($3, stop_reason) WHERE id = $1",
    [runId, status, stopReason ?? null],
  );
}

export async function recordEvalOriginHit(
  pool: Pool,
  params: {
    runId: string;
    runSalt: string;
    rawIp: string;
    routePath: string;
    userAgent: string;
    httpStatus: number;
  },
) {
  const ipHmac = hashIpWithSalt(params.runSalt, params.rawIp);
  const signals: string[] = [];
  if (/headless|playwright|curl|python|axios|undici|node/i.test(params.userAgent)) {
    signals.push("automated_ua_token");
  }
  const hasBotUa = signals.length > 0;
  await pool.query(
    `INSERT INTO eval_origin_events (run_id, route_path, ip_hmac, has_bot_ua, header_automation_signals, http_status)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [params.runId, params.routePath, ipHmac, hasBotUa, signals, params.httpStatus],
  );
}

export async function recordEvalBrowserTelemetry(
  pool: Pool,
  params: {
    runId: string;
    probeSid: string;
    navigatorWebdriver: boolean;
    trustedEventRatio: number;
    scrollDepthPct: number;
    jsExecuted: boolean;
    localOutboundClicked: boolean;
    localFormSubmitted: boolean;
    signalFlags: string[];
  },
) {
  await pool.query(
    `INSERT INTO eval_browser_telemetry (
       run_id, probe_sid, navigator_webdriver, trusted_event_ratio, scroll_depth_pct,
       js_executed, local_outbound_clicked, local_form_submitted, signal_flags
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (run_id, probe_sid) DO UPDATE
       SET trusted_event_ratio = EXCLUDED.trusted_event_ratio,
           scroll_depth_pct = GREATEST(eval_browser_telemetry.scroll_depth_pct, EXCLUDED.scroll_depth_pct),
           local_outbound_clicked = eval_browser_telemetry.local_outbound_clicked OR EXCLUDED.local_outbound_clicked,
           local_form_submitted = eval_browser_telemetry.local_form_submitted OR EXCLUDED.local_form_submitted,
           signal_flags = EXCLUDED.signal_flags`,
    [
      params.runId,
      params.probeSid,
      params.navigatorWebdriver,
      params.trustedEventRatio,
      params.scrollDepthPct,
      params.jsExecuted,
      params.localOutboundClicked,
      params.localFormSubmitted,
      params.signalFlags,
    ],
  );
}

export async function recordEvalAnalyticsIngestion(
  pool: Pool,
  params: {
    runId: string;
    collectorKind: "local_ga4_mirror" | "ga4_debug_validation";
    eventName: string;
    clientId: string;
    userAgent: string;
    navigatorWebdriver?: boolean;
    trustedEventRatio?: number;
    assetStrippingDetected?: boolean;
    debugValidationValid?: boolean;
    collectorHttpStatus?: number;
  },
) {
  // Naive GA4 model: standard gtag JS script does not classify Chromium traffic as automated unless UA explicitly matches known public spider list
  const naiveFlagged = /googlebot|bingbot|crawler|spider/i.test(params.userAgent);

  // Signal-aware detector: combines webdriver flag, synthetic event ratio, headless UA, and missing subresources
  const reasons: string[] = [];
  if (params.navigatorWebdriver) reasons.push("navigator_webdriver");
  if (/headless|playwright|node|curl/i.test(params.userAgent)) reasons.push("automated_ua_token");
  if (params.trustedEventRatio !== undefined && params.trustedEventRatio < 0.5) reasons.push("low_isTrusted_ratio");
  if (params.assetStrippingDetected) reasons.push("missing_subresource_loads");

  const signalAwareFlagged = reasons.length > 0;

  await pool.query(
    `INSERT INTO eval_analytics_ingestion (
       run_id, collector_kind, event_name, client_id,
       naive_ga4_flagged_automated, signal_aware_flagged_automated,
       classification_reasons, debug_validation_valid, collector_http_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      params.runId,
      params.collectorKind,
      params.eventName,
      params.clientId,
      naiveFlagged,
      signalAwareFlagged,
      reasons,
      params.debugValidationValid ?? null,
      params.collectorHttpStatus ?? null,
    ],
  );
}

export async function buildEvalReconciliationReport(
  pool: Pool,
  userId: string,
  runId: string,
): Promise<EvalReconciliationReport> {
  const run = await getEvalRun(pool, userId, runId);
  if (!run) throw new Error("Evaluation run not found");

  const [origRes, brRes, anaRes] = await Promise.all([
    pool.query<{ cnt: string }>(
      "SELECT COUNT(*)::bigint AS cnt FROM eval_origin_events WHERE run_id = $1 AND http_status = 200",
      [runId],
    ),
    pool.query<{ cnt: string }>(
      "SELECT COUNT(DISTINCT probe_sid)::bigint AS cnt FROM eval_browser_telemetry WHERE run_id = $1",
      [runId],
    ),
    pool.query<{
      total: string;
      naive_unflagged: string;
      signal_detected: string;
      statuses: number[];
    }>(
      `SELECT COUNT(*)::bigint AS total,
              COUNT(*) FILTER (WHERE naive_ga4_flagged_automated = false)::bigint AS naive_unflagged,
              COUNT(*) FILTER (WHERE signal_aware_flagged_automated = true)::bigint AS signal_detected,
              COALESCE(ARRAY_AGG(DISTINCT collector_http_status) FILTER (WHERE collector_http_status IS NOT NULL), ARRAY[]::INTEGER[]) AS statuses
       FROM eval_analytics_ingestion WHERE run_id = $1 AND event_name = 'page_view'`,
      [runId],
    ),
  ]);

  const reasonCountsRes = await pool.query<{ reason: string; cnt: string }>(
    `SELECT r AS reason, COUNT(*)::bigint AS cnt
     FROM eval_analytics_ingestion, LATERAL unnest(classification_reasons) AS r
     WHERE run_id = $1 AND event_name = 'page_view'
     GROUP BY r`,
    [runId],
  );

  const originCount = Number(origRes.rows[0]?.cnt ?? 0);
  const browserCount = Number(brRes.rows[0]?.cnt ?? 0);
  const analyticsTotal = Number(anaRes.rows[0]?.total ?? 0);
  const naiveUnflagged = Number(anaRes.rows[0]?.naive_unflagged ?? 0);
  const signalDetected = Number(anaRes.rows[0]?.signal_detected ?? 0);

  const denomForRate = Math.max(originCount, browserCount, analyticsTotal, 1);
  const signalsObserved: Record<string, number> = {};
  for (const row of reasonCountsRes.rows) {
    signalsObserved[row.reason] = Number(row.cnt);
  }

  const notes: string[] = [];
  if (run.scenario_kind === "raw_http_no_js") {
    notes.push("Raw HTTP requests hit origin logs without JS execution; 0 GA collect requests were transmitted while origin logged raw HTTP hits.");
  } else if (naiveUnflagged > 0) {
    notes.push(
      `Naive JS-based GA4 model would miss ${naiveUnflagged}/${analyticsTotal} automated /g/collect transmissions unflagged; multi-signal evaluation flagged ${signalDetected}. Downstream GA4 bot filtering may drop flagged hits silently despite HTTP 2xx/204.`,
    );
  }
  if (run.purged_at) {
    notes.push("Volatile run_salt and per-request telemetry were purged for privacy minimization.");
  }

  return {
    run_id: run.id,
    supply_mode: run.supply_mode,
    scenario_kind: run.scenario_kind,
    status: run.status,
    purged_at: run.purged_at ? new Date(run.purged_at).toISOString() : null,
    denominators: {
      origin_http_200_html_requests: originCount,
      unique_probe_sid_sessions: browserCount,
      ga_collect_requests_observed: analyticsTotal,
      collector_http_statuses: anaRes.rows[0]?.statuses ?? [],
    },
    detection_analysis: {
      naive_ga4_ingested_unflagged: naiveUnflagged,
      naive_ga4_false_negative_rate: Number((naiveUnflagged / denomForRate).toFixed(4)),
      signal_aware_detected: signalDetected,
      signal_aware_detection_rate: Number((signalDetected / denomForRate).toFixed(4)),
      signals_observed: signalsObserved,
      summary_notes: notes,
    },
  };
}

export async function purgeEvalRunSensitiveData(pool: Pool, userId: string, runId: string) {
  const run = await getEvalRun(pool, userId, runId);
  if (!run) throw new Error("Evaluation run not found");

  await pool.query("DELETE FROM eval_origin_events WHERE run_id = $1", [runId]);
  await pool.query("DELETE FROM eval_browser_telemetry WHERE run_id = $1", [runId]);
  await pool.query("DELETE FROM eval_analytics_ingestion WHERE run_id = $1", [runId]);
  const res = await pool.query<EvalRunRecord>(
    `UPDATE eval_harness_runs
     SET run_salt = NULL, status = 'purged', purged_at = now()
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [runId, userId],
  );
  return res.rows[0]!;
}
