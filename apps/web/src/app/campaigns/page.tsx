"use client";

import { useEffect, useState } from "react";
import {
  type PartitionedProjectStatsResponse,
  type PartitionedRealtimeStatsResponse,
  type SingleModeProjectStatsResponse,
  type SupplyMode,
  type TagCounterScanResult,
  canonicalizeHttpsTarget,
  computeDailyPageViews,
} from "@mudu/contracts";
import { SupplyModeBadge } from "../../components/SupplyModeBadge";
import { apiFetch } from "../../lib/api";

interface ProjectRow {
  id: string;
  unique_key: string;
  title: string;
  supply_mode: SupplyMode;
  tier: string;
  status: string;
  speed: number;
  kill_switch: boolean;
}

interface VerifiedDomainRow {
  id: string;
  domain_ascii: string;
  token: string;
  status: string;
}

interface AnalyticsEnvelope {
  historical: PartitionedProjectStatsResponse;
  realtime: PartitionedRealtimeStatsResponse;
}

function CounterStatusRow({ label, found, ids }: { label: string; found: boolean; ids: string[] }) {
  return (
    <tr>
      <td>{label}</td>
      <td>
        <span className={`badge ${found ? "badge-ad_network" : "badge-synthetic"}`}>
          {found ? "FOUND" : "NOT FOUND"}
        </span>
      </td>
      <td className="mono" style={{ fontSize: 12 }}>
        {ids.length > 0 ? ids.join(", ") : "—"}
      </td>
    </tr>
  );
}

export default function CampaignsPage() {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [domains, setDomains] = useState<VerifiedDomainRow[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsEnvelope | null>(null);
  const [selectedStats, setSelectedStats] = useState<{ title: string; data: SingleModeProjectStatsResponse } | null>(null);
  const [scanResult, setScanResult] = useState<{ projectTitle: string; data: TagCounterScanResult } | null>(null);

  const [title, setTitle] = useState("Q1 Sandbox Campaign");
  const [mode, setMode] = useState<SupplyMode>("synthetic");
  const [tier, setTier] = useState("economy");
  const [visits, setVisits] = useState(500);
  const [innerCount, setInnerCount] = useState(2);
  const [targetUrl, setTargetUrl] = useState("https://buzzxnews.com/");
  const [verifiedDomainId, setVerifiedDomainId] = useState("");
  const [newDomain, setNewDomain] = useState("buzzxnews.com");

  // Observable campaign configuration fields (non-evasive test parameters only)
  const [desktopRate, setDesktopRate] = useState(60);
  const [geoType, setGeoType] = useState<"global" | "countries" | "cities">("global");
  const [geoTargets, setGeoTargets] = useState("US,GB,DE");
  const [geoCities, setGeoCities] = useState("New York,London");
  const [acceptLanguage, setAcceptLanguage] = useState("en-US,en;q=0.9");
  const [utmSource, setUtmSource] = useState("mudu_eval");
  const [utmMedium, setUtmMedium] = useState("authorized_test");
  const [utmCampaign, setUtmCampaign] = useState("baseline_check");
  const [scrollEvents, setScrollEvents] = useState(40);
  const [clickOutboundEvents, setClickOutboundEvents] = useState(15);
  const [formSubmitEvents, setFormSubmitEvents] = useState(5);

  const [msg, setMsg] = useState("");

  async function loadAll() {
    try {
      const [pRes, dRes, aRes] = await Promise.all([
        apiFetch<{ items: ProjectRow[] }>("/v1/projects"),
        apiFetch<{ items: VerifiedDomainRow[] }>("/v1/verified-domains"),
        apiFetch<AnalyticsEnvelope>("/v1/analytics/stats"),
      ]);
      setProjects(pRes.items);
      setDomains(dRes.items);
      setAnalytics(aRes);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in first");
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreateDomain() {
    const normalizedDomain = newDomain.trim().toLowerCase();
    try {
      await apiFetch("/v1/verified-domains", {
        method: "POST",
        body: JSON.stringify({ domain: normalizedDomain, verification_method: "dns_txt" }),
      });
      setNewDomain(normalizedDomain);
      setMsg(`Registered verification challenge for ${normalizedDomain}`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Domain challenge error");
    }
  }

  async function handleCreateProject() {
    const canonicalUrl = canonicalizeHttpsTarget(targetUrl);
    try {
      setTargetUrl(canonicalUrl);
      await apiFetch("/v1/projects", {
        method: "POST",
        body: JSON.stringify({
          title,
          supply_mode: mode,
          tier,
          verified_domain_id: mode === "authorized_test" ? verifiedDomainId || undefined : undefined,
          speed: computeDailyPageViews(visits, innerCount),
          urls_1: [canonicalUrl],
          desktop_rate: desktopRate,
          geo_type: geoType,
          geo_targets:
            geoType === "global"
              ? []
              : geoTargets
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
          geo_cities:
            geoType === "cities"
              ? geoCities
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          accept_language: acceptLanguage.trim() || undefined,
          utm_source: utmSource.trim() || undefined,
          utm_medium: utmMedium.trim() || undefined,
          utm_campaign: utmCampaign.trim() || undefined,
          scroll_events: scrollEvents,
          click_outbound_events: clickOutboundEvents,
          form_submit_events: formSubmitEvents,
        }),
      });
      setMsg(`Created ${mode} campaign`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Project error");
    }
  }

  async function handleAction(id: string, action: "pause" | "resume" | "simulate") {
    try {
      await apiFetch(`/v1/projects/${id}/${action}`, { method: "POST", body: "{}" });
      setMsg(`Executed ${action} cleanly`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleScanCounters(project: ProjectRow) {
    try {
      const res = await apiFetch<{ counters: TagCounterScanResult }>(`/v1/projects/${project.id}/scan-counters`, {
        method: "POST",
        body: "{}",
      });
      setScanResult({ projectTitle: project.title, data: res.counters });
      setMsg(`Scanned verified target tags on ${res.counters.scanned_url} (HTTP ${res.counters.http_status})`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Counter scan rejected");
    }
  }

  async function handleInspectStats(project: ProjectRow) {
    try {
      const res = await apiFetch<SingleModeProjectStatsResponse>(`/v1/projects/${project.id}/stats`);
      setSelectedStats({ title: project.title, data: res });
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Stats fetch failed");
    }
  }

  const rtByMode = analytics?.realtime?.by_supply_mode;
  const histByMode = analytics?.historical?.by_supply_mode;
  const modeTotals: Array<{ mode: SupplyMode; histVisits: number; histHits: number; rtVisits: number; rtHits: number }> =
    (["synthetic", "authorized_test", "ad_network"] as const).map((m) => {
      const pts = histByMode?.[m]?.series ?? [];
      const rt = rtByMode?.[m];
      return {
        mode: m,
        histVisits: pts.reduce((acc, p) => acc + p.visits, 0),
        histHits: pts.reduce((acc, p) => acc + p.hits, 0),
        rtVisits: rt?.visits ?? 0,
        rtHits: rt?.hits ?? 0,
      };
    });
  const maxHistHits = Math.max(1, ...modeTotals.map((m) => m.histHits));
  const maxRtHits = Math.max(1, ...modeTotals.map((m) => m.rtHits));

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Campaigns & Authorized Test Suites</h1>
          <p className="subtitle">
            Each project locks an immutable <code className="mono">supply_mode</code> at creation. No stealth spoofing.
          </p>
        </div>
      </div>

      {msg && <div className="alert">{msg}</div>}

      <div className="grid-2">
        <div className="card">
          <h3>Create Campaign / Test</h3>
          <div className="field-group">
            <label>Title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field-group">
            <label>Supply Mode (Immutable)</label>
            <select value={mode} onChange={(e) => setMode(e.target.value as SupplyMode)}>
              <option value="synthetic">synthetic (Mode A · Simulation)</option>
              <option value="authorized_test">authorized_test (Mode B · Verified Playwright/k6)</option>
              <option value="ad_network">ad_network (Mode C · Real Publisher Ads)</option>
            </select>
          </div>
          {mode === "authorized_test" && (
            <div className="field-group">
              <label>Verified Domain (Required for Mode B)</label>
              <select value={verifiedDomainId} onChange={(e) => setVerifiedDomainId(e.target.value)}>
                <option value="">Select verified domain...</option>
                {domains
                  .filter((d) => d.status === "verified")
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.domain_ascii}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <div className="grid-2" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>Tier</label>
              <select value={tier} onChange={(e) => setTier(e.target.value)}>
                <option value="economy">economy</option>
                <option value="pro">pro</option>
                <option value="expert">expert</option>
              </select>
            </div>
            <div className="field-group">
              <label>Daily Visits (Inner URLs={innerCount})</label>
              <input type="number" min={10} value={visits} onChange={(e) => setVisits(Number(e.target.value))} />
            </div>
          </div>
          <div className="field-group">
            <label>Entry URL (Computed Daily Speed Payload: {computeDailyPageViews(visits, innerCount)} views)</label>
            <input value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} />
          </div>

          <div className="field-group">
            <label>
              Device Mix — Desktop {desktopRate}% / Mobile {100 - desktopRate}%
            </label>
            <input
              type="range"
              min={0}
              max={100}
              value={desktopRate}
              onChange={(e) => setDesktopRate(Number(e.target.value))}
            />
          </div>

          <div className="grid-2" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>Geo Targeting Scope</label>
              <select
                value={geoType}
                onChange={(e) => setGeoType(e.target.value as "global" | "countries" | "cities")}
              >
                <option value="global">global</option>
                <option value="countries">countries</option>
                <option value="cities">cities</option>
              </select>
            </div>
            <div className="field-group">
              <label>Accept-Language Header</label>
              <input value={acceptLanguage} onChange={(e) => setAcceptLanguage(e.target.value)} />
            </div>
          </div>

          {geoType !== "global" && (
            <div className="grid-2" style={{ marginBottom: 0 }}>
              <div className="field-group">
                <label>Countries (CSV)</label>
                <input value={geoTargets} onChange={(e) => setGeoTargets(e.target.value)} placeholder="US,GB,DE" />
              </div>
              {geoType === "cities" && (
                <div className="field-group">
                  <label>Cities (CSV)</label>
                  <input value={geoCities} onChange={(e) => setGeoCities(e.target.value)} placeholder="New York,London" />
                </div>
              )}
            </div>
          )}

          <div className="grid-3" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>utm_source</label>
              <input value={utmSource} onChange={(e) => setUtmSource(e.target.value)} />
            </div>
            <div className="field-group">
              <label>utm_medium</label>
              <input value={utmMedium} onChange={(e) => setUtmMedium(e.target.value)} />
            </div>
            <div className="field-group">
              <label>utm_campaign</label>
              <input value={utmCampaign} onChange={(e) => setUtmCampaign(e.target.value)} />
            </div>
          </div>

          <div className="grid-3" style={{ marginBottom: 8 }}>
            <div className="field-group">
              <label>Scroll Events ({scrollEvents}%)</label>
              <input
                type="range"
                min={0}
                max={100}
                value={scrollEvents}
                onChange={(e) => setScrollEvents(Number(e.target.value))}
              />
            </div>
            <div className="field-group">
              <label>Safe Clicks ({clickOutboundEvents}%)</label>
              <input
                type="range"
                min={0}
                max={100}
                value={clickOutboundEvents}
                onChange={(e) => setClickOutboundEvents(Number(e.target.value))}
              />
            </div>
            <div className="field-group">
              <label>Form Submits ({formSubmitEvents}%)</label>
              <input
                type="range"
                min={0}
                max={100}
                value={formSubmitEvents}
                onChange={(e) => setFormSubmitEvents(Number(e.target.value))}
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button onClick={() => void handleCreateProject()}>Create Campaign</button>
            <span className="subtitle" style={{ fontSize: 12 }}>
              Inner URLs:
              <input
                type="number"
                min={0}
                max={100}
                value={innerCount}
                onChange={(e) => setInnerCount(Number(e.target.value))}
                style={{ width: 68, marginLeft: 6, display: "inline-block" }}
              />
            </span>
          </div>
        </div>

        <div className="card">
          <h3>Domain Ownership Authorization (Mode B SSRF Gate)</h3>
          <div className="field-group">
            <label>Domain ASCII</label>
            <input value={newDomain} onChange={(e) => setNewDomain(e.target.value)} />
          </div>
          <button className="secondary" onClick={() => void handleCreateDomain()}>
            Issue DNS TXT Challenge
          </button>
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Domain</th>
                <th>Status</th>
                <th>Challenge Token</th>
              </tr>
            </thead>
            <tbody>
              {domains.map((d) => (
                <tr key={d.id}>
                  <td>{d.domain_ascii}</td>
                  <td>{d.status}</td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    {d.token}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>30-Day Partitioned Volume by supply_mode</h3>
          <svg width="100%" height={132} viewBox="0 0 420 132" role="img" aria-label="30-day volume per supply mode">
            {modeTotals.map((m, idx) => {
              const y = 14 + idx * 38;
              const barW = Math.max(4, Math.round((m.histHits / maxHistHits) * 230));
              const fill = m.mode === "synthetic" ? "#f59e0b" : m.mode === "authorized_test" ? "#38bdf8" : "#10b981";
              return (
                <g key={m.mode}>
                  <text x={4} y={y + 16} fill="#8b9bb4" fontSize="11">
                    {m.mode}
                  </text>
                  <rect x={115} y={y + 4} width={barW} height={16} rx={4} fill={fill} />
                  <text x={352} y={y + 16} fill="#e5ecf6" fontSize="11">
                    {m.histHits}h / {m.histVisits}v
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="card">
          <h3>30-Minute Realtime Window by supply_mode</h3>
          <svg width="100%" height={132} viewBox="0 0 420 132" role="img" aria-label="30-min realtime volume per supply mode">
            {modeTotals.map((m, idx) => {
              const y = 14 + idx * 38;
              const barW = Math.max(4, Math.round((m.rtHits / maxRtHits) * 230));
              const fill = m.mode === "synthetic" ? "#f59e0b" : m.mode === "authorized_test" ? "#38bdf8" : "#10b981";
              return (
                <g key={m.mode}>
                  <text x={4} y={y + 16} fill="#8b9bb4" fontSize="11">
                    {m.mode}
                  </text>
                  <rect x={115} y={y + 4} width={barW} height={16} rx={4} fill={fill} />
                  <text x={352} y={y + 16} fill="#e5ecf6" fontSize="11">
                    {m.rtHits}h / {m.rtVisits}v
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {scanResult && (
        <div className="card" style={{ marginBottom: 24 }}>
          <h3>
            Analytics Tag Counter Check — {scanResult.projectTitle} (HTTP {scanResult.data.http_status})
          </h3>
          <p className="subtitle" style={{ marginBottom: 10 }}>
            Verified SSRF-guarded scan of <span className="mono">{scanResult.data.scanned_url}</span>
          </p>
          <table>
            <thead>
              <tr>
                <th>Counter Platform</th>
                <th>Status</th>
                <th>Detected IDs</th>
              </tr>
            </thead>
            <tbody>
              <CounterStatusRow
                label="Google Analytics"
                found={scanResult.data.google_analytics.found}
                ids={scanResult.data.google_analytics.ids}
              />
              <CounterStatusRow
                label="Wordpress Jetpack"
                found={scanResult.data.wordpress_jetpack.found}
                ids={scanResult.data.wordpress_jetpack.ids}
              />
              <CounterStatusRow
                label="HiStats"
                found={scanResult.data.histats.found}
                ids={scanResult.data.histats.ids}
              />
              <CounterStatusRow
                label="Comscore"
                found={scanResult.data.comscore.found}
                ids={scanResult.data.comscore.ids}
              />
              <CounterStatusRow
                label="Statcounter"
                found={scanResult.data.statcounter.found}
                ids={scanResult.data.statcounter.ids}
              />
            </tbody>
          </table>
        </div>
      )}

      {selectedStats && (
        <div className="card" style={{ marginBottom: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h3>Project 30-Day Telemetry Series — {selectedStats.title}</h3>
            <SupplyModeBadge mode={selectedStats.data.supply_mode} />
          </div>
          {selectedStats.data.series.length === 0 ? (
            <p className="subtitle">No historical daily points recorded yet for this project.</p>
          ) : (
            <svg width="100%" height={150} viewBox="0 0 640 150" role="img" aria-label="Selected project daily series">
              {(() => {
                const pts = selectedStats.data.series.slice(-14);
                const maxH = Math.max(1, ...pts.map((p) => p.hits));
                return pts.map((pt, idx) => {
                  const x = 16 + idx * 44;
                  const h = Math.max(4, Math.round((pt.hits / maxH) * 95));
                  return (
                    <g key={pt.date}>
                      <rect x={x} y={110 - h} width={28} height={h} rx={4} fill="#38bdf8" />
                      <text x={x} y={128} fill="#8b9bb4" fontSize="9">
                        {pt.date.slice(5)}
                      </text>
                      <text x={x} y={104 - h} fill="#e5ecf6" fontSize="10">
                        {pt.hits}
                      </text>
                    </g>
                  );
                });
              })()}
            </svg>
          )}
        </div>
      )}

      <div className="card">
        <h3>Projects Inventory</h3>
        <table>
          <thead>
            <tr>
              <th>Title</th>
              <th>Supply Mode</th>
              <th>Tier</th>
              <th>Status</th>
              <th>Speed</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id}>
                <td>
                  <div>{p.title}</div>
                  <div className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                    {p.unique_key}
                  </div>
                </td>
                <td>
                  <SupplyModeBadge mode={p.supply_mode} />
                </td>
                <td>{p.tier}</td>
                <td>{p.status}</td>
                <td>{p.speed}</td>
                <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {p.supply_mode === "synthetic" && (
                    <button onClick={() => void handleAction(p.id, "simulate")}>Simulate Tick</button>
                  )}
                  {p.supply_mode === "authorized_test" && (
                    <button className="secondary" onClick={() => void handleScanCounters(p)}>
                      Scan Counters
                    </button>
                  )}
                  <button className="secondary" onClick={() => void handleInspectStats(p)}>
                    30d Stats
                  </button>
                  <button
                    className="secondary"
                    onClick={() => void handleAction(p.id, p.status === "paused" ? "resume" : "pause")}
                  >
                    {p.status === "paused" ? "Resume" : "Pause"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
