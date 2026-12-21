"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "../../lib/api";

interface ApiKeyRow {
  id: string;
  title: string;
  key_prefix: string;
  created_at: string;
  revoked_at: string | null;
}

export default function LoginPage() {
  const [email, setEmail] = useState("founder@mudu.local");
  const [password, setPassword] = useState("SuperSecure123!");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [newKeyTitle, setNewKeyTitle] = useState("PHP SDK Client Key");
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");

  async function refreshSession() {
    try {
      const me = await apiFetch<{ user: { email: string } }>("/v1/auth/me");
      setUserEmail(me.user.email);
      const list = await apiFetch<{ items: ApiKeyRow[] }>("/v1/api-keys");
      setKeys(list.items);
    } catch {
      setUserEmail(null);
      setKeys([]);
    }
  }

  useEffect(() => {
    void refreshSession();
  }, []);

  async function handleAuth(mode: "login" | "register") {
    try {
      const res = await apiFetch<{ user: { email: string } }>(`/v1/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setUserEmail(res.user.email);
      setFeedback(`Authenticated as ${res.user.email}`);
      await refreshSession();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Auth failed");
    }
  }

  async function handleCreateKey() {
    try {
      const res = await apiFetch<{ key: { rawKey: string } }>("/v1/api-keys", {
        method: "POST",
        body: JSON.stringify({ title: newKeyTitle }),
      });
      setCreatedRawKey(res.key.rawKey);
      await refreshSession();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Key creation failed");
    }
  }

  async function handleRevoke(id: string) {
    await apiFetch(`/v1/api-keys/${id}`, { method: "DELETE" });
    await refreshSession();
  }

  return (
    <div>
      <div className="header-row">
        <div>
          <h1 className="page-title">Account & API v2 Credentials</h1>
          <p className="subtitle">Argon2id sessions and SHA-256 hashed API_KEY tokens for OpenAPI 3.1.0 /v2/* clients.</p>
        </div>
      </div>

      {feedback && <div className="alert">{feedback}</div>}

      <div className="grid-2">
        <div className="card">
          <h3>{userEmail ? `Signed in: ${userEmail}` : "Sign In or Create Account"}</h3>
          <div className="field-group">
            <label>Email</label>
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" />
          </div>
          <div className="field-group">
            <label>Password (min 8 chars)</label>
            <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => void handleAuth("login")}>Sign In</button>
            <button className="secondary" onClick={() => void handleAuth("register")}>
              Register (+2,000 Sandbox Economy Credits)
            </button>
          </div>
        </div>

        <div className="card">
          <h3>Generate Scoped /v2 API Key</h3>
          <div className="field-group">
            <label>Key Title</label>
            <input value={newKeyTitle} onChange={(e) => setNewKeyTitle(e.target.value)} />
          </div>
          <button onClick={() => void handleCreateKey()} disabled={!userEmail}>
            Create API Key
          </button>
          {createdRawKey && (
            <div className="alert mono" style={{ marginTop: 12, wordBreak: "break-all" }}>
              Save now (shown once): <strong>{createdRawKey}</strong>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h3>Issued API Keys</h3>
        <table>
          <thead>
            <tr>
              <th>Title</th>
              <th>Prefix</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td>{k.title}</td>
                <td className="mono">{k.key_prefix}...</td>
                <td>{k.revoked_at ? "Revoked" : "Active"}</td>
                <td>
                  {!k.revoked_at && (
                    <button className="danger" onClick={() => void handleRevoke(k.id)}>
                      Revoke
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
