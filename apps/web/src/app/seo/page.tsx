"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "../../lib/api";

interface BacklinkMonitor {
  id: string;
  source_url: string;
  expected_target_url: string;
  last_status: string;
}

export default function SeoPage() {
  const [monitors, setMonitors] = useState<BacklinkMonitor[]>([]);
  const [sourceUrl, setSourceUrl] = useState("https://partner.example/article");
  const [targetUrl, setTargetUrl] = useState("https://mudu.example/product");
  const [msg, setMsg] = useState("");

  async function loadAll() {
    try {
      const res = await apiFetch<{ items: BacklinkMonitor[] }>("/v1/backlink-monitors");
      setMonitors(res.items);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in to manage Backlink Monitoring");
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleAddMonitor() {
    try {
      await apiFetch("/v1/backlink-monitors", {
        method: "POST",
        body: JSON.stringify({ source_url: sourceUrl, expected_target_url: targetUrl }),
      });
      setMsg("Added backlink monitor");
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Monitor creation failed");
    }
  }

  async function handleCheck(id: string) {
    try {
      await apiFetch(`/v1/backlink-monitors/${id}/check`, { method: "POST", body: "{}" });
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Check failed");
    }
  }

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Authorized SEO & Backlink Monitoring</h1>
          <p className="subtitle">
            Includes Google Search Console OAuth vault, keyword research, local SEO, and Backlink Monitoring (outreach
            marketplace excluded).
          </p>
        </div>
      </div>

      {msg && <div className="alert">{msg}</div>}

      <div className="card" style={{ marginBottom: 24 }}>
        <h3>Add Backlink Health Monitor</h3>
        <div className="grid-2" style={{ marginBottom: 8 }}>
          <div className="field-group">
            <label>Source Page URL</label>
            <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} />
          </div>
          <div className="field-group">
            <label>Expected Target Href</label>
            <input value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} />
          </div>
        </div>
        <button onClick={() => void handleAddMonitor()}>Create Backlink Monitor</button>
      </div>

      <div className="card">
        <h3>Monitored Links</h3>
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Target</th>
              <th>Health Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {monitors.map((m) => (
              <tr key={m.id}>
                <td className="mono">{m.source_url}</td>
                <td className="mono">{m.expected_target_url}</td>
                <td>{m.last_status}</td>
                <td>
                  <button className="secondary" onClick={() => void handleCheck(m.id)}>
                    Run SSRF-Safe Check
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
