# Mudu Phase 2–7 Prioritized Implementation Backlog & Verification Gate

> **Mandatory Pre-Execution Gating Rule**: Do **not** commence Phase 2 coding or infrastructure provisioning until **both** gates are satisfied:
> 1. All Phase 1 specification deliverables (`re-spec/*`) are reviewed and approved by the stakeholder.
> 2. Controlled black-box measurements under [`./BLACKBOX_EXPERIMENT_PROTOCOL.md`](./BLACKBOX_EXPERIMENT_PROTOCOL.md) (`EXP-00`..`EXP-05`) are executed on a user-owned probe domain and the **resulting measurements and unit-economics findings are reviewed and approved** to lock final Phase 2–5 architecture priorities.

---

## Priority 0 — Phase 2 Foundation & Core SaaS Infrastructure (Weeks 2–3 Estimate)

### Epic P2-01: Monorepo, PostgreSQL Schema, Execution Leases & Double-Entry Financial Ledger
- **Scope**: Initialize `pnpm` monorepo (`apps/api`, `apps/web`, `apps/worker-testing`, `apps/worker-adserver`, `packages/db`, `packages/contracts`), Docker Compose (`postgres:16`, `valkey:8`), immutable `projects.supply_mode` (`supply_mode_t`: `'synthetic' | 'authorized_test' | 'ad_network'`), separate `execution_attempts` / `payout_attempts` lease tables, and append-only double-entry ledger tables (`ledger_accounts`, `ledger_transactions`, `ledger_entries`).
- **Verification Criteria**:
  - `SUM(amount_signed) = 0` per `(transaction_id, bucket)` invariant enforced at DB + service layer.
  - Concurrency test (`100` simultaneous debit/reserve requests against single `available` account fixture) yields zero negative balances and zero lost updates.
  - Tier conversion test matches `floor(credits * Q[old] * D[new])` for `economy:pro:expert = 1:2:3` (`[Observed]`).
  - Financial settlement idempotency keys (`ledger_transactions.idempotency_key`) are verified independently of external worker attempt retries (`execution_attempts.attempt_no`, bounded by owner-approved `MAX_ATTEMPTS_PER_SLOT`).

### Epic P2-02: Auth, Tenants, Scoped API Keys & Public API v2 Compatibility Layer
- **Scope**: User accounts, RBAC (`advertiser`, `publisher`, `admin`), SHA-256 hashed API keys, Valkey rate limiting, and `/v2/*` router implementing OpenAPI `3.1.0` [`./openapi-v2.yaml`](./openapi-v2.yaml) on Mudu servers only.
- **Verification Criteria**:
  - Run `re-spec/sources/sparktraffic-api-php` integration test suite pointed solely at local Mudu `/v2` test server -> `100%` SDK model/enum compatibility.
  - Single-mode vs partitioned stats tests: `/get-website-traffic-project-stats` and `/get-website-traffic-project-realtime-stats` return required `supply_mode` when scoped by `unique_id` or `supply_mode`, return `by_supply_mode` partitioned totals (`not: [hits, visits, series]`) when both are omitted, and return `400 BadRequest` on conflicting or unsupported `supply_mode` values.
  - Negative auth checks (`401` invalid key, `429` rate limit, `400` BadRequest format `{ method, error }`).

### Epic P2-03: Campaign CRUD, URL/Geo Catalogs & Credit Hold Lifecycle
- **Scope**: Project orchestration (`website_traffic`, `testing`), canonical `supply_mode` enforcement (immutable post-creation), tier entitlements (`economy`/`pro`/`expert`), country/city catalogs, URL/split counter, day-of-week & 24x7 hourly schedule curves, and pre-execution `reserved_hold` locking.
- **Verification Criteria**:
  - Lifecycle tests (`draft -> active <-> paused -> no_credits -> deleted -> recovered`) release exact unused `reserved_hold` credits once per reservation.
  - Attempting to mutate `projects.supply_mode` on `modify` / `PATCH` returns `400 BadRequest`.

### Epic P2-04: Billing Checkout, Coupons, VAT/GSTIN, Subscriptions & Idempotent Webhooks
- **Scope**: Stripe PaymentIntent + PayPal Orders v2 checkout, 64-hex `checkout_token` idempotency, VAT/GSTIN rules, coupon engine, subscription pause/resume/cancel/top-up, and `payment_webhook_events` deduplication + `reconciliation_required` admin queue (`fail_closed_reconcile` on crashed gateway calls).
- **Verification Criteria**:
  - Replay identical Stripe/PayPal webhook 5x -> single `ledger_transaction` credited.
  - Simulated gateway timeout after payment API call transitions order/subscription cleanly to `reconciliation_required` with **zero** automatic duplicate charge/refund requests.
  - Chargeback webhook freezes active campaigns, records reversing `chargeback` entry, and flags reconciliation.

---

## Priority 1 — Mode A Synthetic Telemetry (`supply_mode = "synthetic"`, Week 4 Estimate)

### Epic P3-01: Labelled Synthetic Simulation Engine & WebSocket Real-Time Dashboard
- **Scope**: BullMQ simulator honoring configured speed, bounce rate, return rate, device split, day-of-week, and hourly curves; persists strictly to `telemetry_synthetic_events` (`CHECK (supply_mode = 'synthetic')`); pushes WebSocket frames via short-lived tickets (every frame tagged `supply_mode: "synthetic"`); supports optional Google Measurement Protocol validation-only dry runs (`/debug/mp/collect`).
- **Verification Criteria**:
  - UI & API visibly label `supply_mode = "synthetic"`; synthetic rows never enter Mode B (`telemetry_test_*`) or Mode C (`ad_*`) tables.
  - Duplicate BullMQ delivery / `event_id` replays ignored via unique `(project_id, event_id, bucket_date)`.

---

## Priority 2 — Mode B Authorized Website & Load Testing (`supply_mode = "authorized_test"`, Weeks 5–6 Estimate)

### Epic P4-01: Domain Ownership Verification & Multi-Layer SSRF Guardrails
- **Scope**: DNS TXT & `.well-known/mudu-verify.txt` ownership flow (`VERIFIED_DOMAIN_TTL_DAYS` validity configured per owner policy), DNS-pinning resolver, IPv4/IPv6 private/metadata CIDR denylist (`127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `100.64/10`, `::1`, `fe80::/10`, `fc00::/7`, `::ffff:0:0/96`), `page.route` redirect/subresource re-validation, `nftables` egress firewall, and third-party ad/payment abort blocklist.
- **Verification Criteria (Mandatory Security Suite)**:
  - Red-team SSRF harness (`127.0.0.1`, `169.254.169.254`, `[::ffff:127.0.0.1]`, verified-domain `302` redirect to RFC1918, simulated DNS-rebinding TOCTOU) blocks **100%** of attempts prior to TCP socket connect.
  - Unverified or expired (`> VERIFIED_DOMAIN_TTL_DAYS`) domains rejected at API and worker layers.

### Epic P4-02: Playwright Browser Journeys, k6 Workers & Crash-Injection Verification
- **Scope**: Fresh per-job `BrowserContext` navigating verified `urls-1 -> urls-2 -> urls-3`, respecting dwell/scroll/outbound/form toggles on verified domains only, k6 load runner, target circuit breaker (`TARGET_BREAKER_FAILURE_THRESHOLD` failures in `TARGET_BREAKER_WINDOW_SEC` opening for `TARGET_BREAKER_COOLDOWN_SEC`), instant Valkey `kill_switch` (`KILL_SWITCH_ABORT_SLO_MS`), and decoupled `execution_attempts` crash handling (`refund_unverified`, `attempt_no <= MAX_ATTEMPTS_PER_SLOT`, lease `EXECUTION_LEASE_TTL_SEC`).
- **Verification Criteria (Crash & Uncertain-Outcome Suite)**:
  - **`SIGKILL` Mid-Flight Crash Test**: Inject `SIGKILL` into `worker-testing` while `state = 'executing_external'` -> verify slot transitions cleanly to `indeterminate_crash` on `EXECUTION_LEASE_TTL_SEC` expiry, respects `MAX_ATTEMPTS_PER_SLOT` retry cap without unbounded target flooding, commits ledger settlement **once** via `refund_unverified` (refunding unverified hold to `available`), and exposes `indeterminate_crash` in operational telemetry.
  - Mid-run campaign pause and target `503` circuit-breaker tests abort within `KILL_SWITCH_ABORT_SLO_MS` / after `TARGET_BREAKER_FAILURE_THRESHOLD` failures and refund exact remaining holds.

### Epic P4-03: Defensive Analytics Evaluation Harness & GA4 False-Negative Reporting (`AC-01`–`AC-08`)
- **Scope**: Owned-origin / local collector harness comparing three distinct denominators (`origin_requests`, `browser_sessions`, `analytics_ingested`) across raw HTTP vs honest stock Playwright runs (`navigator.webdriver` unaltered, zero evasion/spoofing), SSRF-safe Analytics Tag Counter Scanner (`GA4`, `Jetpack`, `HiStats`, `Comscore`, `Statcounter`), observable Mode A/B UI controls (device %, geo, UTM, behavior toggles, 30-day & realtime charts), volatile `run_salt` HMAC-IP minimization, stop controls, and one-click reversible fixture purge.
- **Acceptance Criteria (`AC-01`..`AC-08`)**:
  - Unverified or SSRF targets rejected before TCP connect; zero stealth evasion code.
  - Evaluation reports output exact GA4 baseline false-negative rate vs multi-signal automated detection breakdown without mixing `Mode C`.
  - Volatile `run_salt` and per-run event rows purge cleanly without leaving raw IPs or stable device fingerprints.

---

## Priority 3 — Mode C Publisher & Advertising Network (`supply_mode = "ad_network"`, Weeks 7–10 Estimate)

### Epic P5-01: Publisher Onboarding, Domain Verification & Placement Inventory
- **Scope**: Publisher portal, DNS TXT / `/.well-known/mudu-publisher.txt` domain verification, ad placement CRUD (`native_card`, `banner_display`, `text_link`), signed JS slot tag, and category/geo/floor controls.
- **Verification Criteria**: Multi-tenant isolation prevents Publisher A from reading or altering Publisher B sites/placements/balances.

### Epic P5-02: Ad Delivery, Targeting, Pacing & IVT Quality Engine
- **Scope**: Fastify `/ad/serve` + `/ad/click/{token}` (`AD_MATCH_LATENCY_P95_TARGET_MS`), Valkey token-bucket pacing (`AD_PACING_BUCKET_INTERVAL_SEC`), MaxMind GeoIP matching, two-stage `ad_impressions -> ad_clicks -> ad_verified_visits` pipeline, GIVT/SIVT detection calibrated per [`./ARCHITECTURE_BLUEPRINT.md`](./ARCHITECTURE_BLUEPRINT.md) Section 8 (datacenter ASNs, subnet burst caps via `IVT_SUBNET_BURST_CAP_PER_WINDOW`, click-render timing below `IVT_MIN_CLICK_RENDER_MS`, WebDriver/self-click rejection).
- **Verification Criteria**:
  - Datacenter/WebDriver clicks classify `sivt`, record zero advertiser paid spend, and accrue zero publisher revenue.
  - Token-bucket pacing stays within owner-approved `AD_PACING_TOLERANCE_PCT` of configured hourly/daily curves under burst traffic fixture.

### Epic P5-03: Publisher Liability Ledger, Fail-Closed Payouts & Advertiser Reporting
- **Scope**: Double-entry settlement (`reserved_hold` -> `platform_revenue` + `publisher_pending` -> `PUBLISHER_EARNINGS_HOLD_DAYS` maturation -> `publisher_available`) and `payout_attempts` execution with `fail_closed_reconcile` protection (zero blind payment/payout retries).
- **Verification Criteria**:
  - Conservation audit across 10,000 simulated clicks: total Mode C advertiser spend equals `platform_revenue + publisher_payable + refunds` exactly (`0` rounding drift).
  - **Payout Crash Injection Test**: Drop payment-provider connection mid-transfer (`executing_external`) -> `payout_attempts` enters `indeterminate_crash -> reconciliation_required`, zero duplicate transfer dispatched on worker restart, and ledger balances settle once external state is reconciled.

---

## Priority 4 — Authorized SEO & Backlink Monitoring Modules (Weeks 11–12 Estimate)

### Epic P6-01: Google Search Console Integration & Local/Keyword Analytics
- **Scope**: `AES-256-GCM` KMS-encrypted GSC OAuth vault, search analytics import, and authorized DataForSEO / server-proxied Google Places keyword & local rank tracking (**no** artificial click bots).

### Epic P6-02: Backlink Monitoring, Link Health Verifier & Clean-Room Referral/Marketing Site
- **Scope**: **Backlink Monitoring only** (`backlink_monitors`, `backlink_check_snapshots`: automated HTTP verification of user-owned/tracked backlink status codes, `rel` attributes, anchor text, and target URL presence + change alerts), plus clean-room marketing pages and Referral/Cashback ledger.
- **Explicit Scope Exclusion**: Backlink outreach and paid backlink placement marketplaces remain **excluded / unapproved** and must not be implemented in Mudu.

---

## Priority 5 — Production Hardening, Audit & Pilot Gate (Post-Build)
- Independent security audit (SSRF bypass tests, KMS token encryption, payment webhook signature validation, tenant isolation).
- Automated daily financial ledger vs external payment settlement reconciliation job.
- Controlled Mode C publisher pilot cohort before general traffic-network launch; Android app remains **deferred**.
