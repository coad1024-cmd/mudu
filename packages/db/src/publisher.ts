import crypto from "node:crypto";
import type { Pool } from "pg";
import { type IvtStatus } from "@mudu/contracts";
import { SYSTEM_OWNER_ID, postLedgerTransaction } from "./ledger.js";
import { withTx } from "./pool.js";

export interface PublisherSiteRecord {
  id: string;
  user_id: string;
  domain_ascii: string;
  category: string;
  verification_method: "dns_txt" | "well_known";
  verification_token: string;
  status: "pending" | "verified" | "suspended";
  verified_at: Date | null;
}

export interface PayoutAttemptRecord {
  id: string;
  site_id: string;
  user_id: string;
  batch_id: string;
  idempotency_key: string;
  provider_idempotency_key: string;
  provider: string;
  amount_usd_cents: string;
  state: "pending" | "executing_external" | "succeeded" | "failed" | "indeterminate_crash" | "reconciliation_required";
  settled_tx_id: string | null;
  failure_reason: string | null;
}

export async function registerPublisherSite(
  pool: Pool,
  params: { userId: string; domain: string; category: string; method: "dns_txt" | "well_known" },
): Promise<PublisherSiteRecord> {
  const token = `mudu-pub=${crypto.randomBytes(16).toString("hex")}`;
  const res = await pool.query<PublisherSiteRecord>(
    `INSERT INTO publisher_sites (user_id, domain_ascii, category, verification_method, verification_token, status)
     VALUES ($1, $2, $3, $4, $5, 'pending')
     RETURNING *`,
    [params.userId, params.domain.toLowerCase(), params.category, params.method, token],
  );
  return res.rows[0]!;
}

export async function verifyPublisherSite(
  pool: Pool,
  params: { userId: string; siteId: string; challengeVerified?: boolean },
): Promise<PublisherSiteRecord> {
  if (!params.challengeVerified) {
    throw new Error("Publisher ownership challenge failed");
  }
  const res = await pool.query<PublisherSiteRecord>(
    `UPDATE publisher_sites SET status = 'verified', verified_at = now()
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [params.siteId, params.userId],
  );
  if (res.rows.length === 0) throw new Error("Publisher site not found");
  return res.rows[0]!;
}

export async function createAdPlacement(
  pool: Pool,
  params: { userId: string; siteId: string; name: string; format: string; floorCpmUsdCents: number; allowedCountries: string[] },
) {
  const siteCheck = await pool.query(
    "SELECT id FROM publisher_sites WHERE id = $1 AND user_id = $2 AND status = 'verified'",
    [params.siteId, params.userId],
  );
  if (siteCheck.rows.length === 0) {
    throw new Error("Publisher site must be owned and verified before creating placements");
  }
  const res = await pool.query(
    `INSERT INTO ad_placements (site_id, name, format, floor_cpm_usd_cents, allowed_countries)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [params.siteId, params.name, params.format, params.floorCpmUsdCents, params.allowedCountries],
  );
  return res.rows[0]!;
}

export function classifyClickIvt(params: {
  isBotUa?: boolean;
  isWebdriver?: boolean;
  isDatacenterAsn?: boolean;
  clickRenderMs?: number;
  minClickRenderMs: number;
  subnetBurstCount: number;
  subnetBurstCap: number;
  selfClickPublisher: boolean;
}): { ivtStatus: IvtStatus; reason: string | null } {
  if (params.isBotUa) return { ivtStatus: "givt", reason: "Known bot / empty User-Agent" };
  if (params.selfClickPublisher) return { ivtStatus: "sivt", reason: "Self-click by publisher owner" };
  if (params.isWebdriver) return { ivtStatus: "sivt", reason: "Automated WebDriver signature" };
  if (params.isDatacenterAsn) return { ivtStatus: "sivt", reason: "Datacenter/hosting ASN source" };
  if (params.clickRenderMs !== undefined && params.clickRenderMs < params.minClickRenderMs) {
    return { ivtStatus: "sivt", reason: `Click-to-render (${params.clickRenderMs}ms) below IVT_MIN_CLICK_RENDER_MS` };
  }
  if (params.subnetBurstCount > params.subnetBurstCap) {
    return { ivtStatus: "sivt", reason: `Subnet burst (${params.subnetBurstCount}) exceeds IVT_SUBNET_BURST_CAP_PER_WINDOW` };
  }
  return { ivtStatus: "valid", reason: null };
}

export async function recordAdImpression(
  pool: Pool,
  params: { placementId: string; projectId: string; countryCode?: string; device: string; hmacSecret: string },
) {
  const impId = crypto.randomUUID();
  const tokenHmac = crypto
    .createHmac("sha256", params.hmacSecret)
    .update(`${impId}:${params.placementId}:${params.projectId}`)
    .digest("hex");

  const res = await pool.query(
    `INSERT INTO ad_impressions (id, placement_id, project_id, supply_mode, country_code, device, token_hmac, expires_at)
     SELECT $1, $2, p.id, 'ad_network', $3, $4, $5, now() + interval '15 minutes'
     FROM projects p WHERE p.id = $6 AND p.supply_mode = 'ad_network' AND p.status = 'active'
     RETURNING *`,
    [impId, params.placementId, params.countryCode ?? null, params.device, tokenHmac, params.projectId],
  );
  if (res.rows.length === 0) throw new Error("Eligible active ad_network campaign not found");
  return res.rows[0]!;
}

/**
 * Settles a valid Mode C click cleanly via atomic double-entry ledger postings:
 * advertiser reserved_hold (usd_cents) -> platform_revenue + publisher_pending.
 * GIVT/SIVT clicks record 0 spend and 0 publisher earnings.
 */
export async function settleAdClick(
  pool: Pool,
  params: {
    impressionTokenHmac: string;
    ivtStatus: IvtStatus;
    ivtReason: string | null;
    clickRenderMs?: number;
    cpcUsdCents: number;
    platformTakeRatePct?: number;
    eventId?: string;
    bucketDate?: string;
  },
) {
  const takeRate = params.platformTakeRatePct ?? 30;
  return withTx(pool, async (client) => {
    const impRes = await client.query<{
      id: string;
      placement_id: string;
      project_id: string;
      advertiser_id: string;
      site_id: string;
      publisher_user_id: string;
    }>(
      `SELECT i.id, i.placement_id, i.project_id, p.user_id AS advertiser_id,
              pl.site_id, ps.user_id AS publisher_user_id
       FROM ad_impressions i
       JOIN projects p ON p.id = i.project_id
       JOIN ad_placements pl ON pl.id = i.placement_id
       JOIN publisher_sites ps ON ps.id = pl.site_id
       WHERE i.token_hmac = $1 FOR UPDATE`,
      [params.impressionTokenHmac],
    );
    const imp = impRes.rows[0];
    if (!imp) throw new Error("Impression token not found");

    const clickIns = await client.query<{ id: string }>(
      `INSERT INTO ad_clicks (impression_id, placement_id, project_id, supply_mode, ivt_status, ivt_reason, click_render_ms)
       VALUES ($1, $2, $3, 'ad_network', $4, $5, $6)
       ON CONFLICT (impression_id) DO NOTHING
       RETURNING id`,
      [imp.id, imp.placement_id, imp.project_id, params.ivtStatus, params.ivtReason, params.clickRenderMs ?? null],
    );
    if (clickIns.rows.length === 0) {
      return { deduplicated: true, ivtStatus: params.ivtStatus, advertiserCharged: 0, publisherEarned: 0 };
    }
    const clickId = clickIns.rows[0]!.id;

    if (params.ivtStatus !== "valid") {
      return { deduplicated: false, ivtStatus: params.ivtStatus, advertiserCharged: 0, publisherEarned: 0 };
    }

    const platformFee = Math.floor((params.cpcUsdCents * takeRate) / 100);
    const publisherShare = params.cpcUsdCents - platformFee;
    const eventId = params.eventId ?? crypto.randomUUID();
    const bucketDate = params.bucketDate ?? new Date().toISOString().slice(0, 10);

    await client.query(
      `INSERT INTO ad_verified_visits (
         click_id, project_id, supply_mode, event_id, bucket_date,
         advertiser_units_spent, platform_fee_units, publisher_earned_units
       )
       VALUES ($1, $2, 'ad_network', $3, $4::date, $5, $6, $7)`,
      [clickId, imp.project_id, eventId, bucketDate, params.cpcUsdCents, platformFee, publisherShare],
    );

    const postings = [
      {
        ownerType: "user" as const,
        ownerId: imp.advertiser_id,
        accountKind: "reserved_hold" as const,
        bucket: "usd_cents" as const,
        amountSigned: -params.cpcUsdCents,
      },
      ...(platformFee > 0
        ? [
            {
              ownerType: "system" as const,
              ownerId: SYSTEM_OWNER_ID,
              accountKind: "platform_revenue" as const,
              bucket: "usd_cents" as const,
              amountSigned: platformFee,
            },
          ]
        : []),
      ...(publisherShare > 0
        ? [
            {
              ownerType: "publisher" as const,
              ownerId: imp.site_id,
              accountKind: "publisher_pending" as const,
              bucket: "usd_cents" as const,
              amountSigned: publisherShare,
            },
          ]
        : []),
    ];

    await postLedgerTransaction(client, {
      idempotencyKey: `ad_visit:${clickId}`,
      txType: "settlement",
      referenceType: "ad_click",
      referenceId: clickId,
      postings,
    });

    return {
      deduplicated: false,
      ivtStatus: "valid" as const,
      advertiserCharged: params.cpcUsdCents,
      platformFee,
      publisherEarned: publisherShare,
    };
  });
}

export async function maturePublisherEarnings(pool: Pool, holdDays: number): Promise<number> {
  return withTx(pool, async (client) => {
    const due = await client.query<{ id: string; site_id: string; publisher_earned_units: string }>(
      `SELECT v.id, pl.site_id, v.publisher_earned_units
       FROM ad_verified_visits v
       JOIN ad_clicks c ON c.id = v.click_id
       JOIN ad_placements pl ON pl.id = c.placement_id
       WHERE v.matured = false AND v.created_at <= now() - ($1 || ' days')::interval
       FOR UPDATE OF v`,
      [String(holdDays)],
    );
    for (const row of due.rows) {
      const amt = Number(row.publisher_earned_units);
      if (amt > 0) {
        await postLedgerTransaction(client, {
          idempotencyKey: `mature:${row.id}`,
          txType: "publisher_maturation",
          referenceType: "ad_verified_visit",
          referenceId: row.id,
          postings: [
            {
              ownerType: "publisher",
              ownerId: row.site_id,
              accountKind: "publisher_pending",
              bucket: "usd_cents",
              amountSigned: -amt,
            },
            {
              ownerType: "publisher",
              ownerId: row.site_id,
              accountKind: "publisher_available",
              bucket: "usd_cents",
              amountSigned: amt,
            },
          ],
        });
      }
      await client.query("UPDATE ad_verified_visits SET matured = true, matured_at = now() WHERE id = $1", [row.id]);
    }
    return due.rows.length;
  });
}

export async function createPublisherPayoutAttempt(
  pool: Pool,
  params: { userId: string; siteId: string; amountUsdCents: number; provider: string; batchId?: string },
): Promise<PayoutAttemptRecord> {
  const batchId = params.batchId ?? crypto.randomUUID();
  const idempotencyKey = `payout:${batchId}`;
  const providerKey = `prov_payout_${batchId}`;

  return withTx(pool, async (client) => {
    const siteCheck = await client.query(
      "SELECT id FROM publisher_sites WHERE id = $1 AND user_id = $2",
      [params.siteId, params.userId],
    );
    if (siteCheck.rows.length === 0) throw new Error("Publisher site not owned by user");

    // Lock publisher_available -> reserve into reserved_hold while payout is in flight
    await postLedgerTransaction(client, {
      idempotencyKey: `${idempotencyKey}:reserve`,
      txType: "reserve",
      referenceType: "payout_attempt",
      referenceId: batchId,
      postings: [
        {
          ownerType: "publisher",
          ownerId: params.siteId,
          accountKind: "publisher_available",
          bucket: "usd_cents",
          amountSigned: -params.amountUsdCents,
        },
        {
          ownerType: "publisher",
          ownerId: params.siteId,
          accountKind: "reserved_hold",
          bucket: "usd_cents",
          amountSigned: params.amountUsdCents,
        },
      ],
    });

    const ins = await client.query<PayoutAttemptRecord>(
      `INSERT INTO payout_attempts (
         site_id, user_id, batch_id, idempotency_key, provider_idempotency_key,
         provider, amount_usd_cents, state
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING *`,
      [params.siteId, params.userId, batchId, idempotencyKey, providerKey, params.provider, params.amountUsdCents],
    );
    return ins.rows[0]!;
  });
}

/**
 * External payout crash guardrail (`fail_closed_reconcile`):
 * Zero blind retries once executing_external begins; crash immediately sets `reconciliation_required`.
 */
export async function executePublisherPayoutDispatch(
  pool: Pool,
  params: {
    attemptId: string;
    dispatchTransfer: (attempt: PayoutAttemptRecord) => Promise<{ ok: boolean; externalError?: string }>;
  },
): Promise<PayoutAttemptRecord> {
  const marked = await withTx(pool, async (client) => {
    const res = await client.query<PayoutAttemptRecord>("SELECT * FROM payout_attempts WHERE id = $1 FOR UPDATE", [params.attemptId]);
    const row = res.rows[0];
    if (!row) throw new Error("Payout attempt not found");
    if (row.state !== "pending") {
      throw new Error(`Refusing duplicate payout dispatch: attempt is already in state '${row.state}' (fail_closed_reconcile)`);
    }
    const upd = await client.query<PayoutAttemptRecord>(
      "UPDATE payout_attempts SET state = 'executing_external', updated_at = now() WHERE id = $1 RETURNING *",
      [row.id],
    );
    return upd.rows[0]!;
  });

  try {
    const outcome = await params.dispatchTransfer(marked);
    return await reconcilePublisherPayout(pool, {
      attemptId: marked.id,
      confirmedPaid: outcome.ok,
      reason: outcome.externalError,
    });
  } catch (err) {
    // Crash or socket drop mid-external call -> fail_closed_reconcile (NEVER blind-retry)
    const msg = err instanceof Error ? err.message : String(err);
    const failClosed = await pool.query<PayoutAttemptRecord>(
      `UPDATE payout_attempts
       SET state = 'reconciliation_required',
           failure_reason = $2,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [marked.id, `indeterminate_crash -> reconciliation_required: ${msg}`],
    );
    return failClosed.rows[0]!;
  }
}

export async function reconcilePublisherPayout(
  pool: Pool,
  params: { attemptId: string; confirmedPaid: boolean; reason?: string },
): Promise<PayoutAttemptRecord> {
  return withTx(pool, async (client) => {
    const res = await client.query<PayoutAttemptRecord>("SELECT * FROM payout_attempts WHERE id = $1 FOR UPDATE", [params.attemptId]);
    const row = res.rows[0];
    if (!row) throw new Error("Payout attempt not found");
    if (row.state === "succeeded" || row.state === "failed") return row;

    const amt = Number(row.amount_usd_cents);
    const tx = await postLedgerTransaction(client, {
      idempotencyKey: `${row.idempotency_key}:final`,
      txType: params.confirmedPaid ? "publisher_payout" : "refund",
      referenceType: "payout_attempt",
      referenceId: row.id,
      postings: params.confirmedPaid
        ? [
            {
              ownerType: "publisher",
              ownerId: row.site_id,
              accountKind: "reserved_hold",
              bucket: "usd_cents",
              amountSigned: -amt,
            },
            {
              ownerType: "system",
              ownerId: SYSTEM_OWNER_ID,
              accountKind: "stripe_clearing",
              bucket: "usd_cents",
              amountSigned: amt,
            },
          ]
        : [
            {
              ownerType: "publisher",
              ownerId: row.site_id,
              accountKind: "reserved_hold",
              bucket: "usd_cents",
              amountSigned: -amt,
            },
            {
              ownerType: "publisher",
              ownerId: row.site_id,
              accountKind: "publisher_available",
              bucket: "usd_cents",
              amountSigned: amt,
            },
          ],
    });

    const upd = await client.query<PayoutAttemptRecord>(
      `UPDATE payout_attempts
       SET state = $2,
           settled_tx_id = $3,
           failure_reason = COALESCE($4, failure_reason),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [row.id, params.confirmedPaid ? "succeeded" : "failed", tx.transactionId, params.reason ?? null],
    );
    return upd.rows[0]!;
  });
}
