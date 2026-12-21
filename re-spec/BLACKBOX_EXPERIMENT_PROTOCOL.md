# Controlled Black-Box Traffic Supply Experiment Protocol

> **Execution Status (`[Protocol-Only / Unexecuted in Phase 1]`)**: This document defines the **unexecuted** verification protocol required before Mudu commits engineering or capital to Phase 2 traffic-supply infrastructure. Zero active test traffic or upstream probe requests are executed during Phase 1.
>
> **Scope & Isolation Guardrail**: When authorized and scheduled, all tests must run strictly against an **isolated, user-owned probe domain** (`probe.<owned-domain>`) containing zero third-party ads, zero monetization widgets, zero externally hosted URL shorteners, zero live third-party analytics collection tags, and zero real human visitors. Never direct test runs at third-party domains or attempt to bypass platform rate limits or protections.

---

## 1. Objectives & Falsifiable Hypotheses

Static reverse engineering of SparkTraffic's unauthenticated SPA modules (`batch1`–`batch4`) and OpenAPI/PHP SDK establishes **customer controls and client UI shapes** (`[Observed]` / `[Documented]`), whereas **how visits are generated or routed server-side** remains **`[Unknown]`**. This protocol investigates five hypotheses under strict multi-signal corroboration:

| Hypothesis | Question to Resolve | Evidence Signals & Corroboration Needed |
|---|---|---|
| **H1 (Execution Depth)** | Are visits raw HTTP requests, headless browser executions, or human-driven browsing sessions? | Multi-signal combination of TLS ClientHello JA3/JA4, HTTP/2 frame order, subresource loads (CSS/JS/img), local JS runtime beacon metrics, and timing distribution (single signals alone are inconclusive) |
| **H2 (IP / ASN & Geo Fidelity)** | How do Economy/Pro/Expert tiers compare across ISP/ASN classifications and IP-to-configured-geo match? | Local offline GeoLite2/IPinfo ASN classification (`isp`, `business`, `hosting`), geo match rate vs `countries_in_percentage`/`cities`, and browser timezone consistency |
| **H3 (Supply Origin: Ad Network vs Synthetic/Proxy)** | Do visits show corroborating evidence of partner publisher placements or direct/proxy sessions? | HTTP `Referer` chain vs `Sec-Fetch-Site`, click/redirect token hops inside `probe.<owned-domain>`, ASN diversity, and device/viewport entropy |
| **H4 (Behavioral & Navigation Fidelity)** | Do `urls-1 -> urls-2 -> urls-3`, `inner_urls_count`, `timeonpage`, `bouncerate`, `return_rate`, and Expert events execute consistently? | Multi-URL traversal graph per ephemeral `probe_sid`, dwell heartbeats (`PROBE_HEARTBEAT_INTERVAL_MS`), local click/scroll/form telemetry, and ephemeral return-token rates |
| **H5 (Reconciliation & Telemetry Accuracy)** | How do upstream dashboard counters compare against isolated local origin counts? | Parity across: `Upstream Reported Delta`, `Local Origin HTTP 200 HTML Hits`, and `Local JS Probe Beacon Sessions` |

> **Epistemic Caution (Signal Limitations)**: Individual browser or network indicators (`JA3/JA4` fingerprints, ASN type, `navigator.webdriver`, timezone mismatch, `Event.isTrusted`, `Referer` headers) are **inconclusive by themselves** about human vs automated or publisher origin—for instance, residential proxies share consumer ASNs, privacy browsers mask attributes, and click frameworks can strip or normalize headers. Conclusions require **independent multi-signal corroboration** across transport, runtime behavior, navigation topology, and account reconciliation; ambiguous results must remain classified `[Unknown]` or `[Inferred]`.

---

## 2. Isolated Probe Environment Architecture

Deploy a single-purpose probe origin on an isolated subdomain owned by the Mudu team (for example `probe.<owned-domain>`):

1. **Zero Contamination & Self-Contained Links Only**:
   - Block crawlers (`X-Robots-Tag: noindex, nofollow`, `robots.txt: Disallow: /`).
   - Do not publish links to the probe domain before or during testing; record an owner-approved quiet baseline (`EXP-00` spanning `EXP_BASELINE_WINDOW_HOURS`) first.
   - Zero third-party ads, widgets, affiliate tags, or live external analytics properties (`<script>` stays 100% first-party).
   - **Prohibition on External Outbound Targets & External Shorteners**: All interactive test targets—including `<form action="/t4/submitted">` and outbound click probes `<a href="/t4/outbound-local" data-probe="outbound">`—must point strictly to routes within `probe.<owned-domain>`. External hosts and externally hosted URL shorteners must **never** be configured as destinations or hops.
2. **Multi-Page Funnel Structure** (aligned with `urls-1` / `urls-2` / `urls-3` / SPA `url_second` / `url_array`):
   - `/t*/` (Entry target): Lightweight HTML with first-party CSS, image asset, test `<form action="/t*/submitted">`, local outbound link `<a href="/t*/outbound-local">`, and scrollable `3000px` body.
   - `/t*/inner-1`, `/t*/inner-2`: Inner navigation targets for multi-step traversal and `auto_crawl_inner_urls` checks.
   - `/t*/exit`: Tertiary exit target (`urls-3` / `url_array`).
   - `/r/t5-ref` & `/r/t5 -> /t5/`: Same-origin local referral and redirect hop paths strictly on the single allowlisted host `probe.<owned-domain>` (zero secondary hosts or third-party shorteners).
   - `/sitemap.xml` & `/rss.xml`: Local feed endpoints to observe RSS/Sitemap fetcher intervals safely.
3. **Local Telemetry & Validation-Only Analytics Pipeline**:
   - **Edge TLS & HTTP Local Aggregator**: Reverse proxy (`Caddy`/`Nginx`) + transient edge metadata capture extracting TLS JA3/JA4, ALPN, HTTP version, header presence flags, `Referer`, `Sec-Fetch-*`, status code, and bytes sent.
   - **First-Party Client JS Beacon (`/probe.js` -> `POST /_telemetry/beacon`)**: Fires on load, `PROBE_HEARTBEAT_INTERVAL_MS` heartbeat (`visibilitychange`, `pagehide`), and local `scroll`/`click`/`submit` events, reporting viewport/screen geometry, `navigator.webdriver`, `navigator.languages`, `Intl` timezone, scroll depth %, `Event.isTrusted`, `document.referrer` parity, and ephemeral return flag (`probe_rt`).
   - **Local Aggregates & Validation-Only Analytics Check (No Live External Collection)**: Primary measurement uses **local origin server logs and aggregated SQLite/PostgreSQL rollups**—never firing live external analytics collection beacons or polluting live external reporting properties. If schema compatibility with Google Measurement Protocol is checked, submit sanitized synthetic payloads strictly to Google's official `/debug/mp/collect` **validation-only** endpoint or validate against a local mock collector.
   - **Offline IP Classification**: Enrich incoming IPs locally at ingestion via an offline MaxMind GeoLite2 ASN + City MMDB before applying irreversible keyed hashing (Section 3.1).

---

## 3. Telemetry Minimization, Redaction, Retention & Stop Conditions

### 3.1 Data Minimization & Redaction Rules
- **No Durable Raw IPs or Cross-Run Fingerprints**: Immediately after offline GeoLite2 lookup at ingestion, replace client IP addresses with `ip_hmac = HMAC-SHA256(run_salt, client_ip + "/" + asn_prefix)` using a fresh per-experiment volatile `run_salt`. Never persist durable raw IP addresses, raw `Cookie`/`Authorization` headers, or stable cross-session WebGL/canvas/font fingerprint strings.
- **No Personal Data**: Zero account identifiers, emails, or real-user traffic exist on `probe.<owned-domain>`. Any unexpected third-party query params or referrers containing tokens are stripped (`[REDACTED]`) prior to logging.
- **Sanitized Artifact Exports & Versioned Review Gate**: All working aggregates under `re-spec/evidence/blackbox/` stay **local-only (`.gitignore`d under `re-spec/evidence/`)** and contain only non-reversible aggregate counts, distributions, confidence intervals, and redacted templates (coarsened bucketed timestamps, zero raw IPs). When reviewed results are approved for version control, publish **only** a dedicated reviewed Markdown summary at `re-spec/BLACKBOX_EXPERIMENT_RESULTS.md` (containing non-reversible aggregate statistics `N`, rates, confidence intervals, and Phase 2 gate sign-off).

### 3.2 Strict Retention TTLs
| Data Layer | Retention Limit | Disposal Rule |
|---|---|---|
| Raw transient ingress buffer (`tcpdump` / edge HTTP buffer) | **`<= PROBE_RAW_BUFFER_TTL_HOURS`** | Auto-purged immediately after local GeoLite2 lookup and beacon join |
| Enriched per-run analysis tables & volatile `run_salt` | **`<= PROBE_SALT_AND_ROW_TTL_DAYS`** (or immediately on experiment closure) | Drop `run_salt` and per-request rows cleanly so historical `ip_hmac` values become permanently unrecoverable |
| Non-reversible local working aggregates (`N`, rates, CI) | Retained locally in `re-spec/evidence/blackbox/` (`.gitignore`d) | Audited non-PII, non-reversible JSON/CSV/Markdown outputs only |
| Reviewed Phase 2 decision summary (if versioned) | `re-spec/BLACKBOX_EXPERIMENT_RESULTS.md` | Stakeholder-reviewed aggregate table only; zero raw captures, IPs, or salts |

### 3.3 Mandatory Stop Conditions (Circuit Breakers)
Abort and freeze upstream campaign + isolate probe origin (`HTTP 410 Gone` + purge volatile buffers) immediately if **any** condition triggers:
1. **Unintended Human / Organic Contamination**: Unconfigured-path or unblocked-search share exceeds `STOP_MAX_CONTAMINATION_PCT`.
2. **Origin Saturation / Instability**: Probe host CPU/bandwidth exceeds `STOP_MAX_ORIGIN_UTILIZATION_PCT` or produces consecutive HTTP `5xx` errors exceeding `STOP_ORIGIN_5XX_CONSECUTIVE_LIMIT`.
3. **Boundary Breach**: Any unexpected outbound request or redirect chain attempts to leave the single allowlisted host `probe.<owned-domain>`.
4. **Spend / Volume Anomaly**: Observed request volume exceeds `STOP_MAX_VOLUME_MULTIPLIER` of planned slot budget or owner spend limit.

### 3.4 Experiment Protocol Parameter Governance (`[External / Owner-Approved Calibration]`)
All protocol execution thresholds below are **external/calibration-dependent parameters** supplied and approved by the probe operator before executing `EXP-00`..`EXP-05` (no uncalibrated protocol constants assumed as universal defaults):

| Parameter Name | Unit | Governance / Calibration Source |
|---|---|---|
| `EXP_BASELINE_WINDOW_HOURS` | `hours` | Owner protocol sign-off & scanner noise stationarity check before `EXP-01` |
| `EXP_RUN_COOLDOWN_SEC` | `seconds` | Calibrated from `EXP-00` / pilot tail latency & residual session decay |
| `PROBE_HEARTBEAT_INTERVAL_MS` | `ms` | Owner instrumentation choice scaled below smallest tested `timeonpage` preset (`5sec` `[Documented]`) |
| `PROBE_RAW_BUFFER_TTL_HOURS` | `hours` | Owner privacy & transient packet-capture retention approval |
| `PROBE_SALT_AND_ROW_TTL_DAYS` | `days` | Owner data-governance ceiling (salt destroyed at or prior to expiry) |
| `STOP_MAX_CONTAMINATION_PCT` | `%` | Owner risk tolerance calibrated above `EXP-00` baseline scanner rate |
| `STOP_MAX_ORIGIN_UTILIZATION_PCT` | `%` | Probe host capacity & owner reliability safety ceiling |
| `STOP_ORIGIN_5XX_CONSECUTIVE_LIMIT` | `errors` | Probe stability policy approved by infrastructure owner |
| `STOP_MAX_VOLUME_MULTIPLIER` | `ratio` | Owner cost-guardrail & campaign burst headroom policy |

---

## 4. Planned Experimental Test Matrix (Protocol-Only Until Approved)

Run sequentially with an inter-run quiet cooldown of **`EXP_RUN_COOLDOWN_SEC`** between runs using isolated path prefixes (`/t0/`..`/t5/`):

| Run ID | Tier & Supply Config | Target Parameters | Hypothesis Scope |
|---|---|---|---|
| **EXP-00 (Baseline)** | No active campaign (`EXP_BASELINE_WINDOW_HOURS` pre-test) | Path `/t0/` | Measure background Internet scanner/crawler noise on fresh probe DNS/TLS |
| **EXP-01 (Free Demo)** | Free 10-min Demo (`max 2000`; `/t1/`) | Default demo settings, `urls-1 = .../t1/` | Measure start latency, burst profile, local ASN classes, JS execution rate |
| **EXP-02 (Economy Global)** | Economy (`unlim`), lowest volume (`/t2/`) | Desktop/Mobile 50/50, Direct, `timeonpage=30sec`, `bouncerate=0%` | Correlate Economy tier (`10%` label) with transport, ASN, and local beacon execution |
| **EXP-03 (Pro Residential Geo)** | Professional (`unlim_pro`), `countries=US` & `cities` (`/t3/`) | `countries_in_percentage`, `rss_feed=.../rss.xml`, lowest speed | Compare ASN distribution, IP geo vs timezone parity, and RSS fetcher behavior |
| **EXP-04 (Expert Behavioral)** | Expert (`unlim_expert`), Multi-page + Events (`/t4/`) | `urls-1..3`, `inner_urls_count=2`, `timeonpage=1min`, `bouncerate=25%`, `return_rate=20%`, local scroll/click/form targets | Inspect traversal graph, dwell cadence, `Event.isTrusted` distribution, local form/link completion |
| **EXP-05 (Referrer / Redirect Hop)** | Expert (`/t5/`, `/r/t5-ref`, `/r/t5` — all strictly on `probe.<owned-domain>`) | Compare `direct`, same-origin owned-path `referral` (`/r/t5-ref -> /t5/`), and same-origin redirect hop (`/r/t5 -> /t5/`) strictly within the `probe.<owned-domain>` host allowlist | Verify `Referer` propagation vs owned redirect-hop resolution without third-party shorteners or secondary hosts |

---

## 5. Reconciliation Metrics & Phase 2 Gating Matrix

### 5.1 Local Accounting & Multi-Signal Corroboration Metrics
- **Delivery Parity**: `upstream_claimed_delta` vs `local_http_200_html_hits` vs `local_js_beacon_sessions` (plus schema-only validation notes if `/debug/mp/collect` dry-run was exercised separately).
- **Corroborated Technical Signals**: `%_isp_or_consumer_asn` vs `%_hosting_asn`, `%_geo_exact_match`, `%_tz_ip_mismatch`, `%_webdriver_flagged`, `%_is_trusted_events`, `unique_hmac_ip_ratio`, `multi_page_rate` vs `(100% - bouncerate)`, `return_token_rate` vs `return_rate`, dwell variance vs programmatic timer clustering, and owned-hop resolution integrity.

### 5.2 Phase 2 Approval Gate Decision Matrix
Phase 2 execution remains **blocked** until `EXP-00`..`EXP-05` measurements are reviewed and approved against these decision paths:

| Observed Multi-Signal Signature | Architectural Classification | Mudu Phase 2 Decision |
|---|---|---|
| **Signature 1: Predominantly Hosting ASNs / Low JS / Uniform Timers** | Non-ad-network automated traffic `[Inferred]` / `[Observed (Black-Box)]` | Do **not** market simulated bots as real visitors. Operate Mudu `supply_mode = "authorized_test"` strictly for verified-domain Playwright/k6 testing, keep `"synthetic"` clearly labelled, and pursue authentic Mode C (`"ad_network"`) publisher supply separately. |
| **Signature 2: Consumer ASNs / JS Executed / Deterministic Timing & Header Anomalies** | Proxy-routed automated browser behavior *(corroborated across multiple signals; single signals remain inconclusive)* | Treat upstream traffic as automated browsing rather than publisher ad discovery; enforce strict verified-domain SSRF gates on Mudu `authorized_test` and design Mode C independently for human audience acquisition. |
| **Signature 3: Diverse Consumer Referrers, Non-Uniform Human Engagement & Verified Ad-Slot Hops** | Corroborated publisher / ad-arbitrage delivery (`[Observed (Black-Box)]`) | Validate unit economics (publisher payout floor vs retail campaign pricing) and calibrate Mode C IVT filtering, pacing curves, and payout reserves prior to launching publisher onboarding. |
| **Signature 4: Ambiguous / Conflicting Signals** | Remains `[Unknown]` | Do **not** extrapolate capabilities; extend controlled local diagnostics or restrict Phase 2 launch scope strictly to `synthetic` + `authorized_test` sandbox modes until publisher supply is independently proven. |
