"use client";

import { useEffect, useState } from "react";
import { SupplyModeBadge } from "../../components/SupplyModeBadge";
import { API_BASE, apiFetch } from "../../lib/api";

interface PublisherSite {
  id: string;
  domain_ascii: string;
  status: string;
  verification_token: string;
  placements: Array<{ id: string; name: string; format: string; floor_cpm_usd_cents: number }>;
}

export default function PublishersPage() {
  const [sites, setSites] = useState<PublisherSite[]>([]);
  const [domain, setDomain] = useState("publisher-blog.example");
  const [msg, setMsg] = useState("");

  async function loadAll() {
    try {
      const res = await apiFetch<{ items: PublisherSite[] }>("/v1/publishers/sites");
      setSites(res.items);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in to manage Mode C publisher sites");
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleRegisterSite() {
    try {
      await apiFetch("/v1/publishers/sites", {
        method: "POST",
        body: JSON.stringify({ domain, category: "technology", verification_method: "dns_txt" }),
      });
      setMsg(`Registered publisher site ${domain}`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to register site");
    }
  }

  async function handleCreatePlacement(siteId: string) {
    try {
      await apiFetch(`/v1/publishers/sites/${siteId}/placements`, {
        method: "POST",
        body: JSON.stringify({ name: "Sidebar Native Unit", format: "native_card", floor_cpm_usd_cents: 80 }),
      });
      setMsg("Created ad placement");
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Placement creation failed");
    }
  }

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Publisher & Advertising Portal</h1>
          <p className="subtitle">
            Clean-room <SupplyModeBadge mode="ad_network" /> onboarding, IVT-protected placements, and fail-closed payouts.
          </p>
        </div>
      </div>

      {msg && <div className="alert">{msg}</div>}

      <div className="card" style={{ marginBottom: 24 }}>
        <h3>Register Publisher Website</h3>
        <div style={{ display: "flex", gap: 10 }}>
          <input value={domain} onChange={(e) => setDomain(e.target.value)} />
          <button onClick={() => void handleRegisterSite()} style={{ whiteSpace: "nowrap" }}>
            Register Site
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Registered Sites & Ad Placements</h3>
        <table>
          <thead>
            <tr>
              <th>Domain</th>
              <th>Status</th>
              <th>Placements / Serve Endpoint</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.id}>
                <td>{s.domain_ascii}</td>
                <td>{s.status}</td>
                <td>
                  {(s.placements ?? []).map((pl) => (
                    <div key={pl.id} className="mono" style={{ fontSize: 11 }}>
                      {pl.name} ({pl.format}) -&gt; {API_BASE}/ad/serve?slot={pl.id}
                    </div>
                  ))}
                </td>
                <td>
                  {s.status === "verified" && (
                    <button className="secondary" onClick={() => void handleCreatePlacement(s.id)}>
                      + Native Slot
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
