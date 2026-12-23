# Mudu Platform — Clean-Room System Architecture Blueprint

> **Purpose**: Authoritative technical architecture for **Mudu**, reconstructing SparkTraffic's observed SaaS workflows in a clean-room TypeScript monorepo while supplying the subsystems absent or unresolved in SparkTraffic's public artifacts: a genuine Publisher & Advertising network (**Mode C**), an append-only double-entry financial ledger, strict SSRF/tenant worker isolation, Backlink Monitoring, and explicit crash/uncertain-outcome recovery semantics.
>
> **Phase Gate**: Phase 2 implementation and traffic-supply commitments remain **explicitly gated** on stakeholder approval of all Phase 1 deliverables (`re-spec/*`) **and** reviewed, approved black-box measurements from [`./BLACKBOX_EXPERIMENT_PROTOCOL.md`](./BLACKBOX_EXPERIMENT_PROTOCOL.md). Zero third-party proprietary UI, branding, CSS, or client-embedded tokens may enter Mudu (`apps/`, `packages/`).

---

## 1. High-Level Clean-Room System Architecture

```mermaid
flowchart TB
    subgraph Clients["Frontend & Public Surfaces"]
        WEB["Next.js App Router\n(Advertiser · Publisher · Billing · SEO)"]
        PUBTAG["Publisher JS / Redirect Tags\n(Mode C Ad Slots)"]
        EXTAPI["REST API v2 (/v2/*)\nOpenAPI 3.1.0 Compatible"]
    end

    subgraph Core["Fastify Core Control Plane (Zod Validated)"]
        AUTH["Auth, Sessions & Scoped API Keys"]
        CAMP["Campaign & Testing Orchestrator"]
        FIN["Double-Entry Billing & Ledger Service"]
        PUBSVC["Publisher Portal & Domain Verification"]
        ADSVC["Ad Delivery, Matching & Pacing Engine"]
        SEOSVC["GSC OAuth · Keyword Research · Local SEO · Backlink Monitoring"]
        WS["WebSocket Stream Gateway\n(Short-Lived Scoped Tickets)"]
    end

    subgraph Queues["Async Execution & Scheduling (Valkey + BullMQ)"]
        Q_SYN["Queue: synthetic-telemetry"]
        Q_TST["Queue: authorized-browser-load"]
        Q_SEO["Queue: gsc-dataforseo-backlink-sync"]
        Q_PAY["Queue: billing-settlement-webhooks"]
    end

    subgraph IsolatedWorkers["Sandboxed Worker Plane"]
        SYN["Mode A: Synthetic Telemetry Generator\n(+ Official GA4 /debug/mp/collect Dry-Run)"]
        TST["Mode B: Playwright + k6 Workers\n(Egress Firewall + DNS-Pinning SSRF Guard)"]
        IVT["Mode C: IVT Filter & Ad Attribution Consumer"]
    end

    subgraph Storage["Isolated Persistent Stores"]
        PG[(PostgreSQL\nCore · Double-Entry Ledger · Mode A/B/C Tables)]
        VK[(Valkey / Redis\nBullMQ · Token Buckets · Kill Switches)]
    end

    WEB & EXTAPI --> AUTH & CAMP & FIN & PUBSVC & SEOSVC
    PUBTAG --> ADSVC
    CAMP --> Q_SYN & Q_TST
    ADSVC --> VK & IVT
    SEOSVC --> Q_SEO
    FIN --> Q_PAY
    Q_SYN --> SYN
    Q_TST --> TST
    SYN & TST & IVT --> PG
    FIN & PUBSVC & CAMP --> PG
    WS --> WEB
```

### 1.1 Approved Monorepo Layout & Technology Stack
- **Package Manager / Build**: `pnpm` workspaces + Turborepo + TypeScript (`strict: true`).
- **Apps**:
  - `apps/web`: Next.js (App Router), clean custom UI, real-time WebSocket charts displaying unmistakable `supply_mode` badges (`synthetic` | `authorized_test` | `ad_network`).
  - `apps/api`: Fastify REST (`/v1/*` and `/v2/*`) + WebSocket server, Zod schemas, OpenAPI `3.1.0` contract compatibility matching [`./openapi-v2.yaml`](./openapi-v2.yaml) and [`./internal-api-contracts.md`](./internal-api-contracts.md).
  - `apps/worker-testing`: Isolated BullMQ workers for Mode A synthetic simulation and Mode B Playwright + k6 authorized testing (dedicated network-firewalled container).
  - `apps/worker-adserver`: BullMQ workers for Mode C pacing sync, IVT scoring, double-entry settlement, payouts, scheduled GSC/DataForSEO syncs, and **Backlink Monitoring** HTTP checks.
- **Shared Packages**:
  - `packages/contracts`: Canonical `SupplyModeSchema`, shared Zod types, currency/VAT/credit math (`convertCredits`: `1:2:3` tier weights), single-mode vs `by_supply_mode` partitioned stats schemas.
  - `packages/db`: PostgreSQL schema, SQL migrations, transactional double-entry ledger helpers, and execution lease state transitions.
- **Infrastructure**: PostgreSQL 16, Valkey 8, Docker Compose, Vitest + Playwright E2E tests.

---

## 2. Canonical `supply_mode` Wire-to-DB Mapping & 3-Mode Isolation

Mudu enforces **one canonical wire field** across every REST endpoint (`/v1/*` and `/v2/*`), WebSocket event frame, database table, financial bucket, and UI view: **`supply_mode`**. Legacy aliases (`x-mudu-supply-mode`, `traffic_supply_mode`, `is_synthetic`) are forbidden.

| Dimension | Mode A: `synthetic` | Mode B: `authorized_test` | Mode C: `ad_network` |
|---|---|---|---|
| **Wire Field Value** | `supply_mode = "synthetic"` | `supply_mode = "authorized_test"` | `supply_mode = "ad_network"` |
| **DB Mapping (`projects.supply_mode`)** | `supply_mode_t 'synthetic'` (immutable) | `supply_mode_t 'authorized_test'` (immutable) | `supply_mode_t 'ad_network'` (immutable) |
| **Physical Telemetry Tables** | `telemetry_synthetic_events` (`CHECK (supply_mode = 'synthetic')`) | `telemetry_test_runs` & `telemetry_test_samples` (`CHECK (supply_mode = 'authorized_test')`) | `ad_impressions`, `ad_clicks`, `ad_verified_visits` (`CHECK (supply_mode = 'ad_network')`) |
| **Purpose** | UI/dashboard simulation, QA staging, `/debug/mp/collect` schema dry-runs | Customer-authorized Playwright journeys & k6 load benchmarks | Genuine human audience acquisition delivered from participating publishers |
| **Target Gate** | Never emits external site hits (optional Google validation-only endpoint only) | **Mandatory** active `verified_domains` proof + SSRF IP pinning + Valkey kill-switch | Publisher domain verification + placement approval + campaign policy & IVT gates |
| **Billing Bucket** | `synthetic_sandbox` (or included SaaS tier) | `testing_cu` (per verified browser-minute / VU-minute) | `economy` \| `pro` \| `expert` (`ad_network` CPM/CPC inventory budgets) |
| **Stats Read Rule** | Queries only `telemetry_synthetic_events` | Queries only `telemetry_test_samples` / `runs` | Queries only `ad_verified_visits` / `clicks` |

- **Stats Anti-Mixing Contract**: Both `/v2/get-website-traffic-project-stats` (and realtime) and `/v1/analytics/stats` enforce strict discriminator discipline:
  - Scoped query (`unique_id` or `supply_mode` specified): returns single-mode response with **required** `supply_mode`. Conflicting `(unique_id, supply_mode)` or unsupported enum values return `400 Bad Request`.
  - Unscoped account-wide query (`unique_id` and `supply_mode` omitted): returns `partition_mode: "by_supply_mode"` with separate `{ synthetic, authorized_test, ad_network }` objects—never a summed top-level total.

---

## 3. Publisher & Advertising Network Architecture (Mode C)

Because inspected public artifacts (`window.jsAppRoutes`, `useRoutes-IsMtFC2n.js`, `www.sparktraffic.com/publishers`, and the `65` analyzed SPA modules) expose no self-serve publisher portal (`[Observed]` within reviewed inputs; authenticated/partner surfaces `[Unknown]`), Mode C is architected cleanly from first principles with 11 dedicated modules:

1. **Publisher Registration (`POST /v1/publishers/register`)**: Opted-in publisher profile, payout tax profile, anti-fraud attestation prohibiting bots/autosurf/incentivized clicks.
2. **Domain Verification (`POST /v1/publishers/sites/{id}/verify`)**: Verifies ownership via DNS TXT (`_mudu-pub=<token>`) or HTTPS `/.well-known/mudu-publisher.txt` plus baseline category/crawl checks.
3. **Ad Placement Manager (`POST /v1/publishers/sites/{id}/placements`)**: Configures `native_card`, `banner_display`, or `text_link` units, category exclusions, geo rules, floor CPM/CPC, and signed JS tags.
4. **Ad Delivery Engine (`GET /ad/serve` & `GET /ad/click/{token}`)**: Fastify matcher meeting owner/benchmark-calibrated `AD_MATCH_LATENCY_P95_TARGET_MS` reading Valkey pacing pools -> returns signed HMAC impression/click tokens.
5. **Targeting Engine**: Matches country/city geo (local MaxMind GeoIP2), desktop/mobile split, `Accept-Language`, and privacy-preserving per-salt frequency caps.
6. **Campaign Pacing Scheduler**: Distributes `speed`, `respect_day_of_week_in_percentage`, and `respect_speed_by_hour_in_percentage` across Valkey token buckets sized by `AD_PACING_BUCKET_INTERVAL_SEC` within `AD_PACING_TOLERANCE_PCT`.
7. **Delivery Tracking**: Two-stage attribution (`ad_impressions` -> `ad_clicks` -> `ad_verified_visits`) logging status and render latency.
8. **Traffic Quality & IVT Filtering Engine**: Real-time + async classification into `valid`, `givt` (known bots/empty UA/IAB spiders), and `sivt` (datacenter/VPN ASNs, subnet burst spikes exceeding `IVT_SUBNET_BURST_CAP_PER_WINDOW`, synthetic click-to-render intervals below `IVT_MIN_CLICK_RENDER_MS`, WebDriver signatures, self-click publisher IPs). `givt`/`sivt` never debit advertiser paid holds or accrue publisher earnings.
9. **Publisher Earnings Ledger**: Double-entry settlement splitting settled valid visits from `reserved_hold` into `platform_revenue` + `publisher_pending` (`PUBLISHER_EARNINGS_HOLD_DAYS` maturation window -> `publisher_available`).
10. **Payout Management**: Minimum payout threshold, KYC/tax gates, `payout_attempts` execution state machine using `fail_closed_reconcile` (Section 6).
11. **Advertiser Reporting**: Strict separation of `impressions`, `gross_clicks`, `valid_visits`, `ivt_filtered`, and anonymized placement categories, streaming over WebSockets tagged `supply_mode = "ad_network"`.

### Ad Server Decision: TypeScript Module vs Revive Adserver
- **Recommended Stack Decision**: **Independent TypeScript ad-serving module** inside `apps/api` + `apps/worker-adserver` sharing PostgreSQL and Valkey rather than running Revive Adserver (avoids PHP/MySQL dual-stack state duplication and preserves atomic transactional ledger holds with bounded `AD_PACING_BUCKET_INTERVAL_SEC` token-bucket pacing).

---

## 4. Database Schema, Double-Entry Ledger & Approved SEO Scope

Mudu **forbids** mutating a single mutable `credits` column in place. Every balance adjustment appends a zero-sum `ledger_transaction` (`SUM(amount_signed) = 0` per `(transaction_id, bucket)`).

```mermaid
erDiagram
    USERS ||--o{ LEDGER_ACCOUNTS : owns
    USERS ||--o{ PAYMENT_ORDERS : initiates
    USERS ||--o{ SUBSCRIPTIONS : holds
    USERS ||--o{ PROJECTS : creates
    USERS ||--o{ PUBLISHER_SITES : registers
    USERS ||--o{ BACKLINK_MONITORS : tracks

    LEDGER_TRANSACTIONS ||--|{ LEDGER_ENTRIES : contains
    LEDGER_ACCOUNTS ||--o{ LEDGER_ENTRIES : debited_or_credited

    PROJECTS ||--o{ VERIFIED_DOMAINS : requires_for_authorized_test
    PROJECTS ||--o{ EXECUTION_ATTEMPTS : leases_and_runs
    PROJECTS ||--o{ TELEMETRY_SYNTHETIC_EVENTS : logs_synthetic
    PROJECTS ||--o{ TELEMETRY_TEST_RUNS : logs_authorized_test
    PROJECTS ||--o{ AD_VERIFIED_VISITS : receives_ad_network

    PUBLISHER_SITES ||--o{ AD_PLACEMENTS : defines
    AD_PLACEMENTS ||--o{ AD_IMPRESSIONS : serves
    AD_IMPRESSIONS ||--o| AD_CLICKS : converts
    AD_CLICKS ||--o| AD_VERIFIED_VISITS : settles
    PUBLISHER_SITES ||--o{ PAYOUT_ATTEMPTS : withdraws
```

### 4.1 Core Schema Summary & Excluded Scope
- **Identity & Access**: `users`, `sessions`, `api_keys` (`key_prefix`, `key_hash_sha256`, `scopes`, `revoked_at`), `user_billing_profiles` (EU VAT, GSTIN, billing currency).
- **Double-Entry Financial Ledger**:
  - `ledger_accounts`: `(id, owner_type ['user'|'publisher'|'system'], owner_id, account_kind ['available'|'reserved_hold'|'publisher_pending'|'publisher_available'|'platform_revenue'|'refunds_expense'|'stripe_clearing'], bucket ['usd'|'economy'|'pro'|'expert'|'testing_cu'|'seo_checks'], cached_balance BIGINT, version INT)`.
  - `ledger_transactions`: `(id, idempotency_key UNIQUE, tx_type ['purchase'|'conversion'|'reserve'|'settlement'|'refund'|'chargeback'|'publisher_payout'], reference_type, reference_id, created_at)`.
  - `ledger_entries`: `(id, transaction_id FK, account_id FK, amount_signed BIGINT NOT NULL CHECK (amount_signed <> 0), balance_after BIGINT, created_at)`.
- **Execution Leases & Idempotency**:
  - `execution_attempts`: `(id, slot_key UNIQUE(project_id, window_slot, attempt_no), reservation_id, worker_instance_id, state ['reserved'|'lease_acquired'|'executing_external'|'succeeded'|'failed'|'indeterminate_crash'|'settled'], started_at, lease_expires_at, outcome_note)`.
  - `payout_attempts`: `(id, batch_id UNIQUE, idempotency_key UNIQUE, provider, state ['pending'|'executing_external'|'succeeded'|'failed'|'indeterminate_crash'|'reconciliation_required'], settled_tx_id FK)`.
- **Campaigns**:
  - `verified_domains`: `(id, user_id, domain_ascii, verification_method ['dns_txt'|'well_known'], token, status, verified_at, expires_at)`.
  - `projects`: `(id, unique_key UNIQUE, user_id, group_id, product_kind ['website_traffic'|'testing'|'seo_gsc'|'local_seo'|'backlink_monitoring'|'keyword_research'], supply_mode supply_mode_t NOT NULL, tier ['economy'|'pro'|'expert'], status, kill_switch BOOLEAN, schedule JSONB, targeting JSONB, behavior JSONB, urls JSONB)`.
- **Authorized SEO & Backlink Monitoring Modules**:
  - `gsc_connections` (KMS/AES-256-GCM encrypted OAuth refresh tokens), `gsc_keyword_snapshots`, `keyword_research_orders`, `local_seo_projects`.
  - **Backlink Monitoring (`backlink_monitors`, `backlink_check_snapshots`)**: Monitors health (`HTTP status`, `rel`, anchor text, target URL presence) of user-submitted/verified backlinks only.
  - **Explicitly Excluded / Unapproved Scope**: Artificial SERP search-click bots, **backlink outreach / paid placement marketplace** (`backlink_publishers` / `backlink_orders` seen in upstream SPA), stealth anti-detect evasion, third-party analytics spoofing, and native Android client are **out of scope**.
- **Authorized Defensive Evaluation & GA4 False-Negative Harness (`Mode B` Extension)**:
  - `eval_harness_runs`, `eval_origin_events` (HMAC-IP only via volatile `run_salt`; zero raw IPs), `eval_browser_telemetry`, and `eval_analytics_ingestion` measure where standard GA4 counters fail to classify honest headless Playwright runs vs raw HTTP requests across owned probe origins and isolated local collectors or `/debug/mp/collect` dry-runs.
  - Strictly excludes stealth spoofing, bot-control bypass, or Mode C contamination (`CHECK (supply_mode IN ('synthetic', 'authorized_test'))`).

---

## 5. Worker Security, SSRF Prevention & Tenant Isolation (Mode B)

Mode B workers execute Playwright and `k6` against external customer targets. Verification alone is **insufficient**, so workers enforce five layered controls:
1. **Verified Target Authorization**: Every hostname (`urls-1..3`, `rss_feed`, crawl links) must match an active `verified_domains` row for the tenant (`verified_at` within `VERIFIED_DOMAIN_TTL_DAYS`; `crawl_same_origin_only = true`).
2. **DNS-Pinning & Multi-Hop SSRF Guard**: Pre-flight DNS resolution checks resolved IPs once before socket creation AND pins them into Chromium/`k6` resolvers, denying loopback (`127.0.0.0/8`, `::1`), RFC1918, cloud metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), CGNAT (`100.64.0.0/10`), ULA (`fc00::/7`), and IPv4-mapped IPv6 (`::ffff:0:0/96`), re-validating every `3xx` redirect and subresource request via `page.route`.
3. **Container Egress Firewall (`nftables`)**: Isolated Docker subnet blocking RFC1918, host bridge, and metadata CIDRs at Layer 3/4 with non-root UID, read-only rootfs, and seccomp profile.
4. **Third-Party Ad & Payment Request Abort Filter**: Blocks ad networks (`googlesyndication.com`, `doubleclick.net`, etc.) and payment gateways (`stripe.com`, `paypal.com`, etc.).
5. **Ephemeral Browser Contexts & Quotas**: Fresh `browser.newContext()` per job, Valkey `max_concurrent_browsers_per_domain` semaphore, k6 RPS cap, per-job `EXECUTION_LEASE_TTL_SEC` lease timeout, and instant global/per-project `kill_switch` abort within `KILL_SWITCH_ABORT_SLO_MS`.

---

## 6. Decoupled External Execution Semantics vs Idempotent Financial Settlement

**Critical Design Invariant**: PostgreSQL `UNIQUE` constraints and `ledger_transactions.idempotency_key` guarantee **exactly-once financial settlement**, **NOT** at-most-once external side effects. Once a worker starts `executing_external` (opening a TCP/HTTP session to a target site or calling a Stripe/PayPal/payout API), a worker `SIGKILL`, OOM kill, or network timeout makes the external outcome **uncertain (`indeterminate_crash`)**—the remote server may have already received the request.

### 6.1 Execution Lease & Settlement State Machine
```
reserved ──▶ lease_acquired ──▶ executing_external ──▶ outcome_recorded ──────────────────────▶ settled
                                                          ├── succeeded (verified completion)     ▲
                                                          ├── failed (verified non-execution)     │
                                                          └── indeterminate_crash ─────────────────┤
                                                                ├── Mode B: refund_unverified     │
                                                                └── Payout/Pay: fail_closed_reconcile
```

- **Mode B External Browser/Load Calls (`refund_unverified` + Bounded Blast Radius)**:
  - Each time slot locks owner-configured `MAX_ATTEMPTS_PER_SLOT` in `execution_attempts` **before** calling `executing_external`.
  - If a worker dies mid-flight (`lease_expires_at` after `EXECUTION_LEASE_TTL_SEC` elapses in `executing_external`), recovery marks that attempt `indeterminate_crash` (recording that up to 1 unconfirmed remote hit may have occurred on target) rather than claiming it never ran.
  - Optional retry runs ONLY if `attempt_no < MAX_ATTEMPTS_PER_SLOT`, target circuit-breaker is healthy, and campaign is not paused/killed.
  - Financial settlement executes **at most once per `reservation_id`** via `ledger_transactions.idempotency_key`: verified `succeeded` executions debit `reserved_hold`; any `failed` or terminal `indeterminate_crash` attempts trigger **`refund_unverified`** back to `available`.
- **Financial Payment / Mode C Payout Calls (`fail_closed_reconcile`)**:
  - External money transfers (`payout_attempts`, card captures) **enforce zero blind auto-retries** (`0` automatic retries after entering `executing_external`). On `indeterminate_crash`, they transition immediately to `reconciliation_required`, query the provider by deterministic `provider_idempotency_key` or await webhook truth, and only then commit or reverse ledger entries.

### 6.2 Production Reliability & Failure Recovery Matrix

| Failure Scenario | External Execution Behavior | Idempotent Ledger Settlement | Mandatory Verification Criteria |
|---|---|---|---|
| **1. Worker crashes mid-campaign (`SIGKILL` / OOM)** | Lease (`EXECUTION_LEASE_TTL_SEC`) expires in `executing_external` -> attempt marked `indeterminate_crash`; increments slot attempt counter (`<= MAX_ATTEMPTS_PER_SLOT`) rather than unbounded re-hitting | Cleanup sweeper settles reservation once using `idempotency_key`: charges only verified `succeeded` runs and refunds `indeterminate_crash` (`refund_unverified`) to `available` | Inject `SIGKILL` during active Playwright navigation; assert `indeterminate_crash` recorded, external re-attempts stay `<= MAX_ATTEMPTS_PER_SLOT`, zero stuck `reserved_hold`, zero double debit |
| **2. Duplicate queue delivery (Redis reconnect / lock loss)** | Slot checks existing `execution_attempts` lease state: active/completed slots exit cleanly; timed-out `executing_external` enters bounded crash policy (`at-least-once` external possible under split-brain, bounded by `MAX_ATTEMPTS_PER_SLOT`) | PostgreSQL `UNIQUE(idempotency_key)` guarantees `ledger_transactions` debits **once** even if two workers collide after external completion | Replay identical BullMQ job ID concurrently across 2 workers; assert single `ledger_transaction` row and zero negative/double debit |
| **3. Payout / Payment call crashes mid-flight** | **Zero** automatic retries after entering `executing_external`; transitions to `indeterminate_crash -> reconciliation_required` | `publisher_available` / `reserved_hold` remains locked pending external provider status query or webhook lookup; ledger settles once reconciled | Mock gateway socket drop after HTTP write in Mode C payout test; assert zero second payout API call dispatched and `reconciliation_required` alert raised |
| **4. Customer runs out of credits** | Scheduler halts queue enqueue immediately when reservation `SELECT ... FOR UPDATE` fails | Transition `active -> no_credits`; WebSocket notifies UI; zero negative customer balance | Concurrent spend race test (`100` workers vs `10` credits fixture) results in exact `10` reserved/settled, `0` negative balance |
| **5. Target site unavailable (`5xx` / timeout / DNS fail)** | Per-`verified_domain_id` circuit breaker trips after `TARGET_BREAKER_FAILURE_THRESHOLD` failures in `TARGET_BREAKER_WINDOW_SEC`, halting target hits for `TARGET_BREAKER_COOLDOWN_SEC` (`degraded_backoff`) | Unexecuted `reserved_hold` credits refunded cleanly to `available` via single settlement tx | Mock `503` target fixture stops Playwright hits after `TARGET_BREAKER_FAILURE_THRESHOLD` failures and refunds unused reservation cleanly |
| **6. Customer pauses active campaign** | Valkey instant flag aborts workers before next page load (within `KILL_SWITCH_ABORT_SLO_MS`) | Partial settlement commits completed verified units and refunds remainder atomically | Pause active Playwright job mid-run -> abort within `KILL_SWITCH_ABORT_SLO_MS` and exact remaining credits restored |
| **7. Payment reversal / Chargeback webhook** | Suspends active campaigns immediately (`frozen_dispute`) | Idempotent handler (`payment_webhook_events` UNIQUE) appends reversing `chargeback` tx + flags `reconciliation_required` | Replay `charge.dispute.created` 5x -> single reversing tx, campaigns frozen cleanly |
| **8. Duplicated inbound telemetry beacons** | Collector upserts with `UNIQUE(project_id, event_id, bucket_date)` | Mode C billing / stats aggregation triggers only on first inserted `event_id` | Resend identical telemetry JSON 10x -> metric increment = `1`, advertiser charge = `1` |

---

## 7. Security & Secret Management Improvements

- Zero third-party API keys (`Places`, WebSocket keys, internal HMAC keys) embedded in browser HTML/JS. All external lookups proxy through `apps/api`.
- WebSocket authentication via single-use opaque Valkey tickets (`WS_TICKET_TTL_SEC` lifetime via `POST /v1/ws/ticket`).
- Google Search Console OAuth refresh tokens encrypted at rest via `AES-256-GCM` envelope encryption.
- Strict Content-Security-Policy, `SameSite=Lax` HttpOnly web cookies, and SHA-256 hashed Bearer/`API_KEY` tokens.

---

## 8. Pre-Calibration Parameter Registry (`[External / Deferred Calibration]`)

Invented Mudu operational thresholds must **never** be hardcoded without empirical calibration or explicit stakeholder approval. All Phase 2–7 runtime configs bind to these named parameters:

| Parameter Name | Unit | Governance / Calibration Source |
|---|---|---|
| `AD_MATCH_LATENCY_P95_TARGET_MS` | `ms` | Calibrated from Mode C load benchmark (`apps/worker-adserver` + Valkey) & owner SLA sign-off |
| `AD_PACING_BUCKET_INTERVAL_SEC` | `seconds` | Calibrated via Mode C burst simulation & Valkey memory/cardinality profiling |
| `AD_PACING_TOLERANCE_PCT` | `%` | Owner campaign delivery SLA & token-bucket simulation sweep |
| `WS_TICKET_TTL_SEC` | `seconds` | Owner security policy & browser WebSocket reconnect benchmark |
| `MAX_ATTEMPTS_PER_SLOT` | `attempts` | Owner retry-blast-radius policy & Mode B staging failure-injection test |
| `EXECUTION_LEASE_TTL_SEC` | `seconds` | Calibrated from Playwright/k6 p99 job duration profiling |
| `KILL_SWITCH_ABORT_SLO_MS` | `ms` | Owner safety SLA & worker Valkey cancellation polling benchmark |
| `TARGET_BREAKER_FAILURE_THRESHOLD` | `failures` | Owner target-protection policy & staging fault-injection calibration |
| `TARGET_BREAKER_WINDOW_SEC` | `seconds` | Calibrated alongside `TARGET_BREAKER_FAILURE_THRESHOLD` against upstream flake rates |
| `TARGET_BREAKER_COOLDOWN_SEC` | `seconds` | Owner backoff policy & target recovery telemetry |
| `VERIFIED_DOMAIN_TTL_DAYS` | `days` | Owner domain-authorization security & compliance policy |
| `IVT_MIN_CLICK_RENDER_MS` | `ms` | Empirical calibration from controlled black-box (`EXP-01`..`EXP-05`) + pilot telemetry |
| `IVT_SUBNET_BURST_CAP_PER_WINDOW` | `clicks/window` | Empirical calibration from residential/CGNAT baseline distributions & fraud tuning |
| `PUBLISHER_EARNINGS_HOLD_DAYS` | `days` | Calibrated to payment processor dispute window + late-SIVT review lag & finance owner approval |

*(Exact mathematical, safety, and ledger invariants—`SUM(amount_signed) = 0`, `0` blind payment/payout auto-retries, `0` negative customer balances, `100%` pre-connect SSRF IP blocks—remain non-negotiable structural constraints rather than tunable parameters.)*
