import { z } from "zod";

/**
 * Section 8 Pre-Calibration Parameter Registry (`ARCHITECTURE_BLUEPRINT.md`).
 * Loaded strictly from operator configuration / environment variables so no
 * invented pre-calibration constants are hardcoded in core runtime modules.
 */
export const RuntimeParamsSchema = z.object({
  AD_MATCH_LATENCY_P95_TARGET_MS: z.number().int().positive(),
  AD_PACING_BUCKET_INTERVAL_SEC: z.number().int().positive(),
  AD_PACING_TOLERANCE_PCT: z.number().positive().max(100),
  WS_TICKET_TTL_SEC: z.number().int().positive(),
  MAX_ATTEMPTS_PER_SLOT: z.number().int().positive(),
  EXECUTION_LEASE_TTL_SEC: z.number().int().positive(),
  KILL_SWITCH_ABORT_SLO_MS: z.number().int().positive(),
  TARGET_BREAKER_FAILURE_THRESHOLD: z.number().int().positive(),
  TARGET_BREAKER_WINDOW_SEC: z.number().int().positive(),
  TARGET_BREAKER_COOLDOWN_SEC: z.number().int().positive(),
  VERIFIED_DOMAIN_TTL_DAYS: z.number().int().positive(),
  IVT_MIN_CLICK_RENDER_MS: z.number().int().nonnegative(),
  IVT_SUBNET_BURST_CAP_PER_WINDOW: z.number().int().positive(),
  PUBLISHER_EARNINGS_HOLD_DAYS: z.number().int().nonnegative(),
});

export type RuntimeParams = z.infer<typeof RuntimeParamsSchema>;

function parseEnvNumber(env: Record<string, string | undefined>, key: string): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") {
    throw new Error(`Missing required calibrated parameter env var: ${key}`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for parameter env var ${key}: ${raw}`);
  }
  return n;
}

export function loadRuntimeParams(env: Record<string, string | undefined> = process.env): RuntimeParams {
  return RuntimeParamsSchema.parse({
    AD_MATCH_LATENCY_P95_TARGET_MS: parseEnvNumber(env, "MUDU_AD_MATCH_LATENCY_P95_TARGET_MS"),
    AD_PACING_BUCKET_INTERVAL_SEC: parseEnvNumber(env, "MUDU_AD_PACING_BUCKET_INTERVAL_SEC"),
    AD_PACING_TOLERANCE_PCT: parseEnvNumber(env, "MUDU_AD_PACING_TOLERANCE_PCT"),
    WS_TICKET_TTL_SEC: parseEnvNumber(env, "MUDU_WS_TICKET_TTL_SEC"),
    MAX_ATTEMPTS_PER_SLOT: parseEnvNumber(env, "MUDU_MAX_ATTEMPTS_PER_SLOT"),
    EXECUTION_LEASE_TTL_SEC: parseEnvNumber(env, "MUDU_EXECUTION_LEASE_TTL_SEC"),
    KILL_SWITCH_ABORT_SLO_MS: parseEnvNumber(env, "MUDU_KILL_SWITCH_ABORT_SLO_MS"),
    TARGET_BREAKER_FAILURE_THRESHOLD: parseEnvNumber(env, "MUDU_TARGET_BREAKER_FAILURE_THRESHOLD"),
    TARGET_BREAKER_WINDOW_SEC: parseEnvNumber(env, "MUDU_TARGET_BREAKER_WINDOW_SEC"),
    TARGET_BREAKER_COOLDOWN_SEC: parseEnvNumber(env, "MUDU_TARGET_BREAKER_COOLDOWN_SEC"),
    VERIFIED_DOMAIN_TTL_DAYS: parseEnvNumber(env, "MUDU_VERIFIED_DOMAIN_TTL_DAYS"),
    IVT_MIN_CLICK_RENDER_MS: parseEnvNumber(env, "MUDU_IVT_MIN_CLICK_RENDER_MS"),
    IVT_SUBNET_BURST_CAP_PER_WINDOW: parseEnvNumber(env, "MUDU_IVT_SUBNET_BURST_CAP_PER_WINDOW"),
    PUBLISHER_EARNINGS_HOLD_DAYS: parseEnvNumber(env, "MUDU_PUBLISHER_EARNINGS_HOLD_DAYS"),
  });
}

/** Explicit test-only placeholder calibration fixture matching `.env.example`. */
export function createTestRuntimeParams(overrides: Partial<RuntimeParams> = {}): RuntimeParams {
  return RuntimeParamsSchema.parse({
    AD_MATCH_LATENCY_P95_TARGET_MS: 25,
    AD_PACING_BUCKET_INTERVAL_SEC: 300,
    AD_PACING_TOLERANCE_PCT: 10,
    WS_TICKET_TTL_SEC: 60,
    MAX_ATTEMPTS_PER_SLOT: 2,
    EXECUTION_LEASE_TTL_SEC: 120,
    KILL_SWITCH_ABORT_SLO_MS: 500,
    TARGET_BREAKER_FAILURE_THRESHOLD: 5,
    TARGET_BREAKER_WINDOW_SEC: 300,
    TARGET_BREAKER_COOLDOWN_SEC: 900,
    VERIFIED_DOMAIN_TTL_DAYS: 90,
    IVT_MIN_CLICK_RENDER_MS: 150,
    IVT_SUBNET_BURST_CAP_PER_WINDOW: 50,
    PUBLISHER_EARNINGS_HOLD_DAYS: 7,
    ...overrides,
  });
}
