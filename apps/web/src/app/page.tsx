"use client";

import { useEffect, useState } from "react";
import type { PartitionedProjectStatsResponse, PartitionedRealtimeStatsResponse } from "@mudu/contracts";
import { SupplyModeBadge } from "../components/SupplyModeBadge";
import { API_BASE, apiFetch } from "../lib/api";
import Link from "next/link";
import type { EvalReconciliationReport } from "@mudu/contracts";

interface AnalyticsEnvelope {
  historical: PartitionedProjectStatsResponse;
  realtime: PartitionedRealtimeStatsResponse;
}

interface EvalRunSummary { id: string; scenario_kind: string; status: string; created_at: string }

export default function OverviewPage() {
  const [stats, setStats] = useState<AnalyticsEnvelope | null>(null);
  const [wsEvents, setWsEvents] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string>("Sign in on Auth & API Keys to view live tenant metrics.");
  const [latestEval, setLatestEval] = useState<EvalReconciliationReport | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    Promise.all([
      apiFetch<AnalyticsEnvelope>("/v1/analytics/stats"),
      apiFetch<{ items: EvalRunSummary[] }>("/v1/eval-runs"),
    ])
      .then(async ([res, evalRuns]) => {
        setStats(res);
        const latest = evalRuns.items[0];
        if (latest) {
          const report = await apiFetch<{ report: EvalReconciliationReport }>(`/v1/eval-runs/${latest.id}/report`);
          setLatestEval(report.report);
        }
        setStatusMsg("Connected to partitioned Mode A / Mode B / Mode C telemetry.");
        return apiFetch<{ ticket: string }>("/v1/ws/ticket", { method: "POST", body: "{}" });
      })
      .then(({ ticket }) => {
        const wsBase = API_BASE.replace(/^http/, "ws");
        ws = new WebSocket(`${wsBase}/v1/stream/projects?ticket=${encodeURIComponent(ticket)}`);
        ws.onmessage = (ev) => {
          setWsEvents((prev) => [ev.data, ...prev].slice(0, 8));
        };
      })
      .catch((err: Error) => {
        setStatusMsg(err.message);
      });
    return () => {
      ws?.close();
    };
  }, []);

  const rt = stats?.realtime?.by_supply_mode;

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Telemetry & Control Overview</h1>
          <p className="subtitle">Account-wide metrics strictly partitioned by canonical supply_mode — never mixed.</p>
        </div>
      </div>

      <div className="alert">{statusMsg}</div>

      <div className="grid-3">
        <div className="card">
          <SupplyModeBadge mode="synthetic" />
          <div className="metric-val">{rt?.synthetic.visits ?? 0}</div>
          <div className="subtitle">
            Realtime Visits ({rt?.synthetic.hits ?? 0} hits · {rt?.synthetic.window_minutes ?? 30}m window)
          </div>
        </div>
        <div className="card">
          <SupplyModeBadge mode="authorized_test" />
          <div className="metric-val">{rt?.authorized_test.visits ?? 0}</div>
          <div className="subtitle">
            Verified Domain Runs ({rt?.authorized_test.hits ?? 0} hits · {rt?.authorized_test.window_minutes ?? 30}m window)
          </div>
        </div>
        <div className="card">
          <SupplyModeBadge mode="ad_network" />
          <div className="metric-val">{rt?.ad_network.visits ?? 0}</div>
          <div className="subtitle">
            IVT-Filtered Ad Visits ({rt?.ad_network.hits ?? 0} hits · {rt?.ad_network.window_minutes ?? 30}m window)
          </div>
        </div>
      </div>

      <div className="card">
        <div className="header-row" style={{ marginBottom: 8 }}>
          <div>
            <h3>Latest Defensive Evaluation</h3>
            <p className="subtitle">Separate from production analytics totals.</p>
          </div>
          <Link href="/eval" className="button">Open Eval Lab</Link>
        </div>
        {latestEval ? (
          <div className="grid-3">
            <div><div className="metric-val">{latestEval.denominators.origin_http_200_html_requests}</div><div className="subtitle">Origin HTTP 200</div></div>
            <div><div className="metric-val">{latestEval.denominators.unique_probe_sid_sessions}</div><div className="subtitle">Browser sessions</div></div>
            <div><div className="metric-val">{latestEval.denominators.ga_collect_requests_observed}</div><div className="subtitle">GA collect observed</div></div>
          </div>
        ) : <p className="subtitle">No evaluation runs recorded yet.</p>}
      </div>

      <div className="card">
        <h3>Live WebSocket Stream Frames (Short-Lived Ticket Authenticated)</h3>
        {wsEvents.length === 0 ? (
          <p className="subtitle">No real-time events received yet. Trigger a Mode A simulation in Campaigns.</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {wsEvents.map((msg, i) => (
              <li key={i} className="mono" style={{ fontSize: 12, marginBottom: 4 }}>
                {msg}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
