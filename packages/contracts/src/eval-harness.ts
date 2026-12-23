import { z } from "zod";

export const EvalSupplyModeSchema = z.enum(["synthetic", "authorized_test"]);
export type EvalSupplyMode = z.infer<typeof EvalSupplyModeSchema>;

export const EvalScenarioKindSchema = z.enum([
  "raw_http_no_js",
  "playwright_default_navigation",
  "playwright_with_dom_events",
  "synthetic_debug_mp",
]);
export type EvalScenarioKind = z.infer<typeof EvalScenarioKindSchema>;

export const TagCounterEntrySchema = z.object({
  found: z.boolean(),
  ids: z.array(z.string()).default([]),
});

export const TagCounterScanResultSchema = z.object({
  scanned_url: z.string().url(),
  http_status: z.number().int(),
  google_analytics: TagCounterEntrySchema,
  wordpress_jetpack: TagCounterEntrySchema,
  histats: TagCounterEntrySchema,
  comscore: TagCounterEntrySchema,
  statcounter: TagCounterEntrySchema,
});
export type TagCounterScanResult = z.infer<typeof TagCounterScanResultSchema>;

export const CreateEvalRunSchema = z.object({
  project_id: z.string().uuid().optional(),
  supply_mode: EvalSupplyModeSchema.default("authorized_test"),
  scenario_kind: EvalScenarioKindSchema,
  target_origin: z.string().url(),
  fixture_tag: z.string().min(1).max(80).default("reversible-eval-fixture"),
  retention_ttl_hours: z.number().int().positive().max(168).default(24),
  requested_sessions: z.number().int().positive().max(50).default(5),
  scroll_events_pct: z.number().int().min(0).max(100).default(0),
  click_local_pct: z.number().int().min(0).max(100).default(0),
  form_submit_pct: z.number().int().min(0).max(100).default(0),
});
export type CreateEvalRunInput = z.infer<typeof CreateEvalRunSchema>;

export const EvalReconciliationReportSchema = z.object({
  run_id: z.string().uuid(),
  supply_mode: EvalSupplyModeSchema,
  scenario_kind: EvalScenarioKindSchema,
  status: z.string(),
  purged_at: z.string().nullable(),
  denominators: z.object({
    origin_http_200_html_requests: z.number().int().nonnegative(),
    unique_probe_sid_sessions: z.number().int().nonnegative(),
    ga_collect_requests_observed: z.number().int().nonnegative(),
    collector_http_statuses: z.array(z.number().int()).default([]),
  }),
  detection_analysis: z.object({
    naive_ga4_ingested_unflagged: z.number().int().nonnegative(),
    naive_ga4_false_negative_rate: z.number().min(0).max(1),
    signal_aware_detected: z.number().int().nonnegative(),
    signal_aware_detection_rate: z.number().min(0).max(1),
    signals_observed: z.record(z.string(), z.number().int().nonnegative()),
    summary_notes: z.array(z.string()),
  }),
});
export type EvalReconciliationReport = z.infer<typeof EvalReconciliationReportSchema>;
