"use client";

import { useEffect, useState } from "react";
import {
  type EvalReconciliationReport,
  type EvalScenarioKind,
  type EvalSupplyMode,
  canonicalizeHttpsTarget,
} from "@mudu/contracts";
import { SupplyModeBadge } from "../../components/SupplyModeBadge";
import { apiFetch } from "../../lib/api";

interface EvalRunRow {
  id: string;
  project_id: string | null;
  supply_mode: EvalSupplyMode;
  scenario_kind: EvalScenarioKind;
  target_origin: string;
  fixture_tag: string;
  status: string;
  requested_sessions: number;
  retention_ttl_hours: number;
  purged_at: string | null;
  created_at: string;
}

interface AuthorizedProjectOption {
  id: string;
  title: string;
  unique_key: string;
  supply_mode: string;
}

export default function EvalLabPage() {
  const [runs, setRuns] = useState<EvalRunRow[]>([]);
  const [authProjects, setAuthProjects] = useState<AuthorizedProjectOption[]>([]);
  const [report, setReport] = useState<EvalReconciliationReport | null>(null);
  const [msg, setMsg] = useState("");

  const [supplyMode, setSupplyMode] = useState<EvalSupplyMode>("synthetic");
  const [scenarioKind, setScenarioKind] = useState<EvalScenarioKind>("synthetic_debug_mp");
  const [projectId, setProjectId] = useState("");
  const [targetOrigin, setTargetOrigin] = useState("http://127.0.0.1:0");
  const [fixtureTag, setFixtureTag] = useState("reversible-eval-fixture");
  const [requestedSessions, setRequestedSessions] = useState(5);
  const [ttlHours, setTtlHours] = useState(24);
  const [scrollPct, setScrollPct] = useState(50);
  const [clickPct, setClickPct] = useState(20);
  const [formPct, setFormPct] = useState(10);

  async function loadAll() {
    try {
      const [runsRes, projRes] = await Promise.all([
        apiFetch<{ items: EvalRunRow[] }>("/v1/eval-runs"),
        apiFetch<{ items: AuthorizedProjectOption[] }>("/v1/projects?supply_mode=authorized_test"),
      ]);
      setRuns(runsRes.items);
      setAuthProjects(projRes.items);
      if (runsRes.items.length > 0 && !report) {
        const repRes = await apiFetch<{ report: EvalReconciliationReport }>(
          `/v1/eval-runs/${runsRes.items[0]!.id}/report`,
        );
        setReport(repRes.report);
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in first");
    }
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCreateRun() {
    const canonicalOrigin =
      supplyMode === "authorized_test" ? canonicalizeHttpsTarget(targetOrigin).replace(/\/$/, "") : targetOrigin;
    try {
      setTargetOrigin(canonicalOrigin);
      const res = await apiFetch<{ run: EvalRunRow }>("/v1/eval-runs", {
        method: "POST",
        body: JSON.stringify({
          project_id: supplyMode === "authorized_test" ? projectId || undefined : undefined,
          supply_mode: supplyMode,
          scenario_kind: scenarioKind,
          target_origin: canonicalOrigin,
          fixture_tag: fixtureTag,
          retention_ttl_hours: ttlHours,
          requested_sessions: requestedSessions,
          scroll_events_pct: scrollPct,
          click_local_pct: clickPct,
          form_submit_pct: formPct,
        }),
      });
      setMsg(`Created evaluation run ${res.run.id} (${res.run.status})`);
      const repRes = await apiFetch<{ report: EvalReconciliationReport }>(`/v1/eval-runs/${res.run.id}/report`);
      setReport(repRes.report);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to create eval run");
    }
  }

  async function handleInspectReport(runId: string) {
    try {
      const res = await apiFetch<{ report: EvalReconciliationReport }>(`/v1/eval-runs/${runId}/report`);
      setReport(res.report);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to load report");
    }
  }

  async function handleControl(runId: string, action: "stop" | "purge") {
    try {
      await apiFetch(`/v1/eval-runs/${runId}/${action}`, { method: "POST", body: "{}" });
      setMsg(
        action === "purge"
          ? `Purged volatile run_salt and detailed telemetry for ${runId}`
          : `Stopped run ${runId}`,
      );
      await handleInspectReport(runId);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : `Failed to ${action} run`);
    }
  }

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">GA4 & Bot Detection Evaluation Lab</h1>
          <p className="subtitle">
            Reconcile Origin HTTP vs Browser Probe Telemetry vs Analytics Ingestion on isolated synthetic or verified
            owned targets.
          </p>
        </div>
      </div>

      <div className="alert">
        <strong>Defensive Boundary:</strong> Runs only under <code className="mono">synthetic</code> or{" "}
        <code className="mono">authorized_test</code>. Honest stock Chromium leaves{" "}
        <code className="mono">navigator.webdriver</code> exposed; raw client IPs are HMAC-hashed with a volatile{" "}
        <code className="mono">run_salt</code> wiped on purge. Mode C publisher inventory stays completely isolated.
      </div>

      {msg && <div className="alert">{msg}</div>}

      <div className="grid-2">
        <div className="card">
          <h3>Launch Defensive Evaluation Run</h3>
          <div className="grid-2" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>Supply Mode (ad_network Rejected)</label>
              <select
                value={supplyMode}
                onChange={(e) => {
                  const next = e.target.value as EvalSupplyMode;
                  setSupplyMode(next);
                  if (next === "authorized_test" && targetOrigin === "http://127.0.0.1:0") {
                    setTargetOrigin("https://buzzxnews.com");
                  } else if (next === "synthetic" && targetOrigin === "https://buzzxnews.com") {
                    setTargetOrigin("http://127.0.0.1:0");
                  }
                }}
              >
                <option value="synthetic">synthetic (Isolated /debug/mp/collect Dry-Run)</option>
                <option value="authorized_test">authorized_test (Verified Owned Domain)</option>
              </select>
            </div>
            <div className="field-group">
              <label>Evaluation Scenario</label>
              <select value={scenarioKind} onChange={(e) => setScenarioKind(e.target.value as EvalScenarioKind)}>
                <option value="synthetic_debug_mp">synthetic_debug_mp (GA4 Debug Validation)</option>
                <option value="raw_http_no_js">raw_http_no_js (HTTP 200, Zero JS)</option>
                <option value="playwright_default_navigation">playwright_default_navigation (Honest Chromium)</option>
                <option value="playwright_with_dom_events">playwright_with_dom_events (Scroll/Click/Form)</option>
              </select>
            </div>
          </div>

          {supplyMode === "authorized_test" && (
            <div className="field-group">
              <label>Authorized Project (Verified Domain Required)</label>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Select authorized_test project...</option>
                {authProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.unique_key})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid-2" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>Target Origin</label>
              <input value={targetOrigin} onChange={(e) => setTargetOrigin(e.target.value)} />
            </div>
            <div className="field-group">
              <label>Reversible Fixture Tag</label>
              <input value={fixtureTag} onChange={(e) => setFixtureTag(e.target.value)} />
            </div>
          </div>

          <div className="grid-2" style={{ marginBottom: 0 }}>
            <div className="field-group">
              <label>Requested Sessions (max 50)</label>
              <input
                type="number"
                min={1}
                max={50}
                value={requestedSessions}
                onChange={(e) => setRequestedSessions(Number(e.target.value))}
              />
            </div>
            <div className="field-group">
              <label>Retention TTL (hours, max 168)</label>
              <input
                type="number"
                min={1}
                max={168}
                value={ttlHours}
                onChange={(e) => setTtlHours(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="grid-3" style={{ marginBottom: 12 }}>
            <div className="field-group">
              <label>Scroll ({scrollPct}%)</label>
              <input type="range" min={0} max={100} value={scrollPct} onChange={(e) => setScrollPct(Number(e.target.value))} />
            </div>
            <div className="field-group">
              <label>Local Click ({clickPct}%)</label>
              <input type="range" min={0} max={100} value={clickPct} onChange={(e) => setClickPct(Number(e.target.value))} />
            </div>
            <div className="field-group">
              <label>Local Form ({formPct}%)</label>
              <input type="range" min={0} max={100} value={formPct} onChange={(e) => setFormPct(Number(e.target.value))} />
            </div>
          </div>

          <button onClick={() => void handleCreateRun()}>Create / Run Evaluation</button>
        </div>

        <div className="card">
          <h3>3-Way Reconciliation & Bot Detection Gap</h3>
          {!report ? (
            <p className="subtitle">Select or create a run to compare Origin Logs, Browser Telemetry, and Analytics Ingestion.</p>
          ) : (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <span className="mono" style={{ fontSize: 12 }}>
                  {report.scenario_kind} · {report.status}
                </span>
                <SupplyModeBadge mode={report.supply_mode} />
              </div>

              <div className="grid-3" style={{ marginBottom: 12 }}>
                <div className="card" style={{ padding: 12 }}>
                  <div className="subtitle">Origin HTTP 200 HTML</div>
                  <div className="metric-val" style={{ fontSize: 22 }}>
                    {report.denominators.origin_http_200_html_requests}
                  </div>
                </div>
                <div className="card" style={{ padding: 12 }}>
                  <div className="subtitle">Browser Probe Sessions</div>
                  <div className="metric-val" style={{ fontSize: 22 }}>
                    {report.denominators.unique_probe_sid_sessions}
                  </div>
                </div>
                <div className="card" style={{ padding: 12 }}>
                  <div className="subtitle">GA Collect Requests Observed</div>
                  <div className="metric-val" style={{ fontSize: 22 }}>
                    {report.denominators.ga_collect_requests_observed}
                  </div>
                </div>
              </div>

              <table>
                <tbody>
                  <tr>
                    <td>Naive JS-Only GA4 Unflagged</td>
                    <td className="mono">
                      {report.detection_analysis.naive_ga4_ingested_unflagged} (False Negative Rate:{" "}
                      {(report.detection_analysis.naive_ga4_false_negative_rate * 100).toFixed(1)}%)
                    </td>
                  </tr>
                  <tr>
                    <td>Signal-Aware Multi-Signal Detected</td>
                    <td className="mono">
                      {report.detection_analysis.signal_aware_detected} (Detection Rate:{" "}
                      {(report.detection_analysis.signal_aware_detection_rate * 100).toFixed(1)}%)
                    </td>
                  </tr>
                  <tr>
                    <td>Signals Observed</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {Object.keys(report.detection_analysis.signals_observed).length === 0
                        ? "none (non-JS or dry-run)"
                        : Object.entries(report.detection_analysis.signals_observed)
                            .map(([k, v]) => `${k}=${v}`)
                            .join(", ")}
                    </td>
                  </tr>
                  <tr>
                    <td>Purged Timestamp</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {report.purged_at ?? "active (unpurged)"}
                    </td>
                  </tr>
                </tbody>
              </table>

              <ul style={{ marginTop: 12, paddingLeft: 18, fontSize: 12, color: "var(--muted)" }}>
                {report.detection_analysis.summary_notes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h3>Evaluation Runs Ledger</h3>
        <table>
          <thead>
            <tr>
              <th>Scenario</th>
              <th>Mode</th>
              <th>Status</th>
              <th>Fixture Tag</th>
              <th>Sessions</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>
                  <div>{r.scenario_kind}</div>
                  <div className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                    {r.id}
                  </div>
                </td>
                <td>
                  <SupplyModeBadge mode={r.supply_mode} />
                </td>
                <td>{r.status}</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  {r.fixture_tag}
                </td>
                <td>{r.requested_sessions}</td>
                <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button className="secondary" onClick={() => void handleInspectReport(r.id)}>
                    Report
                  </button>
                  <button
                    className="secondary"
                    disabled={r.status === "stopped" || r.status === "purged"}
                    onClick={() => void handleControl(r.id, "stop")}
                  >
                    Stop
                  </button>
                  <button
                    className="danger"
                    disabled={r.status === "purged"}
                    onClick={() => void handleControl(r.id, "purge")}
                  >
                    Purge Fixture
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
