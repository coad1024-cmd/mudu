-- Mudu Clean-Room Initial PostgreSQL 16 Schema
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  CREATE TYPE supply_mode_t AS ENUM ('synthetic', 'authorized_test', 'ad_network');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE project_tier_t AS ENUM ('economy', 'pro', 'expert');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE project_status_t AS ENUM (
    'draft', 'active', 'paused', 'no_credits', 'deleted', 'archived', 'frozen_dispute', 'degraded_backoff'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE product_kind_t AS ENUM (
    'website_traffic', 'testing', 'seo_gsc', 'local_seo', 'backlink_monitoring', 'keyword_research'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE account_kind_t AS ENUM (
    'available', 'reserved_hold', 'publisher_pending', 'publisher_available',
    'platform_revenue', 'refunds_expense', 'stripe_clearing'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE account_bucket_t AS ENUM ('usd_cents', 'economy', 'pro', 'expert', 'testing_cu', 'seo_checks');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ledger_tx_type_t AS ENUM (
    'purchase', 'conversion', 'reserve', 'settlement', 'refund', 'chargeback', 'publisher_maturation', 'publisher_payout'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE execution_state_t AS ENUM (
    'reserved', 'lease_acquired', 'executing_external', 'succeeded', 'failed', 'indeterminate_crash', 'settled'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE payout_state_t AS ENUM (
    'pending', 'executing_external', 'succeeded', 'failed', 'indeterminate_crash', 'reconciliation_required'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ivt_status_t AS ENUM ('valid', 'givt', 'sivt');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Identity & Access
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'advertiser' CHECK (role IN ('advertiser', 'publisher', 'admin')),
  country_code TEXT,
  eu_vat_id TEXT,
  india_gstin TEXT,
  preferred_currency TEXT NOT NULL DEFAULT 'USD',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_sha256 TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash_sha256 TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['v2:read', 'v2:write'],
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Double-Entry Financial Ledger (strictly append-only)
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'publisher', 'system')),
  owner_id UUID NOT NULL,
  account_kind account_kind_t NOT NULL,
  bucket account_bucket_t NOT NULL,
  cached_balance BIGINT NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_type, owner_id, account_kind, bucket)
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  tx_type ledger_tx_type_t NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE RESTRICT,
  account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  amount_signed BIGINT NOT NULL CHECK (amount_signed <> 0),
  balance_after BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx ON ledger_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_acct ON ledger_entries(account_id, created_at);

CREATE OR REPLACE FUNCTION mudu_forbid_ledger_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Ledger tables are strictly append-only (attempted % on %)', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_immutable_ledger_tx ON ledger_transactions;
CREATE TRIGGER trg_immutable_ledger_tx
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION mudu_forbid_ledger_mutation();

DROP TRIGGER IF EXISTS trg_immutable_ledger_entries ON ledger_entries;
CREATE TRIGGER trg_immutable_ledger_entries
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION mudu_forbid_ledger_mutation();

CREATE OR REPLACE FUNCTION mudu_check_ledger_tx_balanced() RETURNS TRIGGER AS $$
DECLARE
  unbalanced INTEGER;
  entry_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO entry_count FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF entry_count < 2 THEN
    RAISE EXCEPTION 'Double-entry ledger transaction % requires at least 2 postings', NEW.transaction_id;
  END IF;
  SELECT COUNT(*) INTO unbalanced
  FROM (
    SELECT la.bucket
    FROM ledger_entries le
    JOIN ledger_accounts la ON la.id = le.account_id
    WHERE le.transaction_id = NEW.transaction_id
    GROUP BY la.bucket
    HAVING SUM(le.amount_signed) <> 0
  ) mismatch;
  IF unbalanced > 0 THEN
    RAISE EXCEPTION 'Unbalanced double-entry transaction %: per-bucket sum must be zero', NEW.transaction_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_balanced ON ledger_entries;
CREATE CONSTRAINT TRIGGER trg_ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION mudu_check_ledger_tx_balanced();

-- Verified Domains (required for Mode B authorized_test)
CREATE TABLE IF NOT EXISTS verified_domains (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain_ascii TEXT NOT NULL,
  verification_method TEXT NOT NULL CHECK (verification_method IN ('dns_txt', 'well_known')),
  token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'expired')),
  verified_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, domain_ascii)
);

-- Unified Projects / Campaigns (strictly immutable supply_mode)
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unique_key TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verified_domain_id UUID REFERENCES verified_domains(id),
  product_kind product_kind_t NOT NULL DEFAULT 'website_traffic',
  supply_mode supply_mode_t NOT NULL,
  tier project_tier_t NOT NULL DEFAULT 'economy',
  title TEXT NOT NULL,
  status project_status_t NOT NULL DEFAULT 'active',
  kill_switch BOOLEAN NOT NULL DEFAULT false,
  speed INTEGER NOT NULL DEFAULT 100 CHECK (speed >= 0),
  schedule JSONB NOT NULL DEFAULT '{}'::jsonb,
  targeting JSONB NOT NULL DEFAULT '{}'::jsonb,
  behavior JSONB NOT NULL DEFAULT '{}'::jsonb,
  urls JSONB NOT NULL DEFAULT '{}'::jsonb,
  config_extra JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION mudu_forbid_supply_mode_mutation() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.supply_mode <> OLD.supply_mode THEN
    RAISE EXCEPTION 'projects.supply_mode is immutable after creation (% -> %)', OLD.supply_mode, NEW.supply_mode;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_immutable_project_supply_mode ON projects;
CREATE TRIGGER trg_immutable_project_supply_mode
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION mudu_forbid_supply_mode_mutation();

-- Mode-Segregated Telemetry Tables
CREATE TABLE IF NOT EXISTS telemetry_synthetic_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'synthetic' CHECK (supply_mode = 'synthetic'),
  event_id UUID NOT NULL,
  bucket_date DATE NOT NULL,
  hits INTEGER NOT NULL CHECK (hits >= 0),
  visits INTEGER NOT NULL CHECK (visits >= 0),
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, event_id, bucket_date)
);

CREATE TABLE IF NOT EXISTS telemetry_test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'authorized_test' CHECK (supply_mode = 'authorized_test'),
  attempt_id UUID,
  status TEXT NOT NULL,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telemetry_test_samples (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  test_run_id UUID NOT NULL REFERENCES telemetry_test_runs(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'authorized_test' CHECK (supply_mode = 'authorized_test'),
  event_id UUID NOT NULL,
  bucket_date DATE NOT NULL,
  hits INTEGER NOT NULL CHECK (hits >= 0),
  visits INTEGER NOT NULL CHECK (visits >= 0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  http_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, event_id, bucket_date)
);

-- Decoupled Execution Leases vs Financial Settlement
CREATE TABLE IF NOT EXISTS execution_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  window_slot TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  reservation_id UUID NOT NULL UNIQUE,
  reserved_units BIGINT NOT NULL CHECK (reserved_units > 0),
  bucket account_bucket_t NOT NULL,
  worker_instance_id TEXT,
  state execution_state_t NOT NULL DEFAULT 'reserved',
  lease_expires_at TIMESTAMPTZ,
  outcome_note TEXT,
  settled_tx_id UUID REFERENCES ledger_transactions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, window_slot, attempt_no)
);

-- Billing, Orders, Deduplicated Webhooks & Subscriptions
CREATE TABLE IF NOT EXISTS payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkout_token TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'paypal', 'manual_invoice')),
  bucket account_bucket_t NOT NULL,
  credits_amount BIGINT NOT NULL CHECK (credits_amount > 0),
  subtotal_usd_cents BIGINT NOT NULL CHECK (subtotal_usd_cents > 0),
  tax_usd_cents BIGINT NOT NULL DEFAULT 0,
  total_usd_cents BIGINT NOT NULL CHECK (total_usd_cents > 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'disputed', 'reconciliation_required')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error_state TEXT,
  UNIQUE (provider, provider_event_id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bucket account_bucket_t NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'canceled', 'reconciliation_required')),
  pause_until TIMESTAMPTZ,
  topup_percent INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mode C: Publisher Network & Advertising Engine
CREATE TABLE IF NOT EXISTS publisher_sites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain_ascii TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'general',
  verification_method TEXT NOT NULL CHECK (verification_method IN ('dns_txt', 'well_known')),
  verification_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'suspended')),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ad_placements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES publisher_sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('native_card', 'banner_display', 'text_link')),
  floor_cpm_usd_cents INTEGER NOT NULL DEFAULT 50,
  allowed_countries TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ad_impressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  placement_id UUID NOT NULL REFERENCES ad_placements(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'ad_network' CHECK (supply_mode = 'ad_network'),
  country_code TEXT,
  device TEXT NOT NULL,
  token_hmac TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ad_clicks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  impression_id UUID NOT NULL UNIQUE REFERENCES ad_impressions(id) ON DELETE CASCADE,
  placement_id UUID NOT NULL REFERENCES ad_placements(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'ad_network' CHECK (supply_mode = 'ad_network'),
  ivt_status ivt_status_t NOT NULL,
  ivt_reason TEXT,
  click_render_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ad_verified_visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  click_id UUID NOT NULL UNIQUE REFERENCES ad_clicks(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supply_mode supply_mode_t NOT NULL DEFAULT 'ad_network' CHECK (supply_mode = 'ad_network'),
  event_id UUID NOT NULL,
  bucket_date DATE NOT NULL,
  advertiser_units_spent BIGINT NOT NULL CHECK (advertiser_units_spent > 0),
  platform_fee_units BIGINT NOT NULL CHECK (platform_fee_units >= 0),
  publisher_earned_units BIGINT NOT NULL CHECK (publisher_earned_units >= 0),
  matured BOOLEAN NOT NULL DEFAULT false,
  matured_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, event_id, bucket_date)
);

CREATE TABLE IF NOT EXISTS payout_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES publisher_sites(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  batch_id UUID NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_idempotency_key TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  amount_usd_cents BIGINT NOT NULL CHECK (amount_usd_cents > 0),
  state payout_state_t NOT NULL DEFAULT 'pending',
  settled_tx_id UUID REFERENCES ledger_transactions(id),
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Authorized SEO & Backlink Monitoring (no outreach / paid placement marketplace)
CREATE TABLE IF NOT EXISTS gsc_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_url TEXT NOT NULL,
  refresh_token_ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, site_url)
);

CREATE TABLE IF NOT EXISTS local_seo_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  place_id TEXT NOT NULL,
  business_name TEXT NOT NULL,
  keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS keyword_research_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seed_keyword TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'US',
  research_size TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  report_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS backlink_monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  expected_target_url TEXT NOT NULL,
  expected_anchor_text TEXT,
  require_dofollow BOOLEAN NOT NULL DEFAULT false,
  last_status TEXT NOT NULL DEFAULT 'pending',
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS backlink_check_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID NOT NULL REFERENCES backlink_monitors(id) ON DELETE CASCADE,
  http_status INTEGER NOT NULL,
  target_link_present BOOLEAN NOT NULL,
  rel_attributes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  anchor_text_observed TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
