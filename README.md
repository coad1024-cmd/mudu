# Mudu — Mode-Isolated Traffic, Testing & Advertising Platform

Clean-room TypeScript monorepo implementing the Mudu architecture specified under [`re-spec/`](./re-spec/README.md).

## Key Architectural Guarantees

- **Strict 3-Mode Telemetry Isolation (`supply_mode`)**:
  - `synthetic` (Mode A): Labelled simulation events in `telemetry_synthetic_events`.
  - `authorized_test` (Mode B): Verified-domain Playwright + HTTP journeys in `telemetry_test_runs` / `telemetry_test_samples` protected by DNS-pinning SSRF guards (`resolveAndPinSafeTarget`), private/metadata CIDR blocking, HTTP redirect re-validation, and emergency kill switches.
  - `ad_network` (Mode C): Publisher sites, placements, signed impressions/clicks, IVT filtering (`valid`/`givt`/`sivt`), Valkey token-bucket pacing, and matured earnings payouts.
- **Double-Entry Financial Ledger**: Append-only `ledger_transactions` and `ledger_entries` enforced by PostgreSQL `DEFERRABLE` zero-sum triggers, canonical lock ordering, and `1 : 2 : 3` Economy/Pro/Expert tier conversion ratios.
- **Decoupled Execution vs Settlement**: Worker timeouts/crashes in `executing_external` transition deterministically to `indeterminate_crash` (`refund_unverified` bounded by `MAX_ATTEMPTS_PER_SLOT`), while external payouts enforce `fail_closed_reconcile` (`reconciliation_required`) with zero blind retries.
- **OpenAPI 3.1.0 Public API v2 Compatibility**: `/v2/*` endpoints compatible with `sparktraffic-api-php` while enforcing single-mode or `by_supply_mode` partitioned stats.

## Monorepo Layout

- `packages/contracts`: Canonical Zod schemas, `supply_mode` stats contracts, credit conversion math, and externalized Section 8 `RuntimeParamsSchema`.
- `packages/db`: PostgreSQL 16 schema migrations, double-entry ledger, Mode A/B/C repositories, SSRF DNS-pinning guard, and KMS (`AES-256-GCM`) SEO storage.
- `apps/api`: Fastify v5 REST (`/v1/*`, `/v2/*`, `/ad/*`) and ticket-authenticated WebSocket server (`/v1/stream/projects`).
- `apps/worker-testing`: Mode A simulator, Mode B Playwright/HTTP worker with circuit breaker, and crash lease recovery sweeper.
- `apps/worker-adserver`: Mode C Valkey token-bucket pacing, IVT scorer, payout maturation, and SSRF-safe Backlink Monitoring checks.
- `apps/web`: Next.js App Router dashboard (`Overview`, `Campaigns & Tests`, `Billing & Ledger`, `Publisher Network`, `SEO & Backlinks`, `Auth & API v2 Keys`).
- `tests/integration`: Vitest integration suites running against live PostgreSQL 16 and Valkey 8.

## Quick Start

```bash
cp .env.example .env
pnpm install
docker compose up -d --wait
pnpm db:migrate
pnpm build
pnpm test
pnpm dev
```
