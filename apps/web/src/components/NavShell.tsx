"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, CreditCard, Globe, KeyRound, LayoutDashboard, Radio, Search, ShieldCheck } from "lucide-react";

const LINKS = [
  { href: "/", label: "Overview & Telemetry", icon: LayoutDashboard },
  { href: "/campaigns", label: "Campaigns & Tests", icon: Activity },
  { href: "/eval", label: "GA4 Eval Lab", icon: ShieldCheck },
  { href: "/billing", label: "Billing & Ledger", icon: CreditCard },
  { href: "/publishers", label: "Publisher Network", icon: Globe },
  { href: "/seo", label: "SEO & Backlinks", icon: Search },
  { href: "/login", label: "Auth & API v2 Keys", icon: KeyRound },
];

export function NavShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="layout-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">M</div>
          <div>
            <div>Mudu Platform</div>
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 500 }}>
              Mode-Isolated Control Plane
            </div>
          </div>
        </div>
        <nav className="nav-list">
          {LINKS.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className={`nav-item ${pathname === href ? "active" : ""}`}>
              <Icon size={16} />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
        <div style={{ marginTop: "auto", fontSize: 12, color: "var(--muted)" }} className="card">
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6, color: "var(--text)" }}>
            <Radio size={14} /> <strong>Isolation Policy</strong>
          </div>
          Simulated, authorized testing, and ad-network metrics are stored in separate PostgreSQL tables keyed by immutable{" "}
          <code className="mono">supply_mode</code>.
        </div>
      </aside>
      <main className="main-pane">{children}</main>
    </div>
  );
}
