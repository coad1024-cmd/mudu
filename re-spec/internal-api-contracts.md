# Internal SPA Observations & Proposed Mudu Clean-Room `/v1/*` Contracts

This document strictly separates:
- **Part A — Passive Client-Side Observations (`[Observed (Client Call Site)]`)**: Static reference inventory of unauthenticated SPA call sites seen in `re-spec/sources/` (`window.jsAppRoutes` and `batch1`–`batch4`), recorded for traceability without server payload claims (`[Unknown]` unless backed by official docs) and **excluding** all privileged/admin vendor routes from actionable contracts.
- **Part B — Proposed Mudu Clean-Room `/v1/*` Control-Plane & WebSocket Contracts (`[Proposed]`)**: Independently designed Fastify + Zod contracts enforcing canonical `supply_mode`, DB mapping, tenant ownership, SSRF guards, append-only ledger holds, and approved MVP scope.

For the SparkTraffic SDK-compatible v2 API, see [`./openapi-v2.yaml`](./openapi-v2.yaml). For platform topology and failure recovery, see [`./ARCHITECTURE_BLUEPRINT.md`](./ARCHITECTURE_BLUEPRINT.md).

---

## Part A — Passive Client-Side Observations (Non-Actionable Static Reference)

> **Non-Actionability Rule**: Items in Part A document client-side JS references seen passively in unauthenticated SPA bundles (`login-firstparty` and Batches 1–4). They are **not** actionable Mudu contracts, are **not** executed against upstream servers, and omit all admin/privileged vendor routes (staff operations, price overrides, Top-100 toggles, template administration, and raw third-party webhook listener paths). Server-side behavior and authorization checks on unauthenticated client call sites remain **`[Unknown]`**.

### A.1 Real-Time WebSocket Client Subscription (Reverb / Pusher Protocol)
- **Observed Client Setup (`[Observed]` in `reverb-BkOhBFF6.js`, `useWebsiteTrafficDemoPause-DteuCJks.js`)**:
  - Broadcaster client: Pusher/Reverb WebSocket subscribing to private channel pattern ``user.${userUniquekey}`` via `/broadcasting/auth`.
  - Observed client listener events:
    1. `.website-traffic.realtime-updated` — reads `traffic_type` (`"hits" | "visits"`).
    2. `.website-traffic.daily-updated` — reads `traffic_type` (`"hits" | "visits"`).
    3. `.website-traffic.map-updated` — reads `project_ids`, `project_unique_keys`, `revision`, and optional `map_cities_by_project` (`{ countryCode, cityName, latitude, longitude, visits }`).

### A.2 Observed Unauthenticated SPA Feature Surfaces (`[Observed (Client Call Site)]`, Server `[Unknown]`)
- **Account, Session & Trial Flows**:
  - Client JS references Laravel Sanctum CSRF bootstrap, landing A/B experiment assignment, inline login/registration/email-confirmation popups, Google OAuth, phone confirmation, user profile/timezone/interface settings, and user API key management (`title`/`id`).
  - *Note on client query parameters (`[Unknown]` Restriction Scope)*: Certain unauthenticated client helpers attach frontend configuration tokens/query params (`apiSecretAuth`, `googleapisPlacesApiKey`, `turnstileSiteKey`); restriction scope is `[Unknown]` and Mudu never replicates client-embedded tokens.
- **Website Traffic UI Capabilities**:
  - `Project-swXKyZh6.js`, `useWebsiteTrafficDemoPause-DteuCJks.js`, `Project-BIhj9uqr.js`, and store modules configure:
    - Daily pace (`speed`), `inner_urls_count`, RSS/Sitemap sync, analytics counter detection (`GA4`, `Jetpack`, `HiStats`, `Comscore`, `Statcounter`), geo country/city percentages, map Topo/GeoJSON overlays, day-of-week & `24x7` hourly curves, 600s demo timer, and demo quick-question prompts (`demo_quick_questions`).
- **Billing, Plans, Cart, Subscriptions & Loyalty UI Capabilities**:
  - Plan catalog & feature matrices, cart item management, promo coupons, VAT/EU-VAT & Indian GSTIN settings, loyalty streak/tier bonus state, and credit upward conversion at fixed integer ratios `floor(credits * Q[oldSize] * D[newSize])` (`unlim: 1`, `unlim_pro: 2`, `unlim_expert: 3`).
  - Payment UI adapters observed for Stripe PaymentElement (`checkout_token`), PayPal JS SDK, CommerceGate, Unlimit, FastSpring SBL, Pix QR, Crypto UI assets, Bank Transfer pro-forma PDF/invoice UI, and Cashback balance checkout.
  - Subscription lifecycle controls (`pause`, `resume`, `cancel`, `restore-cancel`, per-product top-up, upgrade quote) and UI operational warning labels (`missing_payment_attempt`, `payment_not_completed`, `payment_type_mismatch`, `reconciliation_required`).
- **SEO, Local SEO, Keyword Research, Backlinks & Affiliates UI Capabilities**:
  - SEO Traffic UI includes Google Search Console OAuth connect/sync/import UI, click history, rank/position UI, and artificial click settings *(excluded in Mudu)*.
  - Local SEO UI includes Google Places `place_id` selection, directional action counters (`car`/`walk`/`bike`/`bus`/`call`/`website`), and DataForSEO webhook integration metadata.
  - Keyword Research UI submits keyword/country/size orders and retrieves report downloads.
  - Upstream SPA includes a Backlinks placement catalog/order flow (`auto`/`manual` by `ahrefs_domain_id`); **excluded / unapproved in Mudu**, which scopes Phase 6 strictly to **Backlink Monitoring**.
  - Affiliates UI exposes invite/cashback tracking and agency inquiry forms.
- **Explicit Absence in Inspected Client Inputs (Scoped Non-Observed Surface)**:
  - Within inspected inputs (`window.jsAppRoutes` on unauthenticated `/login`, `useRoutes-IsMtFC2n.js`, unauthenticated `www.sparktraffic.com/publishers` capture `ev_6a73...`, and the `65` analyzed first-party SPA chunks), **no** publisher portal role, publisher site ownership verification flow, ad placement/zone CRUD, ad-tag serving contract, or publisher payout/withdrawal UI was observed. Authenticated views, partner subdomains, and internal backends remain **`[Unknown]`**.

---

## Part B — Proposed Mudu Clean-Room `/v1/*` Control-Plane & WebSocket Contracts (`[Proposed]`)

All Mudu control-plane endpoints use Fastify + Zod schemas, strict multi-tenant authorization (`user_id` ownership check), and **one canonical wire field** **`supply_mode`** (`"synthetic" | "authorized_test" | "ad_network"`) mapped 1:1 to PostgreSQL `projects.supply_mode` (`supply_mode_t`, immutable after creation). Unsupported `supply_mode` values fail closed with `HTTP 400`.

### B.1 Auth, API Keys & Real-Time WebSocket Contract
| Method | Clean-Room Path | Contract & Security Invariant |
|---|---|---|
| `POST` | `/v1/auth/register`, `/v1/auth/login`, `/v1/auth/logout`, `/v1/auth/oauth/google` | Argon2id password hashes, CSRF-protected HTTP-only `SameSite=Lax` sessions, per-IP rate limiting in Valkey |
| `GET/POST/DELETE` | `/v1/api-keys`, `/v1/api-keys/{id}` | Scoped `/v2` API keys stored solely as `SHA-256` digests (`key_prefix` displayed once at creation) |
| `POST` | `/v1/ws/ticket` | Issues single-use opaque Valkey ticket (`WS_TICKET_TTL_SEC` lifetime) bound to `user_id` + allowed channel scope |
| `WS` | `/v1/stream/projects?ticket=...` | Emits `{ event: "realtime.updated" | "daily.updated" | "map.updated", project_id, supply_mode, revision, payload }`; every frame **must** declare `supply_mode` (`synthetic` \| `authorized_test` \| `ad_network`) — simulated, test, and ad-network streams never interleave unlabelled |

### B.2 Campaign Orchestration, Verified Domains & Mode-Segregated Telemetry
| Method | Clean-Room Path | Contract & Security Invariant |
|---|---|---|
| `POST` | `/v1/verified-domains`, `/v1/verified-domains/{id}/verify` | Initiates DNS TXT (`_mudu-verify=<token>`) or `/.well-known/mudu-verify.txt` ownership challenge (`VERIFIED_DOMAIN_TTL_DAYS` expiry) required prior to `supply_mode = "authorized_test"` execution |
| `GET/POST/PATCH` | `/v1/projects`, `/v1/projects/{id}` | Requires canonical `supply_mode` (`synthetic` default unless verified domain attached for `authorized_test` or approved campaign for `ad_network`). `supply_mode` is immutable after creation (`400` on change attempt). `tier` (`economy` \| `pro` \| `expert`), `schedule`, `targeting`, `urls`, `kill_switch` |
| `POST` | `/v1/projects/{id}/pause`, `/v1/projects/{id}/resume`, `/v1/projects/{id}/clone` | Writes atomic PostgreSQL status + Valkey instant pause flag (worker abort within `KILL_SWITCH_ABORT_SLO_MS`) |
| `GET` | `/v1/projects/{id}/stats`, `/v1/projects/{id}/realtime` | Single-mode series/metrics tagged with required `supply_mode` (reads ONLY the corresponding mode table: `telemetry_synthetic_events`, `telemetry_test_runs`, or `ad_verified_visits`) |
| `POST` | `/v1/projects/{id}/scan-counters` | SSRF-guarded inspection of verified project HTML detecting `GA4`, `Jetpack`, `HiStats`, `Comscore`, and `Statcounter` tags |
| `GET/POST` | `/v1/eval-runs`, `/v1/eval-runs/{id}/report`, `/.../purge` | Defensive evaluation harness executing owned-target / local-collector raw HTTP vs honest Playwright comparisons, outputting GA4 false-negative & signal reports, with reversible fixture purge |
| `GET` | `/v1/analytics/stats?supply_mode=...` | Account-wide stats endpoint matching `openapi-v2.yaml`: requires single `supply_mode` query param OR returns `{ partition_mode: "by_supply_mode", by_supply_mode: { synthetic, authorized_test, ad_network } }` — never a cross-mode aggregate sum |
| `POST` | `/v1/projects/{id}/rss-sync` | SSRF-guarded server-side RSS/Sitemap fetch verifying domain ownership & pinning public IPs |

### B.3 Billing, Double-Entry Ledger, Subscriptions & Webhooks
| Method | Clean-Room Path | Contract & Security Invariant |
|---|---|---|
| `GET/PATCH` | `/v1/billing/profile`, `/v1/billing/history`, `/v1/billing/balances` | Reads computed balance per `(account_kind, bucket)` from append-only double-entry `ledger_entries`; no mutable balance column updates |
| `POST` | `/v1/billing/convert-credits` | Atomic ledger swap converting `economy` -> `pro` -> `expert` at `1 : 2 : 3` ratio (`floor(credits * Q[old] * D[new])`) |
| `POST` | `/v1/billing/checkout/stripe-intent`, `/v1/billing/checkout/paypal-order`, `/.../capture` | Requires client 64-hex `checkout_token` idempotency key + server-computed VAT/GSTIN + coupon rules |
| `GET/POST/PATCH` | `/v1/subscriptions`, `/v1/subscriptions/{id}/{pause|resume|cancel}` | Clean subscription state machine (`active`, `paused`, `canceled`, `reconciliation_required`) |
| `POST` | `/v1/webhooks/stripe`, `/v1/webhooks/paypal` | Signature-verified handlers deduplicated via `UNIQUE(provider, provider_event_id)` writing atomic `ledger_transactions`; crashes mid-external call enter `reconciliation_required` (`fail_closed_reconcile`) rather than blind retry |

### B.4 Mode C Publisher Portal & Ad-Serving Engine
| Method | Clean-Room Path | Contract & Security Invariant |
|---|---|---|
| `POST` | `/v1/publishers/sites`, `/v1/publishers/sites/{id}/verify` | Publisher onboarding & DNS TXT / `/.well-known/mudu-publisher.txt` ownership verification |
| `GET/POST/PATCH` | `/v1/publishers/sites/{id}/placements` | Ad slot creation (`native_card`, `banner_display`, `text_link`), allowed categories, geo restrictions, floor CPM/CPC |
| `GET` | `/ad/serve`, `/ad/click/{token}` | Low-latency Valkey token-bucket paced matcher (`AD_MATCH_LATENCY_P95_TARGET_MS` target; `AD_PACING_BUCKET_INTERVAL_SEC` buckets) emitting signed HMAC view/click tokens and two-stage `ad_impressions` -> `ad_clicks` -> `ad_verified_visits` attribution |
| `POST` | `/v1/publishers/payouts`, `GET /v1/publishers/ledger` | Withdraws matured (`PUBLISHER_EARNINGS_HOLD_DAYS` SIVT/chargeback window) `publisher_available` balance via `payout_attempts` (`fail_closed_reconcile` with zero blind retries if gateway outcome is `indeterminate_crash`) |

### B.5 Authorized SEO & Backlink Monitoring Modules
| Method | Clean-Room Path | Contract & Security Invariant |
|---|---|---|
| `GET/POST/DELETE` | `/v1/seo/gsc/{status,authorize,callback,sync,import}` | AES-256-GCM KMS-encrypted Google Search Console OAuth refresh tokens; imports verified search queries/impressions/clicks (**no** artificial SERP click bots) |
| `POST/GET` | `/v1/seo/local-projects`, `/v1/seo/keyword-research/orders` | Authorized DataForSEO & backend-proxied Google Places lookups (zero client API key leakage) |
| `GET/POST/DELETE` | `/v1/backlink-monitors`, `/v1/backlink-monitors/{id}/checks` | **Backlink Monitoring only** (tracks customer-owned/verified target backlinks: HTTP status, canonical/`rel` tag, target href presence snapshots); outreach/placement marketplace is **excluded** |
