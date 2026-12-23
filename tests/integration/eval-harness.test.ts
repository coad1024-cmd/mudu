import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalizeHttpsTarget } from "@mudu/contracts";
import {
  SsrfBlockedError,
  createOrResetVerifiedDomain,
  createProject,
  detectInstalledCountersFromHtml,
  resolveAndPinSafeTarget,
  scanVerifiedProjectCounters,
  verifyDomainOwnership,
} from "@mudu/db";
import {
  runExternalAuthorizedPlaywrightEvaluation,
  runLocalDefensiveEvaluation,
} from "../../apps/worker-testing/src/index.js";
import { createTestHarness } from "./helpers.js";

describe("Defensive GA4 Evaluation & Bot Detection Harness", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("quantifies raw HTTP non-JS gap vs honest Playwright GA4 false negatives & signal-aware detection", async () => {
    const { user } = await harness.createUserWithKey("advertiser");

    // 1. Raw HTTP (zero JS): Origin logs 200 HTML, browser telemetry & GA4 stay 0
    const rawEval = await runLocalDefensiveEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      input: {
        supply_mode: "authorized_test",
        scenario_kind: "raw_http_no_js",
        target_origin: "http://127.0.0.1:0",
        fixture_tag: "raw-http-baseline",
        retention_ttl_hours: 24,
        requested_sessions: 3,
        scroll_events_pct: 0,
        click_local_pct: 0,
        form_submit_pct: 0,
      },
    });
    expect(rawEval.counterCheck?.google_analytics.found).toBe(true);
    expect(rawEval.counterCheck?.google_analytics.ids).toContain("G-MUDUTEST99");
    expect(rawEval.report.denominators.origin_http_200_html_requests).toBe(3);
    expect(rawEval.report.denominators.unique_probe_sid_sessions).toBe(0);
    expect(rawEval.report.denominators.ga_collect_requests_observed).toBe(0);
    expect(rawEval.report.detection_analysis.naive_ga4_ingested_unflagged).toBe(0);

    // 2. Honest stock Chromium navigation (no stealth patches): naive GA4 accepts unflagged while signal-aware catches webdriver + UA
    const navEval = await runLocalDefensiveEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      input: {
        supply_mode: "authorized_test",
        scenario_kind: "playwright_default_navigation",
        target_origin: "http://127.0.0.1:0",
        fixture_tag: "pw-nav-honest",
        retention_ttl_hours: 24,
        requested_sessions: 2,
        scroll_events_pct: 0,
        click_local_pct: 0,
        form_submit_pct: 0,
      },
    });
    expect(navEval.report.denominators.origin_http_200_html_requests).toBeGreaterThanOrEqual(2);
    expect(navEval.report.denominators.unique_probe_sid_sessions).toBe(2);
    expect(navEval.report.denominators.ga_collect_requests_observed).toBeGreaterThanOrEqual(2);
    expect(navEval.report.detection_analysis.naive_ga4_ingested_unflagged).toBeGreaterThanOrEqual(2);
    expect(navEval.report.detection_analysis.naive_ga4_false_negative_rate).toBeGreaterThan(0);
    expect(navEval.report.detection_analysis.signal_aware_detected).toBeGreaterThanOrEqual(2);
    expect(navEval.report.detection_analysis.signal_aware_detection_rate).toBeGreaterThan(0);
    expect(navEval.report.detection_analysis.signals_observed.navigator_webdriver).toBeGreaterThanOrEqual(2);

    // Verify browser telemetry captured navigator.webdriver = true honestly
    const brRows = await harness.pool.query<{ navigator_webdriver: boolean }>(
      "SELECT navigator_webdriver FROM eval_browser_telemetry WHERE run_id = $1",
      [navEval.runId],
    );
    expect(brRows.rows.length).toBe(2);
    expect(brRows.rows.every((r) => r.navigator_webdriver === true)).toBe(true);

    // 3. Honest Chromium with DOM scroll + local form interaction
    const domEval = await runLocalDefensiveEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      input: {
        supply_mode: "authorized_test",
        scenario_kind: "playwright_with_dom_events",
        target_origin: "http://127.0.0.1:0",
        fixture_tag: "pw-dom-events",
        retention_ttl_hours: 24,
        requested_sessions: 2,
        scroll_events_pct: 100,
        click_local_pct: 50,
        form_submit_pct: 100,
      },
    });
    expect(domEval.report.denominators.unique_probe_sid_sessions).toBe(2);
    expect(domEval.report.denominators.ga_collect_requests_observed).toBeGreaterThanOrEqual(2);
    expect(domEval.report.detection_analysis.signal_aware_detected).toBeGreaterThanOrEqual(2);
  });

  it("enforces volatile HMAC IP privacy minimization and complete reversible fixture purge", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey("advertiser");

    const evalRes = await runLocalDefensiveEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      input: {
        supply_mode: "authorized_test",
        scenario_kind: "playwright_default_navigation",
        target_origin: "http://127.0.0.1:0",
        fixture_tag: "privacy-purge-check",
        retention_ttl_hours: 12,
        requested_sessions: 1,
        scroll_events_pct: 0,
        click_local_pct: 0,
        form_submit_pct: 0,
      },
    });

    const originIps = await harness.pool.query<{ ip_hmac: string }>(
      "SELECT ip_hmac FROM eval_origin_events WHERE run_id = $1",
      [evalRes.runId],
    );
    expect(originIps.rows.length).toBeGreaterThanOrEqual(1);
    for (const row of originIps.rows) {
      expect(row.ip_hmac).toMatch(/^[a-f0-9]{64}$/);
      expect(row.ip_hmac).not.toContain("127.0.0.1");
      expect(row.ip_hmac).not.toContain("::1");
    }

    const purgeRes = await harness.app.inject({
      method: "POST",
      url: `/v1/eval-runs/${evalRes.runId}/purge`,
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {},
    });
    expect(purgeRes.statusCode).toBe(200);
    expect(purgeRes.json()).toMatchObject({ ok: true, status: "purged" });

    const runAfter = await harness.pool.query<{ run_salt: string | null; status: string }>(
      "SELECT run_salt, status FROM eval_harness_runs WHERE id = $1",
      [evalRes.runId],
    );
    expect(runAfter.rows[0]?.status).toBe("purged");
    expect(runAfter.rows[0]?.run_salt).toBeNull();

    const reportAfter = await harness.app.inject({
      method: "GET",
      url: `/v1/eval-runs/${evalRes.runId}/report`,
      headers: { Authorization: `Bearer ${rawApiKey}` },
    });
    expect(reportAfter.statusCode).toBe(200);
    expect(reportAfter.json().report.purged_at).not.toBeNull();
    expect(reportAfter.json().report.denominators).toEqual({
      origin_http_200_html_requests: 0,
      unique_probe_sid_sessions: 0,
      ga_collect_requests_observed: 0,
      collector_http_statuses: [],
    });
  });

  it("blocks Mode C evaluation, enforces verified domain gate, supports synthetic dry-run & kill switch stop", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey("advertiser");

    // Mode C ad_network must always be rejected
    const modeCRes = await harness.app.inject({
      method: "POST",
      url: "/v1/eval-runs",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        supply_mode: "ad_network",
        scenario_kind: "synthetic_debug_mp",
        target_origin: "https://example.com",
      },
    });
    expect(modeCRes.statusCode).toBe(400);

    // authorized_test without verified project_id rejected
    const unauthRes = await harness.app.inject({
      method: "POST",
      url: "/v1/eval-runs",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        supply_mode: "authorized_test",
        scenario_kind: "raw_http_no_js",
        target_origin: "https://unverified.example",
      },
    });
    expect(unauthRes.statusCode).toBe(400);

    // Synthetic GA4 `/debug/mp/collect` dry-run works & does not expose run_salt
    const synthRes = await harness.app.inject({
      method: "POST",
      url: "/v1/eval-runs",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        supply_mode: "synthetic",
        scenario_kind: "synthetic_debug_mp",
        target_origin: "http://127.0.0.1:0",
        fixture_tag: "synthetic-mp-dryrun",
        requested_sessions: 4,
      },
    });
    expect(synthRes.statusCode).toBe(200);
    const created = synthRes.json().run as Record<string, unknown>;
    expect(created.status).toBe("completed");
    expect(created.run_salt).toBeUndefined();

    const repRes = await harness.app.inject({
      method: "GET",
      url: `/v1/eval-runs/${created.id}/report`,
      headers: { Authorization: `Bearer ${rawApiKey}` },
    });
    expect(repRes.statusCode).toBe(200);
    expect(repRes.json().report.denominators.ga_collect_requests_observed).toBe(4);

    const stopRes = await harness.app.inject({
      method: "POST",
      url: `/v1/eval-runs/${created.id}/stop`,
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {},
    });
    expect(stopRes.statusCode).toBe(200);
    expect(stopRes.json()).toEqual({ ok: true, status: "stopped" });

    // Kill-switch pre-aborts worker evaluation loop cleanly before making requests
    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "owned-stop-eval.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 30,
      lookupChallenge: async () => true,
    });
    const proj = await createProject(harness.pool, user.id, {
      title: "Kill Switch Eval Proj",
      product_kind: "testing",
      supply_mode: "authorized_test",
      tier: "pro",
      verified_domain_id: dom.id,
      speed: 100,
      traffic_type: "direct",
      urls_1: ["https://owned-stop-eval.example/"],
      urls_2: [],
      urls_3: [],
      keywords: [],
      referrers: [],
      social_links: [],
      languages: ["en-US"],
      bounce_rate: 20,
      return_rate: 10,
      desktop_rate: 70,
      time_on_page: "30sec",
      click_outbound_events: 0,
      form_submit_events: 0,
      scroll_events: 0,
      geo_type: "global",
      geo_targets: [],
      geo_cities: [],
      day_of_week_weights: [100, 100, 100, 100, 100, 100, 100],
    });
    await harness.redis.set(`mudu:kill:project:${proj.id}`, "1");
    const aborted = await runLocalDefensiveEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      input: {
        project_id: proj.id,
        supply_mode: "authorized_test",
        scenario_kind: "raw_http_no_js",
        target_origin: "https://owned-stop-eval.example",
        fixture_tag: "kill-switch-abort",
        retention_ttl_hours: 24,
        requested_sessions: 3,
        scroll_events_pct: 0,
        click_local_pct: 0,
        form_submit_pct: 0,
      },
    });
    expect(aborted.report.status).toBe("stopped");
    expect(aborted.report.denominators.origin_http_200_html_requests).toBe(0);
  });

  it("scans verified project counters safely and blocks SSRF redirects / unverified projects", async () => {
    const htmlSample = `
      <html><head>
        <script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC12345"></script>
        <script src="https://stats.wp.com/e-202651.js"></script>
        <script src="https://s10.histats.com/js15_as.js"></script>
        <script src="https://sb.scorecardresearch.com/beacon.js"></script>
        <script src="https://www.statcounter.com/counter/counter.js"></script>
      </head><body>ok</body></html>
    `;
    const parsedTags = detectInstalledCountersFromHtml("https://verified-counters.example/", 200, htmlSample);
    expect(parsedTags.google_analytics).toEqual({ found: true, ids: ["G-ABC12345"] });
    expect(parsedTags.wordpress_jetpack.found).toBe(true);
    expect(parsedTags.histats.found).toBe(true);
    expect(parsedTags.comscore.found).toBe(true);
    expect(parsedTags.statcounter.found).toBe(true);

    const { user, rawApiKey } = await harness.createUserWithKey("advertiser");
    const synthProj = await createProject(harness.pool, user.id, {
      title: "Unverified Synthetic Target",
      product_kind: "website_traffic",
      supply_mode: "synthetic",
      tier: "economy",
      speed: 200,
      traffic_type: "direct",
      urls_1: ["https://unverified-scan.example/"],
      urls_2: [],
      urls_3: [],
      keywords: [],
      referrers: [],
      social_links: [],
      languages: ["en-US"],
      bounce_rate: 20,
      return_rate: 10,
      desktop_rate: 60,
      time_on_page: "30sec",
      click_outbound_events: 0,
      form_submit_events: 0,
      scroll_events: 0,
      geo_type: "global",
      geo_targets: [],
      geo_cities: [],
      day_of_week_weights: [100, 100, 100, 100, 100, 100, 100],
    });
    const rejectScan = await harness.app.inject({
      method: "POST",
      url: `/v1/projects/${synthProj.id}/scan-counters`,
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {},
    });
    expect(rejectScan.statusCode).toBe(400);

    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "verified-counters.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 30,
      lookupChallenge: async () => true,
    });
    const authProj = await createProject(harness.pool, user.id, {
      title: "Verified Counter Target",
      product_kind: "testing",
      supply_mode: "authorized_test",
      tier: "pro",
      verified_domain_id: dom.id,
      speed: 200,
      traffic_type: "direct",
      urls_1: ["https://verified-counters.example/"],
      urls_2: [],
      urls_3: [],
      keywords: [],
      referrers: [],
      social_links: [],
      languages: ["en-US"],
      bounce_rate: 20,
      return_rate: 10,
      desktop_rate: 75,
      time_on_page: "1min",
      click_outbound_events: 20,
      form_submit_events: 10,
      scroll_events: 60,
      geo_type: "cities",
      geo_targets: ["US"],
      geo_cities: ["New York"],
      accept_language: "en-US,en;q=0.9",
      utm_source: "mudu",
      utm_medium: "eval",
      utm_campaign: "counter_scan",
      day_of_week_weights: [100, 100, 100, 100, 100, 100, 100],
    });
    expect((authProj.targeting as Record<string, unknown>).utm_source).toBe("mudu");
    expect((authProj.targeting as Record<string, unknown>).geo_cities).toEqual(["New York"]);

    // SSRF redirect bounce from verified host to metadata endpoint must be blocked
    await expect(
      scanVerifiedProjectCounters(harness.pool, {
        userId: user.id,
        projectId: authProj.id,
        lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
        requester: async () => ({
          status: 302,
          location: "http://169.254.169.254/latest/meta-data/",
          body: "",
        }),
      }),
    ).rejects.toThrow(SsrfBlockedError);

    // Safe public fetch on verified host succeeds and parses counter badges
    const okScan = await scanVerifiedProjectCounters(harness.pool, {
      userId: user.id,
      projectId: authProj.id,
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      requester: async () => ({
        status: 200,
        body: htmlSample,
      }),
    });
    expect(okScan.google_analytics.ids).toEqual(["G-ABC12345"]);
    expect(okScan.statcounter.found).toBe(true);

    // Pure offline canonicalization of candidate owned domain to HTTPS lowercase
    expect(canonicalizeHttpsTarget("buzzXNews.com")).toBe("https://buzzxnews.com/");
    expect(canonicalizeHttpsTarget("http://buzzXNews.com/feed")).toBe("https://buzzxnews.com/feed");
    expect(canonicalizeHttpsTarget("http://127.0.0.1:3001/health")).toBe("http://127.0.0.1:3001/health");
  });

  it("enforces external authorized Playwright allowlist, GA-tag opt-in SSRF guard, and kill switch", async () => {
    // Default SSRF guard blocks GA tag hosts; opt-in allowGaTagHosts permits ONLY GA tag hosts while still blocking ads/payment/RFC1918
    await expect(
      resolveAndPinSafeTarget("https://www.googletagmanager.com/gtag/js?id=G-TEST", {
        lookupHost: async () => [{ address: "142.250.80.14", family: 4 }],
      }),
    ).rejects.toThrow(SsrfBlockedError);

    const gaPin = await resolveAndPinSafeTarget("https://www.googletagmanager.com/gtag/js?id=G-TEST", {
      allowedDomains: ["owned-external.example", "googletagmanager.com", "google-analytics.com"],
      allowGaTagHosts: true,
      lookupHost: async () => [{ address: "142.250.80.14", family: 4 }],
    });
    expect(gaPin.pinnedIp).toBe("142.250.80.14");

    for (const blockedUrl of [
      "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
      "https://doubleclick.net/pixel",
      "https://js.stripe.com/v3/",
      "http://127.0.0.1:8080/",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      await expect(
        resolveAndPinSafeTarget(blockedUrl, {
          allowedDomains: ["owned-external.example", "googletagmanager.com", "google-analytics.com"],
          allowGaTagHosts: true,
          lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
        }),
      ).rejects.toThrow(SsrfBlockedError);
    }

    const { user } = await harness.createUserWithKey("advertiser");
    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "owned-external.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 30,
      lookupChallenge: async () => true,
    });

    const proj = await createProject(harness.pool, user.id, {
      title: "External Guard Test",
      product_kind: "testing",
      supply_mode: "authorized_test",
      tier: "pro",
      verified_domain_id: dom.id,
      speed: 200,
      traffic_type: "direct",
      urls_1: ["https://owned-external.example/"],
      urls_2: [],
      urls_3: [],
      keywords: [],
      referrers: [],
      social_links: [],
      languages: ["en-US"],
      bounce_rate: 20,
      return_rate: 10,
      desktop_rate: 100,
      time_on_page: "30sec",
      click_outbound_events: 0,
      form_submit_events: 0,
      scroll_events: 0,
      geo_type: "global",
      geo_targets: [],
      geo_cities: [],
      day_of_week_weights: [100, 100, 100, 100, 100, 100, 100],
    });

    // Rejects mismatched host outside verified domain
    await expect(
      runExternalAuthorizedPlaywrightEvaluation({
        pool: harness.pool,
        redis: harness.redis,
        runtimeParams: harness.runtimeParams,
        userId: user.id,
        verifiedDomainId: dom.id,
        targetUrl: "https://not-owned.example/",
        lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
        input: {
          project_id: proj.id,
          supply_mode: "authorized_test",
          scenario_kind: "playwright_default_navigation",
          target_origin: "https://not-owned.example",
          fixture_tag: "ext-unverified",
          retention_ttl_hours: 24,
          requested_sessions: 1,
          scroll_events_pct: 0,
          click_local_pct: 0,
          form_submit_pct: 0,
        },
      }),
    ).rejects.toThrow();

    // Respects Valkey kill_switch before launching any navigation
    await harness.redis.set(`mudu:kill:project:${proj.id}`, "1");
    const aborted = await runExternalAuthorizedPlaywrightEvaluation({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      userId: user.id,
      verifiedDomainId: dom.id,
      targetUrl: "https://owned-external.example/",
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      input: {
        project_id: proj.id,
        supply_mode: "authorized_test",
        scenario_kind: "playwright_default_navigation",
        target_origin: "https://owned-external.example",
        fixture_tag: "ext-kill-switch",
        retention_ttl_hours: 24,
        requested_sessions: 3,
        scroll_events_pct: 0,
        click_local_pct: 0,
        form_submit_pct: 0,
      },
    });
    expect(aborted.report.status).toBe("stopped");
    expect(aborted.report.denominators.origin_http_200_html_requests).toBe(0);
    expect(aborted.report.denominators.unique_probe_sid_sessions).toBe(0);
    expect(aborted.report.denominators.ga_collect_requests_observed).toBe(0);
    expect(aborted.resourceTelemetry.workerRssBeforeBytes).toBeGreaterThan(0);
    expect(aborted.resourceTelemetry.workerRssAfterBytes).toBeGreaterThan(0);
    expect(aborted.resourceTelemetry.workerPeakRssKiB).toBeGreaterThan(0);
    expect(aborted.resourceTelemetry.workerCpuUserMs).toBeGreaterThanOrEqual(0);
    expect(aborted.resourceTelemetry.workerCpuSystemMs).toBeGreaterThanOrEqual(0);
    expect(aborted.resourceTelemetry.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(aborted.resourceTelemetry.totalRequestBytes).toBe(0);
    expect(aborted.resourceTelemetry.totalResponseBytes).toBe(0);
  });
});
