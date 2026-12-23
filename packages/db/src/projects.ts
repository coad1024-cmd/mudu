import crypto from "node:crypto";
import type { Pool } from "pg";
import {
  type CreateProjectInput,
  type PartitionedProjectStatsResponse,
  type ProjectStatus,
  type ProjectStatsSeriesPoint,
  type SingleModeProjectStatsResponse,
  type SupplyMode,
  type V2ModifyWebsiteTrafficProject,
  type V2WebsiteTrafficProject,
  SUPPLY_MODES,
  normalizeYesNoFlag,
} from "@mudu/contracts";
import { assertDomainAuthorizedForUrls } from "./domains.js";

export interface ProjectRecord {
  id: string;
  unique_key: string;
  user_id: string;
  verified_domain_id: string | null;
  product_kind: string;
  supply_mode: SupplyMode;
  tier: "economy" | "pro" | "expert";
  title: string;
  status: ProjectStatus;
  kill_switch: boolean;
  speed: number;
  schedule: Record<string, unknown>;
  targeting: Record<string, unknown>;
  behavior: Record<string, unknown>;
  urls: Record<string, unknown>;
  config_extra: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

export class ModeMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModeMismatchError";
  }
}

export async function createProject(
  pool: Pool,
  userId: string,
  input: CreateProjectInput,
): Promise<ProjectRecord> {
  if (input.supply_mode === "authorized_test") {
    const allUrls = [...input.urls_1, ...input.urls_2, ...input.urls_3, ...(input.rss_feed ? [input.rss_feed] : [])];
    await assertDomainAuthorizedForUrls(pool, userId, input.verified_domain_id, allUrls);
  }

  const uniqueKey = `md_${crypto.randomBytes(10).toString("hex")}`;
  const urls = {
    urls_1: input.urls_1,
    urls_2: input.urls_2,
    urls_3: input.urls_3,
    rss_feed: input.rss_feed ?? null,
  };
  const schedule = {
    day_of_week_weights: input.day_of_week_weights,
    hourly_weights: input.hourly_weights ?? null,
  };
  const targeting = {
    traffic_type: input.traffic_type,
    keywords: input.keywords,
    referrers: input.referrers,
    social_links: input.social_links,
    languages: input.languages,
    geo_type: input.geo_type,
    geo_targets: input.geo_targets,
    geo_cities: input.geo_cities,
    accept_language: input.accept_language ?? null,
    utm_source: input.utm_source ?? null,
    utm_medium: input.utm_medium ?? null,
    utm_campaign: input.utm_campaign ?? null,
    utm_content: input.utm_content ?? null,
    utm_term: input.utm_term ?? null,
  };
  const behavior = {
    bounce_rate: input.bounce_rate,
    return_rate: input.return_rate,
    desktop_rate: input.desktop_rate,
    time_on_page: input.time_on_page,
    click_outbound_events: input.click_outbound_events,
    form_submit_events: input.form_submit_events,
    scroll_events: input.scroll_events,
  };

  const res = await pool.query<ProjectRecord>(
    `INSERT INTO projects (
       unique_key, user_id, verified_domain_id, product_kind, supply_mode, tier, title,
       speed, schedule, targeting, behavior, urls
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb)
     RETURNING *`,
    [
      uniqueKey,
      userId,
      input.verified_domain_id ?? null,
      input.product_kind,
      input.supply_mode,
      input.tier,
      input.title,
      input.speed,
      JSON.stringify(schedule),
      JSON.stringify(targeting),
      JSON.stringify(behavior),
      JSON.stringify(urls),
    ],
  );
  return res.rows[0]!;
}

export async function getProjectByUniqueKey(pool: Pool, userId: string, uniqueKey: string): Promise<ProjectRecord | null> {
  const res = await pool.query<ProjectRecord>(
    "SELECT * FROM projects WHERE user_id = $1 AND unique_key = $2 AND status <> 'deleted'",
    [userId, uniqueKey],
  );
  return res.rows[0] ?? null;
}

export async function getProjectById(pool: Pool, userId: string, projectId: string): Promise<ProjectRecord | null> {
  const res = await pool.query<ProjectRecord>(
    "SELECT * FROM projects WHERE user_id = $1 AND id = $2 AND status <> 'deleted'",
    [userId, projectId],
  );
  return res.rows[0] ?? null;
}

export async function listProjects(pool: Pool, userId: string, supplyMode?: SupplyMode): Promise<ProjectRecord[]> {
  if (supplyMode) {
    const res = await pool.query<ProjectRecord>(
      "SELECT * FROM projects WHERE user_id = $1 AND supply_mode = $2 AND status <> 'deleted' ORDER BY created_at DESC",
      [userId, supplyMode],
    );
    return res.rows;
  }
  const res = await pool.query<ProjectRecord>(
    "SELECT * FROM projects WHERE user_id = $1 AND status <> 'deleted' ORDER BY created_at DESC",
    [userId],
  );
  return res.rows;
}

export async function listFilteredV2ProjectIds(
  pool: Pool,
  userId: string,
  filters: Array<{ field: string; operator: "equal" | "contain"; value: string }> = [],
  supplyMode?: SupplyMode,
): Promise<string[]> {
  const rows = await listProjects(pool, userId, supplyMode);
  return rows
    .filter((row) => {
      const v2 = projectRecordToV2(row);
      return filters.every((f) => {
        const raw = (v2 as Record<string, unknown>)[f.field];
        if (raw === undefined || raw === null) return false;
        const candidate = String(raw);
        return f.operator === "equal" ? candidate === f.value : candidate.includes(f.value);
      });
    })
    .map((r) => r.unique_key);
}

export async function modifyV2Project(
  pool: Pool,
  userId: string,
  patch: V2ModifyWebsiteTrafficProject,
): Promise<ProjectRecord> {
  const existing = await getProjectByUniqueKey(pool, userId, patch.unique_id);
  if (!existing) {
    throw new Error("Project not found");
  }
  if (patch.supply_mode && patch.supply_mode !== existing.supply_mode) {
    throw new ModeMismatchError(`projects.supply_mode is immutable ('${existing.supply_mode}') and cannot be altered`);
  }

  const nextUrls = { ...existing.urls };
  if (patch["urls-1"] !== undefined) nextUrls.urls_1 = patch["urls-1"].split(/\r?\n/).filter(Boolean);
  if (patch["urls-2"] !== undefined) nextUrls.urls_2 = patch["urls-2"].split(/\r?\n/).filter(Boolean);
  if (patch["urls-3"] !== undefined) nextUrls.urls_3 = patch["urls-3"].split(/\r?\n/).filter(Boolean);
  if (patch.rss_feed !== undefined) nextUrls.rss_feed = patch.rss_feed;

  if (existing.supply_mode === "authorized_test") {
    const urlsCheck = [
      ...((nextUrls.urls_1 as string[] | undefined) ?? []),
      ...((nextUrls.urls_2 as string[] | undefined) ?? []),
      ...((nextUrls.urls_3 as string[] | undefined) ?? []),
    ];
    await assertDomainAuthorizedForUrls(pool, userId, existing.verified_domain_id, urlsCheck);
  }

  const nextTargeting = {
    ...existing.targeting,
    ...(patch.traffic_type ? { traffic_type: patch.traffic_type } : {}),
    ...(patch.keywords !== undefined ? { keywords: patch.keywords.split(/\r?\n/).filter(Boolean) } : {}),
    ...(patch.referrers !== undefined ? { referrers: patch.referrers.split(/\r?\n/).filter(Boolean) } : {}),
    ...(patch.social_links !== undefined ? { social_links: patch.social_links.split(/\r?\n/).filter(Boolean) } : {}),
    ...(patch.languages !== undefined ? { languages: patch.languages.split(/\r?\n/).filter(Boolean) } : {}),
    ...(patch.geo_type ? { geo_type: patch.geo_type } : {}),
    ...(patch.geo !== undefined ? { geo_targets: patch.geo.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
  };
  const nextBehavior = {
    ...existing.behavior,
    ...(patch.bounce_rate !== undefined ? { bounce_rate: patch.bounce_rate } : {}),
    ...(patch.return_rate !== undefined ? { return_rate: patch.return_rate } : {}),
    ...(patch.desktop_rate !== undefined ? { desktop_rate: patch.desktop_rate } : {}),
    ...(patch.time_on_page ? { time_on_page: patch.time_on_page } : {}),
    ...(patch.click_outbound_events !== undefined ? { click_outbound_events: patch.click_outbound_events } : {}),
    ...(patch.form_submit_events !== undefined ? { form_submit_events: patch.form_submit_events } : {}),
    ...(patch.scroll_events !== undefined ? { scroll_events: patch.scroll_events } : {}),
  };
  const nextExtra = {
    ...existing.config_extra,
    ...(patch.auto_renew !== undefined ? { auto_renew: normalizeYesNoFlag(patch.auto_renew) } : {}),
    ...(patch.shortener !== undefined ? { shortener: patch.shortener } : {}),
    ...(patch.ga_id !== undefined ? { ga_id: patch.ga_id } : {}),
  };

  const res = await pool.query<ProjectRecord>(
    `UPDATE projects
     SET title = COALESCE($3, title),
         speed = COALESCE($4, speed),
         urls = $5::jsonb,
         targeting = $6::jsonb,
         behavior = $7::jsonb,
         config_extra = $8::jsonb,
         updated_at = now()
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [
      existing.id,
      userId,
      patch.title ?? null,
      patch.speed ?? null,
      JSON.stringify(nextUrls),
      JSON.stringify(nextTargeting),
      JSON.stringify(nextBehavior),
      JSON.stringify(nextExtra),
    ],
  );
  return res.rows[0]!;
}

export function projectRecordToV2(row: ProjectRecord): V2WebsiteTrafficProject {
  const urls = row.urls as { urls_1?: string[]; urls_2?: string[]; urls_3?: string[]; rss_feed?: string | null };
  const targeting = row.targeting as {
    traffic_type?: V2WebsiteTrafficProject["traffic_type"];
    keywords?: string[];
    referrers?: string[];
    social_links?: string[];
    languages?: string[];
    geo_type?: V2WebsiteTrafficProject["geo_type"];
    geo_targets?: string[];
  };
  const behavior = row.behavior as {
    bounce_rate?: number;
    return_rate?: number;
    desktop_rate?: number;
    time_on_page?: V2WebsiteTrafficProject["time_on_page"];
    click_outbound_events?: number;
    form_submit_events?: number;
    scroll_events?: number;
  };
  const extra = row.config_extra as { auto_renew?: boolean; shortener?: string; ga_id?: string };
  return {
    unique_id: row.unique_key,
    created_at: Math.floor(new Date(row.created_at).getTime() / 1000),
    title: row.title,
    speed: row.speed,
    "urls-1": (urls.urls_1 ?? []).join("\n"),
    "urls-2": (urls.urls_2 ?? []).join("\n"),
    "urls-3": (urls.urls_3 ?? []).join("\n"),
    traffic_type: targeting.traffic_type ?? "direct",
    keywords: (targeting.keywords ?? []).join("\n"),
    referrers: (targeting.referrers ?? []).join("\n"),
    social_links: (targeting.social_links ?? []).join("\n"),
    languages: (targeting.languages ?? []).join("\n"),
    bounce_rate: behavior.bounce_rate ?? 0,
    return_rate: behavior.return_rate ?? 0,
    click_outbound_events: behavior.click_outbound_events ?? 0,
    form_submit_events: behavior.form_submit_events ?? 0,
    scroll_events: behavior.scroll_events ?? 0,
    time_on_page: behavior.time_on_page ?? "30sec",
    desktop_rate: behavior.desktop_rate ?? 60,
    auto_renew: extra.auto_renew ? "true" : "false",
    geo_type: targeting.geo_type ?? "global",
    geo: (targeting.geo_targets ?? []).join(","),
    shortener: extra.shortener,
    rss_feed: urls.rss_feed ?? undefined,
    ga_id: extra.ga_id,
    supply_mode: row.supply_mode,
  };
}

export async function setProjectStatus(
  pool: Pool,
  userId: string,
  projectId: string,
  status: ProjectStatus,
): Promise<ProjectRecord | null> {
  const res = await pool.query<ProjectRecord>(
    "UPDATE projects SET status = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING *",
    [projectId, userId, status],
  );
  return res.rows[0] ?? null;
}

export async function setProjectKillSwitch(
  pool: Pool,
  userId: string,
  projectId: string,
  killSwitch: boolean,
): Promise<ProjectRecord | null> {
  const res = await pool.query<ProjectRecord>(
    "UPDATE projects SET kill_switch = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING *",
    [projectId, userId, killSwitch],
  );
  return res.rows[0] ?? null;
}

export async function recordSyntheticTelemetry(
  pool: Pool,
  params: { projectId: string; eventId: string; bucketDate: string; hits: number; visits: number; meta?: Record<string, unknown> },
): Promise<{ inserted: boolean }> {
  const res = await pool.query(
    `INSERT INTO telemetry_synthetic_events (project_id, supply_mode, event_id, bucket_date, hits, visits, meta)
     SELECT id, 'synthetic', $2, $3::date, $4, $5, $6::jsonb
     FROM projects WHERE id = $1 AND supply_mode = 'synthetic'
     ON CONFLICT (project_id, event_id, bucket_date) DO NOTHING
     RETURNING id`,
    [params.projectId, params.eventId, params.bucketDate, params.hits, params.visits, JSON.stringify(params.meta ?? {})],
  );
  return { inserted: (res.rowCount ?? 0) > 0 };
}

export async function recordAuthorizedTestSample(
  pool: Pool,
  params: {
    projectId: string;
    attemptId?: string;
    eventId: string;
    bucketDate: string;
    hits: number;
    visits: number;
    durationMs: number;
    httpStatus: number;
  },
): Promise<{ inserted: boolean; runId: string }> {
  const runRes = await pool.query<{ id: string }>(
    `INSERT INTO telemetry_test_runs (project_id, supply_mode, attempt_id, status)
     SELECT id, 'authorized_test', $2, 'completed' FROM projects WHERE id = $1 AND supply_mode = 'authorized_test'
     RETURNING id`,
    [params.projectId, params.attemptId ?? null],
  );
  if (runRes.rows.length === 0) {
    throw new ModeMismatchError("Project is not configured for supply_mode = 'authorized_test'");
  }
  const runId = runRes.rows[0]!.id;
  const sampleRes = await pool.query(
    `INSERT INTO telemetry_test_samples (
       test_run_id, project_id, supply_mode, event_id, bucket_date, hits, visits, duration_ms, http_status
     )
     VALUES ($1, $2, 'authorized_test', $3, $4::date, $5, $6, $7, $8)
     ON CONFLICT (project_id, event_id, bucket_date) DO NOTHING
     RETURNING id`,
    [runId, params.projectId, params.eventId, params.bucketDate, params.hits, params.visits, params.durationMs, params.httpStatus],
  );
  return { inserted: (sampleRes.rowCount ?? 0) > 0, runId };
}

async function queryModeSeries(
  pool: Pool,
  userId: string,
  mode: SupplyMode,
  from: string,
  to: string,
  projectId?: string,
): Promise<ProjectStatsSeriesPoint[]> {
  const filterProject = projectId ? "AND p.id = $4" : "";
  const args = projectId ? [userId, from, to, projectId] : [userId, from, to];

  if (mode === "synthetic") {
    const res = await pool.query<{ date: string; hits: string; visits: string }>(
      `SELECT to_char(t.bucket_date, 'YYYY-MM-DD') AS date,
              COALESCE(SUM(t.hits), 0)::bigint AS hits,
              COALESCE(SUM(t.visits), 0)::bigint AS visits
       FROM telemetry_synthetic_events t
       JOIN projects p ON p.id = t.project_id
       WHERE p.user_id = $1 AND p.supply_mode = 'synthetic'
         AND t.bucket_date >= $2::date AND t.bucket_date <= $3::date ${filterProject}
       GROUP BY t.bucket_date ORDER BY t.bucket_date ASC`,
      args,
    );
    return res.rows.map((r) => ({ date: r.date, hits: Number(r.hits), visits: Number(r.visits) }));
  }

  if (mode === "authorized_test") {
    const res = await pool.query<{ date: string; hits: string; visits: string }>(
      `SELECT to_char(t.bucket_date, 'YYYY-MM-DD') AS date,
              COALESCE(SUM(t.hits), 0)::bigint AS hits,
              COALESCE(SUM(t.visits), 0)::bigint AS visits
       FROM telemetry_test_samples t
       JOIN projects p ON p.id = t.project_id
       WHERE p.user_id = $1 AND p.supply_mode = 'authorized_test'
         AND t.bucket_date >= $2::date AND t.bucket_date <= $3::date ${filterProject}
       GROUP BY t.bucket_date ORDER BY t.bucket_date ASC`,
      args,
    );
    return res.rows.map((r) => ({ date: r.date, hits: Number(r.hits), visits: Number(r.visits) }));
  }

  const res = await pool.query<{ date: string; hits: string; visits: string }>(
    `SELECT to_char(v.bucket_date, 'YYYY-MM-DD') AS date,
            COUNT(*)::bigint AS hits,
            COUNT(*)::bigint AS visits
     FROM ad_verified_visits v
     JOIN projects p ON p.id = v.project_id
     WHERE p.user_id = $1 AND p.supply_mode = 'ad_network'
       AND v.bucket_date >= $2::date AND v.bucket_date <= $3::date ${filterProject}
     GROUP BY v.bucket_date ORDER BY v.bucket_date ASC`,
    args,
  );
  return res.rows.map((r) => ({ date: r.date, hits: Number(r.hits), visits: Number(r.visits) }));
}

export async function queryStatsContract(
  pool: Pool,
  userId: string,
  params: { uniqueId?: string; supplyMode?: SupplyMode; from: string; to: string },
): Promise<SingleModeProjectStatsResponse | PartitionedProjectStatsResponse> {
  if (params.uniqueId) {
    const proj = await getProjectByUniqueKey(pool, userId, params.uniqueId);
    if (!proj) {
      throw new Error("Project not found");
    }
    if (params.supplyMode && params.supplyMode !== proj.supply_mode) {
      throw new ModeMismatchError(`Requested supply_mode '${params.supplyMode}' conflicts with project mode '${proj.supply_mode}'`);
    }
    const series = await queryModeSeries(pool, userId, proj.supply_mode, params.from, params.to, proj.id);
    return { supply_mode: proj.supply_mode, series };
  }

  if (params.supplyMode) {
    const series = await queryModeSeries(pool, userId, params.supplyMode, params.from, params.to);
    return { supply_mode: params.supplyMode, series };
  }

  const [synthetic, authorized_test, ad_network] = await Promise.all(
    SUPPLY_MODES.map((m) => queryModeSeries(pool, userId, m, params.from, params.to)),
  );
  return {
    partition_mode: "by_supply_mode",
    by_supply_mode: {
      synthetic: { series: synthetic ?? [] },
      authorized_test: { series: authorized_test ?? [] },
      ad_network: { series: ad_network ?? [] },
    },
  };
}

async function queryRealtimeModeBucket(
  pool: Pool,
  userId: string,
  mode: SupplyMode,
  windowMinutes: number,
  projectId?: string,
): Promise<{ window_minutes: number; hits: number; visits: number }> {
  const filterProject = projectId ? "AND p.id = $3" : "";
  const args = projectId ? [userId, String(windowMinutes), projectId] : [userId, String(windowMinutes)];
  const intervalExpr = "now() - ($2 || ' minutes')::interval";

  if (mode === "synthetic") {
    const res = await pool.query<{ hits: string; visits: string }>(
      `SELECT COALESCE(SUM(t.hits), 0)::bigint AS hits, COALESCE(SUM(t.visits), 0)::bigint AS visits
       FROM telemetry_synthetic_events t JOIN projects p ON p.id = t.project_id
       WHERE p.user_id = $1 AND p.supply_mode = 'synthetic' AND t.created_at >= ${intervalExpr} ${filterProject}`,
      args,
    );
    return { window_minutes: windowMinutes, hits: Number(res.rows[0]!.hits), visits: Number(res.rows[0]!.visits) };
  }
  if (mode === "authorized_test") {
    const res = await pool.query<{ hits: string; visits: string }>(
      `SELECT COALESCE(SUM(t.hits), 0)::bigint AS hits, COALESCE(SUM(t.visits), 0)::bigint AS visits
       FROM telemetry_test_samples t JOIN projects p ON p.id = t.project_id
       WHERE p.user_id = $1 AND p.supply_mode = 'authorized_test' AND t.created_at >= ${intervalExpr} ${filterProject}`,
      args,
    );
    return { window_minutes: windowMinutes, hits: Number(res.rows[0]!.hits), visits: Number(res.rows[0]!.visits) };
  }
  const res = await pool.query<{ hits: string }>(
    `SELECT COUNT(*)::bigint AS hits
     FROM ad_verified_visits v JOIN projects p ON p.id = v.project_id
     WHERE p.user_id = $1 AND p.supply_mode = 'ad_network' AND v.created_at >= ${intervalExpr} ${filterProject}`,
    args,
  );
  const c = Number(res.rows[0]!.hits);
  return { window_minutes: windowMinutes, hits: c, visits: c };
}

export async function queryRealtimeStatsContract(
  pool: Pool,
  userId: string,
  params: { uniqueId?: string; supplyMode?: SupplyMode; windowMinutes?: number },
) {
  const windowMinutes = params.windowMinutes ?? 30;
  if (params.uniqueId) {
    const proj = await getProjectByUniqueKey(pool, userId, params.uniqueId);
    if (!proj) throw new Error("Project not found");
    if (params.supplyMode && params.supplyMode !== proj.supply_mode) {
      throw new ModeMismatchError(`Requested supply_mode '${params.supplyMode}' conflicts with project mode '${proj.supply_mode}'`);
    }
    const bucket = await queryRealtimeModeBucket(pool, userId, proj.supply_mode, windowMinutes, proj.id);
    return { supply_mode: proj.supply_mode, ...bucket };
  }

  if (params.supplyMode) {
    const bucket = await queryRealtimeModeBucket(pool, userId, params.supplyMode, windowMinutes);
    return { supply_mode: params.supplyMode, ...bucket };
  }

  const [synthetic, authorized_test, ad_network] = await Promise.all(
    SUPPLY_MODES.map((m) => queryRealtimeModeBucket(pool, userId, m, windowMinutes)),
  );
  return {
    partition_mode: "by_supply_mode" as const,
    by_supply_mode: {
      synthetic: synthetic!,
      authorized_test: authorized_test!,
      ad_network: ad_network!,
    },
  };
}
