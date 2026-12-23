import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import { type CreateEvalRunInput, type RuntimeParams } from "@mudu/contracts";
import {
  type HostLookupFn,
  assertDomainAuthorizedForUrls,
  buildEvalReconciliationReport,
  createEvalRun,
  detectInstalledCountersFromHtml,
  recordEvalAnalyticsIngestion,
  recordEvalBrowserTelemetry,
  recordEvalOriginHit,
  resolveAndPinSafeTarget,
  updateEvalRunStatus,
} from "@mudu/db";
import { isCircuitBreakerOpen, isKillSwitchActive, recordTargetFailureForBreaker } from "./mode-b-runner.js";

const PROBE_HTML = (gaId: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mudu Owned Evaluation Probe</title>
  <script async src="/local-gtag.js?id=${gaId}"></script>
</head>
<body style="min-height: 2400px; padding: 24px;">
  <h1>Owned Probe Target (${gaId})</h1>
  <nav>
    <a id="inner-link" href="/inner-1">Inner Page 1</a>
    <a id="outbound-probe" href="/outbound-local">Local Outbound Target</a>
  </nav>
  <form id="probe-form" method="POST" action="/submitted">
    <input id="probe-note" name="note" value="eval" />
    <button id="submit-btn" type="submit">Submit Probe Form</button>
  </form>
  <script>
    (function () {
      const sid = (crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now());
      let trustedCount = 0;
      let totalEvents = 0;
      let maxScroll = 0;
      let outboundClicked = false;
      let formSubmitted = false;

      function recordEv(ev) {
        totalEvents++;
        if (ev && ev.isTrusted) trustedCount++;
      }

      window.addEventListener("scroll", (ev) => {
        recordEv(ev);
        const pct = Math.min(100, Math.round(((window.scrollY + window.innerHeight) / Math.max(document.body.scrollHeight, 1)) * 100));
        if (pct > maxScroll) maxScroll = pct;
      });

      document.getElementById("outbound-probe")?.addEventListener("click", (ev) => {
        recordEv(ev);
        outboundClicked = true;
      });

      document.getElementById("probe-form")?.addEventListener("submit", (ev) => {
        recordEv(ev);
        formSubmitted = true;
      });

      function flushBeacon() {
        const ratio = totalEvents > 0 ? trustedCount / totalEvents : 0;
        fetch("/_telemetry/beacon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            probe_sid: sid,
            navigator_webdriver: Boolean(navigator.webdriver),
            trusted_event_ratio: Number(ratio.toFixed(4)),
            scroll_depth_pct: maxScroll,
            js_executed: true,
            local_outbound_clicked: outboundClicked,
            local_form_submitted: formSubmitted
          }),
          keepalive: true
        }).catch(() => {});
      }

      window.__muduFlushBeacon = flushBeacon;
      window.addEventListener("load", () => setTimeout(flushBeacon, 50));
      window.addEventListener("pagehide", flushBeacon);
    })();
  </script>
</body>
</html>`;

export interface OwnedProbeServer {
  origin: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * Self-contained local HTTP probe origin + isolated GA4 mirror collector (`local_ga4_mirror`).
 * Strictly local loopback for reproducible evaluation tests; zero external network egress.
 */
export async function startOwnedProbeAndCollectorServer(params: {
  pool: Pool;
  runId: string;
  runSalt: string;
  measurementId?: string;
}): Promise<OwnedProbeServer> {
  const gaId = params.measurementId ?? "G-MUDUTEST99";
  const pageRoutes = new Set(["/", "/inner-1", "/exit", "/outbound-local"]);

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = parsedUrl.pathname;
    const ua = String(req.headers["user-agent"] ?? "");
    const rawIp = req.socket.remoteAddress ?? "127.0.0.1";

    if (req.method === "GET" && pageRoutes.has(route)) {
      const html = PROBE_HTML(gaId);
      void recordEvalOriginHit(params.pool, {
        runId: params.runId,
        runSalt: params.runSalt,
        rawIp,
        routePath: route,
        userAgent: ua,
        httpStatus: 200,
      }).finally(() => {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(html);
      });
      return;
    }

    if (req.method === "GET" && route === "/local-gtag.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(`(function(){
        const cid = localStorage.getItem("_mudu_cid") || (crypto && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()));
        localStorage.setItem("_mudu_cid", cid);
        fetch("/local-ga4/collect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_name: "page_view",
            client_id: cid,
            navigator_webdriver: Boolean(navigator.webdriver)
          })
        }).catch(() => {});
      })();`);
      return;
    }

    if (req.method === "POST" && (route === "/_telemetry/beacon" || route === "/local-ga4/collect" || route === "/debug/mp/collect")) {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        void (async () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          if (route === "/_telemetry/beacon") {
            const flags: string[] = [];
            if (data.navigator_webdriver) flags.push("navigator_webdriver");
            if (Number(data.trusted_event_ratio ?? 0) < 0.5) flags.push("low_isTrusted_ratio");
            await recordEvalBrowserTelemetry(params.pool, {
              runId: params.runId,
              probeSid: String(data.probe_sid),
              navigatorWebdriver: Boolean(data.navigator_webdriver),
              trustedEventRatio: Number(data.trusted_event_ratio ?? 0),
              scrollDepthPct: Number(data.scroll_depth_pct ?? 0),
              jsExecuted: Boolean(data.js_executed ?? true),
              localOutboundClicked: Boolean(data.local_outbound_clicked),
              localFormSubmitted: Boolean(data.local_form_submitted),
              signalFlags: flags,
            });
          } else if (route === "/local-ga4/collect") {
            await recordEvalAnalyticsIngestion(params.pool, {
              runId: params.runId,
              collectorKind: "local_ga4_mirror",
              eventName: String(data.event_name ?? "page_view"),
              clientId: String(data.client_id ?? "unknown"),
              userAgent: ua,
              navigatorWebdriver: Boolean(data.navigator_webdriver),
              collectorHttpStatus: 200,
            });
          } else {
            await recordEvalAnalyticsIngestion(params.pool, {
              runId: params.runId,
              collectorKind: "ga4_debug_validation",
              eventName: String(data.event_name ?? "page_view"),
              clientId: String(data.client_id ?? "debug-client"),
              userAgent: ua,
              navigatorWebdriver: false,
              debugValidationValid: true,
              collectorHttpStatus: 200,
            });
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, validationMessages: [] }));
        })().catch(() => {
          res.writeHead(500);
          res.end();
        });
      });
      return;
    }

    if (req.method === "POST" && route === "/submitted") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>Form submitted cleanly inside local owned probe.</body></html>");
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Executes a reversible defensive evaluation scenario against an isolated local owned probe origin:
 * - `raw_http_no_js`: demonstrates zero GA4 execution vs origin HTML logs
 * - `playwright_default_navigation`: honest stock Chromium (`navigator.webdriver` unmodified)
 * - `playwright_with_dom_events`: honest stock Chromium with scroll, local outbound click & local form submit
 * - `synthetic_debug_mp`: schema validation against `/debug/mp/collect` dry-run endpoint
 */
function resolveChromiumExecutablePath(defaultExecutable: string): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  if (defaultExecutable && fs.existsSync(defaultExecutable)) {
    return undefined;
  }
  const cacheDir = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheDir)) {
    const dirs = fs.readdirSync(cacheDir).sort().reverse();
    for (const d of dirs) {
      if (d.startsWith("chromium_headless_shell-")) {
        for (const sub of ["chrome-headless-shell-linux-arm64", "chrome-headless-shell-linux"]) {
          const cand = path.join(cacheDir, d, sub, "chrome-headless-shell");
          if (fs.existsSync(cand)) return cand;
        }
      }
    }
    for (const d of dirs) {
      if (d.startsWith("chromium-")) {
        for (const sub of ["chrome-linux-arm64", "chrome-linux"]) {
          const cand = path.join(cacheDir, d, sub, "chrome");
          if (fs.existsSync(cand)) return cand;
        }
      }
    }
  }
  for (const sysPath of ["/usr/bin/chromium-browser", "/usr/bin/chromium", "/usr/bin/google-chrome"]) {
    if (fs.existsSync(sysPath)) return sysPath;
  }
  return undefined;
}

export async function runLocalDefensiveEvaluation(params: {
  pool: Pool;
  redis: Redis;
  runtimeParams: RuntimeParams;
  userId: string;
  input: CreateEvalRunInput;
}) {
  const run = await createEvalRun(params.pool, params.userId, params.input);
  const probe = await startOwnedProbeAndCollectorServer({
    pool: params.pool,
    runId: run.id,
    runSalt: run.run_salt!,
  });

  try {
    let counterCheck = null;
    let stoppedEarly = false;
    if (params.input.scenario_kind === "synthetic_debug_mp") {
      for (let i = 0; i < params.input.requested_sessions; i++) {
        await fetch(`${probe.origin}/debug/mp/collect`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event_name: "page_view", client_id: `synth-${i}`, supply_mode: "synthetic" }),
        });
      }
    } else if (params.input.scenario_kind === "raw_http_no_js") {
      for (let i = 0; i < params.input.requested_sessions; i++) {
        if (params.input.project_id && (await isKillSwitchActive(params.redis, params.input.project_id))) {
          await updateEvalRunStatus(params.pool, run.id, "stopped", "Aborted by kill_switch");
          stoppedEarly = true;
          break;
        }
        const resp = await fetch(`${probe.origin}/`, {
          headers: { "User-Agent": "Mudu-RawHttp-Eval/1.0" },
        });
        if (i === 0) {
          counterCheck = detectInstalledCountersFromHtml(`${probe.origin}/`, resp.status, await resp.text());
        }
      }
    } else {
      const { chromium } = await import("playwright");
      const executablePath = resolveChromiumExecutablePath(chromium.executablePath());
      const browser = await chromium.launch({ headless: true, executablePath });
      try {
        for (let i = 0; i < params.input.requested_sessions; i++) {
          if (params.input.project_id && (await isKillSwitchActive(params.redis, params.input.project_id))) {
            await updateEvalRunStatus(params.pool, run.id, "stopped", "Aborted by kill_switch");
            stoppedEarly = true;
            break;
          }
          // Fresh ephemeral browser context per evaluation session; ZERO stealth/evasion patches
          const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
          await context.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== probe.origin) {
              await route.abort("accessdenied");
              return;
            }
            await route.continue();
          });
          const page = await context.newPage();
          const resp = await page.goto(`${probe.origin}/`, { waitUntil: "networkidle" });
          if (i === 0 && resp) {
            counterCheck = detectInstalledCountersFromHtml(`${probe.origin}/`, resp.status(), await page.content());
          }
          if (params.input.scenario_kind === "playwright_with_dom_events") {
            await page.evaluate(() => {
              const g = globalThis as unknown as { scrollTo: (x: number, y: number) => void };
              g.scrollTo(0, 1200);
            });
            await page.click("#submit-btn").catch(() => undefined);
            await page.waitForTimeout(100);
          } else {
            await page.waitForTimeout(120);
          }
          await page
            .evaluate(() => {
              const g = globalThis as unknown as { __muduFlushBeacon?: () => void };
              g.__muduFlushBeacon?.();
            })
            .catch(() => undefined);
          await page.waitForTimeout(80);
          await context.close();
        }
      } finally {
        await browser.close();
      }
    }

    if (!stoppedEarly) {
      await updateEvalRunStatus(params.pool, run.id, "completed");
    }
    const report = await buildEvalReconciliationReport(params.pool, params.userId, run.id);
    return { runId: run.id, counterCheck, report };
  } finally {
    await probe.close();
  }
}

export interface ExternalBrowserSessionSummary {
  sessionIndex: number;
  httpStatus: number;
  navigatorWebdriver: boolean;
  gaCollectCount: number;
  durationMs: number;
  requestsCount: number;
  requestBytes: number;
  responseBytes: number;
  error?: string;
}

export interface ExternalRunResourceTelemetry {
  workerRssBeforeBytes: number;
  workerRssAfterBytes: number;
  workerPeakRssKiB: number;
  browserPeakRssKiB: number | null;
  workerCpuUserMs: number;
  workerCpuSystemMs: number;
  totalDurationMs: number;
  totalRequestsCount: number;
  totalRequestBytes: number;
  totalResponseBytes: number;
}

function readProcPeakRssKiB(pid: number | undefined | null): number | null {
  if (!pid) return null;
  try {
    const statusText = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = statusText.match(/^VmHWM:\s+(\d+)\s+kB$/m) ?? statusText.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Executes an explicitly authorized external Playwright evaluation against a verified owned URL.
 * Enforces `supply_mode = 'authorized_test'`, verified domain allowlist + SSRF DNS pinning
 * (with opt-in GA tag hosts only), kill-switch & circuit-breaker checks, and zero stealth/spoofing.
 */
export async function runExternalAuthorizedPlaywrightEvaluation(params: {
  pool: Pool;
  redis: Redis;
  runtimeParams: RuntimeParams;
  userId: string;
  verifiedDomainId: string;
  targetUrl: string;
  input: CreateEvalRunInput;
  lookupHost?: HostLookupFn;
}) {
  if (params.input.supply_mode !== "authorized_test") {
    throw new Error("External Playwright evaluation requires supply_mode = 'authorized_test'");
  }
  if (
    params.input.scenario_kind !== "playwright_default_navigation" &&
    params.input.scenario_kind !== "playwright_with_dom_events"
  ) {
    throw new Error("External Playwright evaluation requires a Playwright scenario_kind");
  }

  const dom = await assertDomainAuthorizedForUrls(params.pool, params.userId, params.verifiedDomainId, [params.targetUrl]);
  const initialPin = await resolveAndPinSafeTarget(params.targetUrl, {
    allowedDomains: [dom.domain_ascii],
    lookupHost: params.lookupHost,
  });

  const run = await createEvalRun(params.pool, params.userId, params.input);
  const runStartMs = performance.now();
  const cpuStart = process.cpuUsage();
  const workerRssBeforeBytes = process.memoryUsage().rss;

  const { chromium } = await import("playwright");
  const executablePath = resolveChromiumExecutablePath(chromium.executablePath());
  const browser = await chromium.launch({ headless: true, executablePath });

  const sessionDetails: ExternalBrowserSessionSummary[] = [];
  let counterCheck = null;
  let stoppedEarly = false;
  let browserPeakRssKiB: number | null = null;

  try {
    const allowedRouteHosts = [dom.domain_ascii, "googletagmanager.com", "google-analytics.com", "analytics.google.com"];
    for (let i = 0; i < params.input.requested_sessions; i++) {
      if (params.input.project_id && (await isKillSwitchActive(params.redis, params.input.project_id))) {
        await updateEvalRunStatus(params.pool, run.id, "stopped", "Aborted by kill_switch");
        stoppedEarly = true;
        break;
      }
      if (await isCircuitBreakerOpen(params.redis, dom.id)) {
        await updateEvalRunStatus(params.pool, run.id, "stopped", "Aborted by target circuit breaker");
        stoppedEarly = true;
        break;
      }

      const sessionStartMs = performance.now();
      const probeSid = crypto.randomUUID();
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      let gaCollectCount = 0;
      const gaCollectEvents: Array<{ url: string; status: number }> = [];
      let requestsCount = 0;
      let requestBytes = 0;
      let responseBytes = 0;
      const sizePromises: Array<Promise<void>> = [];

      await context.route("**/*", async (route) => {
        try {
          await resolveAndPinSafeTarget(route.request().url(), {
            allowedDomains: allowedRouteHosts,
            allowGaTagHosts: true,
            lookupHost: params.lookupHost,
          });
          await route.continue();
        } catch {
          await route.abort("accessdenied");
        }
      });

      const page = await context.newPage();
      page.on("requestfinished", (req) => {
        requestsCount += 1;
        sizePromises.push(
          req
            .sizes()
            .then((s) => {
              requestBytes += (s.requestHeadersSize ?? 0) + (s.requestBodySize ?? 0);
              responseBytes += (s.responseHeadersSize ?? 0) + (s.responseBodySize ?? 0);
            })
            .catch(() => undefined),
        );
      });
      page.on("response", (res) => {
        const resUrl = res.url();
        if (/^https:\/\/([^/]+\.)?(google-analytics\.com|analytics\.google\.com)\/(g\/)?collect/i.test(resUrl)) {
          gaCollectCount += 1;
          gaCollectEvents.push({ url: resUrl, status: res.status() });
        }
      });

      let mainStatus = 0;
      let serverIp = initialPin.pinnedIp;
      let sessionError: string | undefined;
      let navSignals = { webdriver: true, userAgent: "HeadlessChrome" };

      try {
        const resp = await page.goto(params.targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
        mainStatus = resp?.status() ?? 0;
        const addr = await resp?.serverAddr().catch(() => null);
        if (addr?.ipAddress) serverIp = addr.ipAddress;

        await page.waitForTimeout(2500);
        let scrollDepthPct = 0;
        if (params.input.scenario_kind === "playwright_with_dom_events") {
          await page.evaluate(() => {
            const g = globalThis as unknown as { scrollTo: (x: number, y: number) => void };
            g.scrollTo(0, 900);
          });
          scrollDepthPct = 50;
          await page.waitForTimeout(800);
        }
        if (i === 0) {
          counterCheck = detectInstalledCountersFromHtml(params.targetUrl, mainStatus, await page.content());
        }

        navSignals = await page
          .evaluate(() => {
            const nav = (globalThis as unknown as { navigator: { webdriver?: boolean; userAgent?: string } }).navigator;
            return {
              webdriver: Boolean(nav?.webdriver),
              userAgent: String(nav?.userAgent ?? ""),
            };
          })
          .catch(() => ({ webdriver: true, userAgent: "HeadlessChrome" }));

        await recordEvalOriginHit(params.pool, {
          runId: run.id,
          runSalt: run.run_salt!,
          rawIp: serverIp,
          routePath: new URL(params.targetUrl).pathname || "/",
          userAgent: navSignals.userAgent,
          httpStatus: mainStatus,
        });

        const flags: string[] = [];
        if (navSignals.webdriver) flags.push("navigator_webdriver");
        if (/headless|playwright/i.test(navSignals.userAgent)) flags.push("automated_ua_token");

        await recordEvalBrowserTelemetry(params.pool, {
          runId: run.id,
          probeSid,
          navigatorWebdriver: navSignals.webdriver,
          trustedEventRatio: 0,
          scrollDepthPct,
          jsExecuted: true,
          localOutboundClicked: false,
          localFormSubmitted: false,
          signalFlags: flags,
        });

        for (const ev of gaCollectEvents) {
          const parsedEv = new URL(ev.url);
          const cid = parsedEv.searchParams.get("cid") ?? probeSid;
          const en = parsedEv.searchParams.get("en") ?? "page_view";
          await recordEvalAnalyticsIngestion(params.pool, {
            runId: run.id,
            collectorKind: "local_ga4_mirror",
            eventName: en,
            clientId: cid,
            userAgent: navSignals.userAgent,
            navigatorWebdriver: navSignals.webdriver,
            debugValidationValid: ev.status >= 200 && ev.status < 400,
            collectorHttpStatus: ev.status,
          });
        }

        if (mainStatus >= 500 || mainStatus === 0) {
          sessionError = `TARGET_HTTP_${mainStatus}`;
          await recordTargetFailureForBreaker(params.redis, dom.id, params.runtimeParams);
        }
      } catch (err) {
        sessionError = err instanceof Error ? err.message : String(err);
        await recordTargetFailureForBreaker(params.redis, dom.id, params.runtimeParams);
      } finally {
        await Promise.all(sizePromises);
        const proc = (browser as unknown as { process?: () => { pid?: number } | null }).process?.();
        const peak = readProcPeakRssKiB(proc?.pid);
        if (peak !== null && (browserPeakRssKiB === null || peak > browserPeakRssKiB)) {
          browserPeakRssKiB = peak;
        }
        await context.close();
      }

      sessionDetails.push({
        sessionIndex: i + 1,
        httpStatus: mainStatus,
        navigatorWebdriver: navSignals.webdriver,
        gaCollectCount,
        durationMs: Math.round(performance.now() - sessionStartMs),
        requestsCount,
        requestBytes,
        responseBytes,
        error: sessionError,
      });
    }

    if (!stoppedEarly) {
      await updateEvalRunStatus(params.pool, run.id, "completed");
    }
    const report = await buildEvalReconciliationReport(params.pool, params.userId, run.id);
    const cpuDelta = process.cpuUsage(cpuStart);
    const resourceTelemetry: ExternalRunResourceTelemetry = {
      workerRssBeforeBytes,
      workerRssAfterBytes: process.memoryUsage().rss,
      workerPeakRssKiB: process.resourceUsage().maxRSS,
      browserPeakRssKiB,
      workerCpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
      workerCpuSystemMs: Number((cpuDelta.system / 1000).toFixed(2)),
      totalDurationMs: Math.round(performance.now() - runStartMs),
      totalRequestsCount: sessionDetails.reduce((a, s) => a + s.requestsCount, 0),
      totalRequestBytes: sessionDetails.reduce((a, s) => a + s.requestBytes, 0),
      totalResponseBytes: sessionDetails.reduce((a, s) => a + s.responseBytes, 0),
    };
    return { runId: run.id, counterCheck, report, sessionDetails, resourceTelemetry };
  } finally {
    await browser.close();
  }
}

export { crypto };
