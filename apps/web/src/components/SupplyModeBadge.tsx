"use client";

import type { SupplyMode } from "@mudu/contracts";

const LABELS: Record<SupplyMode, string> = {
  synthetic: "Mode A · Synthetic",
  authorized_test: "Mode B · Authorized Test",
  ad_network: "Mode C · Ad Network",
};

export function SupplyModeBadge({ mode }: { mode: SupplyMode }) {
  return <span className={`badge badge-${mode}`}>{LABELS[mode]}</span>;
}
