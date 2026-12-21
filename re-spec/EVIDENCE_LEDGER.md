# SparkTraffic Reverse-Engineering Evidence Ledger

> **Clean-Room Isolation**: All raw captured bundles, browser exports, copied upstream pages/specs, and full AST JSON dumps remain quarantined locally inside `.gitignore`d [`re-spec/sources/`](sources/) and [`re-spec/evidence/raw/`](evidence/raw/). Production Mudu code in `apps/` and `packages/` must **never** copy SparkTraffic assets, styling, branding, or client configuration tokens.
>
> **Provenance Taxonomy**:
> - **`[Observed]`**: Directly seen in passive unauthenticated HTTP captures, SPA module source/AST dumps, or REA capture artifacts.
> - **`[Documented]`**: Explicitly stated in official SparkTraffic OpenAPI (`v2.0.6`), `sparktraffic-api-php`, or public marketing/policy pages.
> - **`[Inferred]`**: Engineering interpretation derived from observed client logic, state machines, or schema constraints.
> - **`[Unknown]`**: Server-side implementation, access-restriction scope, uninspected authenticated/partner/subdomain portals, or live traffic delivery supply mechanics not provable from reviewed passive public artifacts.

---

## 1. Passive Evidence Corpus & Cryptographic Provenance

All observations in Phase 1 were collected passively from public endpoints with zero active probing against customer or private routes.

### 1.1 Official API Specifications & SDKs (`[Documented]`)
| Artifact | Repository-Relative Location | Version / Digest | Scope & Notes |
|---|---|---|---|
| Official PHP SDK | `re-spec/sources/sparktraffic-api-php` | Commit `3d64d50c9dceb6a3d9d74dd7aa46093121241fb9` | PSR-4 `SparkTraffic\` Guzzle client (`SparkTrafficClient.php`), 3 models, 3 enums, 4 typed exceptions, PHPUnit suite |
| Upstream OpenAPI 3.0.0 Spec | `re-spec/evidence/raw/sparktraffic-upload-api.json` | `v2.0.6`, 18,520 bytes | Downloaded `HTTP 200` from `https://app.sparktraffic.com/upload/api.json` (`server: https://v2.sparktraffic.com`); quarantined in `raw/` |

### 1.2 Public Web & Policy Corpus (`[Documented]` / `[Observed]`)
| Artifact | Repository-Relative Location | Size | Key Claims / Observations |
|---|---|---|---|
| Marketing & Policy Alternates (`*.md`) | `re-spec/evidence/raw/public-pages/` (`buy-backlinks.md`, `buy-website-traffic.md`, `delivery-policy.md`, `increase-organic-traffic.md`, `local-maps-seo.md`, `pricing.md`, `publishers.md`, `refund-policy.md`) | ~128 KB across 8 files | Credit pricing tiers (`$9.96` Mini 60K, `$57.96` Large 500K, `$699.96` Ultimate 10M, one-time `$0.08/1K+`); SEO Traffic `$0.15/credit+`; Local SEO `$29.96`/`$49.96`/`$99.96` per mo; Publisher monetization claims & anti-bot warnings; quarantined in `raw/` |
| Unauthenticated `/login` Shell | Passive `GET https://app.sparktraffic.com/login` (transient inspection; not saved in git) | 49,380 bytes HTML | Exposed `window.jsAppRoutes` route table (`>130` named Laravel routes) and `window.jsAppData` frontend configuration object |

### 1.3 REA Browser Captures & Script Exports (`[Observed]`)
Both browser captures ran unauthenticated with `header_values: false` (excluding HTTP request/response header values such as `Cookie` and `Authorization` from network trace captures) and remain quarantined under `re-spec/evidence/raw/`.

| Run | Target URL | Evidence ID | Verified Local Digest & Export | Limitations |
|---|---|---|---|---|
| Login Page Capture | `https://app.sparktraffic.com/login` | `ev_7c86991749a97d2392f5c6af72947638c5aca0367e58e6ff15e5421862744171` | Capture SHA-256 `e9887d042b15c5b9fe179169c691620ddd98a9ebe7d04493dca8e972e000a4ae` (verified against local manifest); Export `ev_154f4b8ba1cd260a8f1aef97d6b481f3c158a6d7a894731b93a916cd8d7cded2` (`re-spec/evidence/raw/login-scripts/`, 34 scripts) | Step 1 `wait_for #auth-form-header-vue` timed out at `15000ms` (248 captured events from Step 0 `goto_start`). |
| Publishers Page Capture | `https://www.sparktraffic.com/publishers` | `ev_6a737b8a9977dd1406d7db790a85deb917796178864d5b1b4b966e6554d7c51e` | Capture SHA-256 `1631e7c5126da48f4bff05767e5a54154e024fe2876e4e317dd0d36962e6dbd5` (verified against local manifest); Export `ev_fb8933fbb75d42278fd8861c9f7b7dac3376940f460964bfa80be4a85aa0d315` (`re-spec/evidence/raw/publishers-scripts/`, 29 scripts, 258 events) | Public page only; `<form id="wf-form-Sign-Up-Form-Demo">` submits advertiser `type_traffic=website-traffic`, not a publisher zone onboarding flow. |

### 1.4 REA Static JavaScript Bundle Analysis (`[Observed]`)
- **SPA Build Mirror**: Downloaded all `544` unique `.js` chunks referenced by `https://app.sparktraffic.com/build/manifest.json` (`606` manifest entries, `5,674.7 KiB`, `0` failed downloads) into `.gitignore`d `re-spec/sources/app-bundle/build`. Directory subject SHA-256 recorded by REA: `69b67071d87fc0152f8faf296bb491bb9b5258556637305e4cf7910beb9f4fe0`.
- **Curated Indexes & Quarantined Dumps**: Curated path/summary metadata sits in `re-spec/evidence/{first-party-paths.json, core-domain-paths.json, login-firstparty-paths.json, login-firstparty-summary.json, batch*-paths.json, batch*-routes.json}`; full raw analysis dumps live under `re-spec/evidence/raw/*-analysis.json` and `re-spec/evidence/raw/login-firstparty-summary-req.json`.

| Batch | Selected Files | Findings | AST Nodes | Bytes Read | Parse Failures | Analysis Evidence ID | View Evidence ID |
|---|---:|---:|---:|---:|---:|---|---|
| `login-firstparty` | 19 | 2,071 | 45,977 | — | 0 | `ev_e59979b3507a9a3793c4d12c078c5fd824060f8778406cc68ae7b101db11cc25` | `ev_af816569d46b0a1274cc791e7bfef569f4246403506d3644af4cb7ce484cafe5` |
| `batch1-stores` | 15 | 2,307 | 77,320 | 302,410 | 0 | `ev_eeec26d528252611638b5e0a230beae7c380a459d073c979d224b852fd815bcc` | `ev_f39a2cff8ffffec6fec6a064fa9ef9b5d2635a7c7d1505aa2494c9f0516d4831` |
| `batch2-wt` | 9 | 615 | 98,849 | 361,367 | 0 | `ev_d13bda989fc763d673aaf089b909f4d125a1e49f6b8608cccc1c288d779711a0` | `ev_b2fa20b487ec69907f674d5512f8d87d75e9fc8eb9522b72eb52fca7b85be835` |
| `batch3-billing` | 24 | 1,346 | 182,700 | 701,499 | 0 | `ev_28a1283da69546b822650cf380a69ae90819497026376689da9d7491f71ee170` | `ev_773f99588d689245a6aecf23df293e36b152a06866ed4e83ce2ee81855286d25` |
| `batch4-seo` | 20 | 1,204 | 108,853 | 439,207 | 0 | `ev_46761855f93de86ffc71eed4e2c25ac0534d7792298f4070912c7e17b99bf502` | `ev_9e97c678f2ab22b0149705b50d8ca5fb0e2f17bbeefa28b184149e0bf5b46896` |
| **Batches 1–4 Total** | **68 batch selections / 65 unique modules** (3 shared billing stores in Batch 1 & Batch 3; 1 UI empty-state helper `VNotFoundProjects-T19GiKE5.js` excluded from AST batching) | **5,472** | **467,722** | **1,804,483** | **0** | — | — |

---

## 2. Classified Architectural Findings

### 2.1 Frontend & Real-Time Delivery Stack
- **`[Observed]` Multi-Brand Dual-Stack Laravel + Vue 3 SPA**: `app.sparktraffic.com` serves Laravel Blade shells embedding `window.jsAppRoutes`, `window.jsAppData`, Laravel Sanctum CSRF (`sanctum/csrf-cookie`), and Vite/Rolldown ES modules using Vue 3 + Pinia (`useRoutes`, `experiments`, `plans`, `billing-balance-page`, `loyalty-bonus`, `payment-order`, `extractKeywords`, `billing-history`) + Vuex (`userNotifications`, `checklistsWidget`). It toggles SparkTraffic vs Upseo feature visibility via the `experiments` store (`isSparktraffic`, `isUpseo`, `showLocalSeo`, `showKeywordResearch`, `showClickHistory`, `showAveragePosition`, `hidePro`, `isNewLayoutSeotraffic`).
- **`[Observed]` Real-Time WebSockets via Laravel Reverb**: `reverb-BkOhBFF6.js` and `useWebsiteTrafficDemoPause-DteuCJks.js` connect to private channel ``user.${userUniquekey}`` via `/broadcasting/auth`, listening for:
  - `.website-traffic.realtime-updated` (`traffic_type: "hits" | "visits"`)
  - `.website-traffic.daily-updated` (`traffic_type: "hits" | "visits"`)
  - `.website-traffic.map-updated` (`project_ids`, `project_unique_keys`, `revision`, optional `map_cities_by_project` containing `{ countryCode, cityName, latitude, longitude, visits }`)
- **`[Observed]` Marketing Frontend (`www.sparktraffic.com`)**: BunnyCDN-served Webflow static pages. Client scripts inspect A/B experiment assignment and landing registration flows; Mudu does not copy marketing copy, layouts, or client assets.
- **Browser Configuration & Token Surface**:
  - **`[Observed]`**: Unauthenticated HTML / JS bundle modules reference client configuration keys/identifiers (`jsAppData.googleapisPlacesApiKey`, `turnstileSiteKey`, Reverb app key, `googleClientId`, and query parameter `apiSecretAuth` on client calls to `/api/v1/check-website` and `/api/keywords/get-extract-keywords`).
  - **`[Unknown]`**: Server-side restriction scope (whether third-party keys enforce HTTP-referrer/origin allowlists, whether `turnstileSiteKey` is intentionally public, and how `apiSecretAuth` is validated) cannot be determined from passive client artifacts and is not classified as a confirmed vendor secret defect.
  - **Mudu Clean-Room Policy**: Proxy third-party APIs exclusively through `apps/api` and issue short-lived, tenant-scoped tickets/tokens rather than exposing client configuration tokens in browser state.

### 2.2 Product Modules, Pricing Math & Tiers
- **`[Observed]` Website Traffic Tiers (`economy`, `pro`, `expert`)**:
  - `Project-swXKyZh6.js` and `Cart-CHxEjI1n.js` define quality scores and feature gates:
    - **Economy (`unlim`, 10%)**: Base global/device/time-on-page settings (`speed`, basic URLs).
    - **Professional (`unlim_pro`, 50%)**: Unlocks Residential Geo IPs, Cities Geo Targeting (`cities_geo_targeting`), RSS & Sitemap (`rss_feed_or_sitemap`).
    - **Expert (`unlim_expert`, 100%)**: Unlocks Click/Scroll/Form Submit Events (`scroll_events`, `click_outbound_events`, `form_submit_events`), Countries Geo Targeting (`countries_geo_targeting`), Automatic Crawler (`allow_auto_crawl` for entry/inner/exit), Randomize session time (`randomize_time_on_page`), Random Rate (`random_rate`), UTM Campaigns (`utm_campaigns`), Shorteners (`using_shorteners`), Caching/Minimize CPU load, Day-of-Week curve (`day_of_week_traffic_volume_change`: defaults Mon 100, Tue 125, Wed 143, Thu 110, Fri 100, Sat 56, Sun 66), Custom Hourly Speed (`24 x 7` percent array), Time-of-Day GMT timezone curve, Auto-sync RSS/Sitemap (`PATCH /api/guaranteed/projects/{id}/update-urls-from-rss`).
  - **`[Observed]` Demo Project Behavior**: 10-minute demo window (`600000` ms) capped at `demoMaxCountClicks` (`2000` default), polls `/api/v1/website-traffic/projects/{id}`, renders live SVG city map (`Project-BIhj9uqr.js`), collects `demo_quick_questions` (`purpose`, `demo_status`, `paid_plan`), and converts via `PUT /api/v1/website-traffic/projects/{id}/convert-demo`.
  - **`[Observed]` Daily Visits vs Page Views Math (`Project-swXKyZh6.js`)**:
    - Non-lifetime projects compute `countUrls = inner_urls_count + 2`. Daily page views (`q`) = `visits * countUrls`, minimum payload sent to API is `max(200, round(visits * countUrls))`. When URL shortening is toggled, estimated view deduction is `-round(q / (url_array ? 4 : 3))`. Max URL count unlocks by speed tier (`<=2000: 10`, `<=10000: 50`, `<=20000: 100`, `<=33000: 500`, `>33000: 1000`).
    - **`[Documented]` Upstream Specification Definition of `speed`**: Upstream OpenAPI `v2.0.6` (`re-spec/evidence/raw/sparktraffic-upload-api.json`) defines `WebsiteTrafficProject.speed` as `"0 to 100, percentage of the traffic to be delivered"`, while `sparktraffic-api-php` (`src/Models/WebsiteTrafficProject.php`) types `$speed` as nullable `?int` without enforcing a `0..100` client-side cap.
    - **`[Observed]` Live SPA Transmission Units for `speed`**: In `Project-swXKyZh6.js` (`batch2-wt`), the SPA sends `0..100` solely on `_lifetime` plans, whereas on standard daily plans it sends daily page views (`max(200, round(visits * countUrls))` up to `1,000,000 * countUrls`). *(In `./openapi-v2.yaml`, `speed` preserves `?int` / `minimum: 0` compatibility without `maximum: 100`.)*
- **`[Observed]` Credit Conversion Ratios (`BillingBalancePage-BeJJlMGp.js`)**:
  - Website Traffic credits convert upwards/across via `POST /api/v1/billing/website-traffic/convert-credits` using `floor(credits * Q[oldSize] * D[newSize])` where `Q = { unlim: 1, unlim_pro: 2, unlim_expert: 3 }` and `D = { unlim: 1, unlim_pro: 0.5, unlim_expert: 1/3 }` (i.e., **1 Pro = 2 Economy**, **1 Expert = 3 Economy**, **2 Expert = 3 Pro**).
- **`[Observed]` SEO Traffic, Local SEO, Backlinks & Keyword Research (Scope Filtered for Mudu)**:
  - **SEO Traffic**: Search engines (`Google`, etc.), keywords with optional `geo` + `state_id`, `only_search` (halves per-click credit rate: `base=1`, `geo_country=+0.5`, `geo_country_and_state=+1`, `device=+0.5`), daily limit fixed or `AUTO` min/max range, average position trendlines, click history log, and **Google Search Console OAuth** sync + keyword import. *(Mudu Policy Decision: Artificial search-click manipulation excluded; GSC integration & search analytics retained.)*
  - **Local SEO**: Google Places integration (`place_id` lookup, `car`/`walk`/`bike`/`bus`/`call`/`website` action tracking, `DataForSEO` integration).
  - **Backlinks**: Upstream SPA exposes publisher placement catalog/ordering (`auto` by DR tier, `manual` selection of `ahrefs_domain_id` domains, review/dispute UI). *(Mudu Policy Decision: Backlink outreach / placement marketplace is **excluded / unapproved**; Mudu implements **Backlink Monitoring** only.)*
  - **Keyword Research**: Paid orders (`add-order`, `keyword`, `researchSize`, `country`) and report downloads.
- **`[Observed]` Billing, Multi-Currency, Subscriptions, Coupons, Loyalty & Affiliates**:
  - Multi-currency cart & invoicing, VAT calculation (EU VAT + Indian GSTIN + `states-of-india`), coupons, pro-forma invoices.
  - Observed payment flows in client JS: Stripe PaymentElement + PaymentIntent (64-hex `checkout_token`), PayPal Direct JS SDK, CommerceGate, Unlimit, FastSpring SBL, Pix QR, Crypto UI assets, Bank Transfer invoice, and Cashback balance checkout.
  - Subscription UI lifecycle: `pause`, `resume`, `cancel`, `restore-cancel`, per-product top-up (`10%..200%`), upgrade quotes, loyalty streak/tier bonuses, and observed operational status enum values (`missing_payment_attempt`, `payment_not_completed`, `payment_type_mismatch`, `reconciliation_required`). *(Privileged internal admin/staff routes observed in JS tables are excluded from actionable contracts.)*

### 2.3 Server Internals, Publisher Network & Traffic Supply (`[Inferred]` / `[Unknown]`)
- **`[Inferred]` Database Schema**: Normalized entities deduced from client stores & public REST resources (`users`, `api_keys`, `projects_groups`, `website_traffic_projects`, `project_schedules`, `gsc_connections`, `local_seo_projects`, `keyword_research_projects`, `plans`, `plan_options`, `carts`, `orders`, `subscriptions`, `billing_settings`, `coupons`, `loyalty_ledgers`, and separated telemetry tables). Exact origin DDL remains `[Unknown]`.
- **`[Unknown]` Publisher Portal & Actual Traffic Supply Infrastructure (Scoped Absence Claim)**:
  - **`[Observed]` Absence Within Reviewed Unauthenticated Inputs**: Within the inspected unauthenticated artifacts (`window.jsAppRoutes` embedded on `/login`, `useRoutes-IsMtFC2n.js`, unauthenticated `www.sparktraffic.com/publishers` capture `ev_6a73...`, and the `65` analyzed first-party SPA chunks), no self-serve publisher registration portal, domain ownership verification flow, ad placement/zone CRUD, publisher ad-tag endpoint, or publisher payout/withdrawal UI appears. On `www.sparktraffic.com/publishers`, the inspected lead form submits advertiser `type_traffic=website-traffic` (`[Observed]`).
  - **`[Unknown]` Uninspected Surfaces & Supply Mechanism**: Authenticated portal areas, dedicated partner subdomains, private backend APIs, and the actual live delivery mechanism (real publisher ad placements vs traffic exchanges vs proxy headless browser automation) cannot be determined from these passive public artifacts and remain **`[Unknown]`**. Resolving supply behavior safely is gated on [`./BLACKBOX_EXPERIMENT_PROTOCOL.md`](./BLACKBOX_EXPERIMENT_PROTOCOL.md).

---

## 3. Clean-Room Quarantine & Confidentiality Screening Record

- **Quarantine State**: `re-spec/sources/` and `re-spec/evidence/` (including `re-spec/evidence/raw/`) are `.gitignore`d and remain local; `git ls-files --others --exclude-standard` exposes only `.gitignore` and the 7 clean-room specification files in `re-spec/`.
- **Automated Pattern Screen (Silent — Zero Token/Secret Values Printed)**:
  - Scanned `7` deliverable files (`re-spec/*.{md,yaml}`), `71` files across `re-spec/evidence/`, and `613` files across `re-spec/sources/` (`691` files total) for 6 token/key/header regex classes (`google_api_key_pattern` `AIza...`, `stripe_live_key_pattern` `sk_(live|test)_...`, `cookie_header_pattern`, `bearer_auth_pattern`, `jwt_pattern` `eyJ...`, and `private_key_block`).
  - Result: **`0` matches** across all three directories for those 6 regex classes.
- **Explicit Screening Limits**:
  1. `header_values: false` on REA browser scenarios excludes `Cookie`/`Authorization` header values from network trace logs only; it does **not** prove absence of credentials or configuration literals inside HTML, JS chunks, or AST JSON dumps.
  2. Regex screening covers only the 6 standard token patterns above; non-standard tokens, public client IDs, or vendor configuration strings (`googleapisPlacesApiKey`, `turnstileSiteKey`, Reverb key, `googleClientId`, query parameter names like `apiSecretAuth`) remain outside those patterns and are kept strictly quarantined in local raw artifacts.
- **Unresolved Knowledge Gaps for Next Stage**:
  1. Authenticated response payloads (`[Unknown]` server structure; inferred only from Pinia hydration).
  2. Live traffic supply behavior (`H1`–`H5` in [`./BLACKBOX_EXPERIMENT_PROTOCOL.md`](./BLACKBOX_EXPERIMENT_PROTOCOL.md)) — **`[Unknown]`**, required and reviewed/approved prior to authorizing Phase 2+ build/supply commitments.
