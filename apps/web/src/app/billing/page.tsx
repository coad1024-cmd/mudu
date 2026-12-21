"use client";

import { useEffect, useState } from "react";
import { type TrafficCreditTier, convertCredits } from "@mudu/contracts";
import { apiFetch } from "../../lib/api";

export default function BillingPage() {
  const [v2, setV2] = useState<{ economy: number; professional: number; expert: number; seo_clicks: number } | null>(
    null,
  );
  const [history, setHistory] = useState<Array<{ tx_type: string; account_kind: string; bucket: string; amount_signed: number; balance_after: number; created_at: string }>>([]);
  const [fromTier, setFromTier] = useState<TrafficCreditTier>("economy");
  const [toTier, setToTier] = useState<TrafficCreditTier>("pro");
  const [credits, setCredits] = useState(100);
  const [msg, setMsg] = useState("");

  async function loadAll() {
    try {
      const [bal, hist] = await Promise.all([
        apiFetch<{ v2: { economy: number; professional: number; expert: number; seo_clicks: number } }>("/v1/billing/balances"),
        apiFetch<{ items: typeof history }>("/v1/billing/history"),
      ]);
      setV2(bal.v2);
      setHistory(hist.items);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Sign in to view billing ledger");
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleConvert() {
    try {
      await apiFetch("/v1/billing/convert-credits", {
        method: "POST",
        body: JSON.stringify({ from_tier: fromTier, to_tier: toTier, credits }),
      });
      setMsg(`Converted ${credits} ${fromTier} -> ${convertCredits(credits, fromTier, toTier)} ${toTier}`);
      await loadAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Conversion failed");
    }
  }

  const previewOut = credits > 0 ? convertCredits(credits, fromTier, toTier) : 0;

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Double-Entry Billing & Credit Ledger</h1>
          <p className="subtitle">Append-only zero-sum postings with 1 : 2 : 3 tier conversion parity.</p>
        </div>
      </div>

      {msg && <div className="alert">{msg}</div>}

      <div className="grid-3">
        <div className="card">
          <h3>Economy Available</h3>
          <div className="metric-val">{v2?.economy ?? 0}</div>
        </div>
        <div className="card">
          <h3>Professional Available</h3>
          <div className="metric-val">{v2?.professional ?? 0}</div>
        </div>
        <div className="card">
          <h3>Expert Available</h3>
          <div className="metric-val">{v2?.expert ?? 0}</div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 24 }}>
        <h3>Tier Credit Converter (1 Pro = 2 Economy, 1 Expert = 3 Economy)</h3>
        <div className="grid-3" style={{ marginBottom: 8 }}>
          <div className="field-group">
            <label>From Tier</label>
            <select value={fromTier} onChange={(e) => setFromTier(e.target.value as TrafficCreditTier)}>
              <option value="economy">economy</option>
              <option value="pro">pro</option>
              <option value="expert">expert</option>
            </select>
          </div>
          <div className="field-group">
            <label>To Tier</label>
            <select value={toTier} onChange={(e) => setToTier(e.target.value as TrafficCreditTier)}>
              <option value="economy">economy</option>
              <option value="pro">pro</option>
              <option value="expert">expert</option>
            </select>
          </div>
          <div className="field-group">
            <label>Credits (Output Preview: {previewOut})</label>
            <input type="number" min={1} value={credits} onChange={(e) => setCredits(Number(e.target.value))} />
          </div>
        </div>
        <button onClick={() => void handleConvert()}>Execute Ledger Conversion</button>
      </div>

      <div className="card">
        <h3>Immutable Ledger Postings</h3>
        <table>
          <thead>
            <tr>
              <th>Tx Type</th>
              <th>Account Kind</th>
              <th>Bucket</th>
              <th>Signed Delta</th>
              <th>Balance After</th>
            </tr>
          </thead>
          <tbody>
            {history.map((row, idx) => (
              <tr key={idx}>
                <td>{row.tx_type}</td>
                <td>{row.account_kind}</td>
                <td>{row.bucket}</td>
                <td className="mono">{row.amount_signed > 0 ? `+${row.amount_signed}` : row.amount_signed}</td>
                <td className="mono">{row.balance_after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
