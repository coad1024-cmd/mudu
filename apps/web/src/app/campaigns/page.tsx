"use client";

import { useEffect, useState } from "react";
import { type SupplyMode, computeDailyPageViews } from "@mudu/contracts";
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

export default function CampaignsPage() {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [domains, setDomains] = useState<VerifiedDomainRow[]>([]);
  const [title, setTitle] = useState("Q1 Sandbox Campaign");
  const [mode, setMode] = useState<SupplyMode>("synthetic");
  const [tier, setTier] = useState("economy");
  const [visits, setVisits] = useState(500);
  const [innerCount, setInnerCount] = useState(2);
  const [targetUrl, setTargetUrl] = useState("https://verified-target.example/");
  const [verifiedDomainId, setVerifiedDomainId] = useState("");
  const [newDomain, setNewDomain] = useState("verified-target.example");
  const [msg, setMsg] = useState("");

  async function loadAll() {
    try {
      const [pRes, dRes] = await Promise.all([
        apiFetch<{ items: ProjectRow[] }>("/v1/projects"),
        apiFetch<{ items: VerifiedDomainRow[] }>("/v1/verified-domains"),
      ]);
      setProjects(pRes.items);
      setDomains(dRes.items);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in first");
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreateDomain() {
    try {
      await apiFetch("/v1/verified-domains", {
        method: "POST",
        body: JSON.stringify({ domain: newDomain, verification_method: "dns_txt" }),
      });
      setMsg(`Registered verification challenge for ${newDomain}`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Domain challenge error");
    }
  }

  async function handleCreateProject() {
    try {
      await apiFetch("/v1/projects", {
        method: "POST",
        body: JSON.stringify({
          title,
          supply_mode: mode,
          tier,
          verified_domain_id: mode === "authorized_test" ? verifiedDomainId || undefined : undefined,
          speed: computeDailyPageViews(visits, innerCount),
          urls_1: [targetUrl],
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

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Campaigns & Authorized Test Suites</h1>
          <p className="subtitle">
            Each project locks an immutable <code className="mono">supply_mode</code> at creation.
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
          <button onClick={() => void handleCreateProject()}>Create Campaign</button>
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
                <td style={{ display: "flex", gap: 6 }}>
                  {p.supply_mode === "synthetic" && (
                    <button onClick={() => void handleAction(p.id, "simulate")}>Simulate Tick</button>
                  )}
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
