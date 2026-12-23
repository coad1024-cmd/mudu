-- Defensive Analytics & Bot-Detection Evaluation Harness (`Mode A` / `Mode B` only; never `Mode C`)

CREATE TABLE IF NOT EXISTS eval_harness_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  supply_mode supply_mode_t NOT NULL CHECK (supply_mode IN ('synthetic', 'authorized_test')),
  scenario_kind TEXT NOT NULL,
  target_origin TEXT NOT NULL,
  fixture_tag TEXT NOT NULL,
  run_salt TEXT,
  retention_ttl_hours INTEGER NOT NULL CHECK (retention_ttl_hours > 0),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'stopped', 'purged')),
  stop_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  purged_at TIMESTAMPTZ
);

-- Privacy-minimized origin logs: stores HMAC-SHA256(run_salt, ip) only; NEVER raw IP strings or cookies
CREATE TABLE IF NOT EXISTS eval_origin_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES eval_harness_runs(id) ON DELETE CASCADE,
  route_path TEXT NOT NULL,
  ip_hmac TEXT NOT NULL,
  has_bot_ua BOOLEAN NOT NULL,
  header_automation_signals TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  http_status INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS eval_browser_telemetry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES eval_harness_runs(id) ON DELETE CASCADE,
  probe_sid UUID NOT NULL,
  navigator_webdriver BOOLEAN NOT NULL,
  trusted_event_ratio NUMERIC(5,4) NOT NULL DEFAULT 0,
  scroll_depth_pct INTEGER NOT NULL DEFAULT 0,
  js_executed BOOLEAN NOT NULL DEFAULT true,
  local_outbound_clicked BOOLEAN NOT NULL DEFAULT false,
  local_form_submitted BOOLEAN NOT NULL DEFAULT false,
  signal_flags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, probe_sid)
);

CREATE TABLE IF NOT EXISTS eval_analytics_ingestion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES eval_harness_runs(id) ON DELETE CASCADE,
  collector_kind TEXT NOT NULL CHECK (collector_kind IN ('local_ga4_mirror', 'ga4_debug_validation')),
  event_name TEXT NOT NULL,
  client_id TEXT NOT NULL,
  naive_ga4_flagged_automated BOOLEAN NOT NULL DEFAULT false,
  signal_aware_flagged_automated BOOLEAN NOT NULL DEFAULT false,
  classification_reasons TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  debug_validation_valid BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
