import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createBacklinkMonitor,
  createPublisherPayoutAttempt,
  decryptSecretAesGcm,
  executePublisherPayoutDispatch,
  getUserBucketBalance,
  grantUserCredits,
  maturePublisherEarnings,
  reconcilePublisherPayout,
  recordAdImpression,
  reserveUserCredits,
  saveGscConnection,
  settleAdClick,
} from "@mudu/db";
import { allocatePacingToken, checkBacklinkMonitorTarget, evaluateAdClickIvt } from "../../apps/worker-adserver/src/index.js";
import { createTestHarness } from "./helpers.js";

describe("Mode C Publisher Network, IVT Rejection, Fail-Closed Payouts, & SEO Monitoring", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("isolates publisher tenants, blocks SIVT clicks, conserves ad spend across clicks, and prevents duplicate crashed payouts", async () => {
    const adv = await harness.createUserWithKey("advertiser");
    const pubA = await harness.createUserWithKey("publisher");
    const pubB = await harness.createUserWithKey("publisher");

    // Advertiser funds usd_cents and reserves campaign hold
    await grantUserCredits(harness.pool, {
      idempotencyKey: `adv:${adv.user.id}`,
      userId: adv.user.id,
      bucket: "usd_cents",
      amount: 10000,
    });
    await reserveUserCredits(harness.pool, {
      idempotencyKey: `adv-hold:${adv.user.id}`,
      userId: adv.user.id,
      bucket: "usd_cents",
      amount: 10000,
      referenceId: "mode-c-budget",
    });

    const campRes = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${adv.rawApiKey}` },
      payload: {
        title: "Mode C Native Campaign",
        supply_mode: "ad_network",
        urls_1: ["https://93.184.216.34/landing"],
      },
    });
    const campaignId = campRes.json().project.id as string;

    // Publisher A registers & verifies site
    const siteRes = await harness.app.inject({
      method: "POST",
      url: "/v1/publishers/sites",
      headers: { Authorization: `Bearer ${pubA.rawApiKey}` },
      payload: { domain: `pub-${crypto.randomBytes(4).toString("hex")}.example`, category: "tech" },
    });
    const siteA = siteRes.json().site;
    await harness.app.inject({
      method: "POST",
      url: `/v1/publishers/sites/${siteA.id}/verify`,
      headers: { Authorization: `Bearer ${pubA.rawApiKey}` },
      payload: {},
    });

    // Cross-tenant isolation: Publisher B cannot create placements on Publisher A's site
    const crossTenant = await harness.app.inject({
      method: "POST",
      url: `/v1/publishers/sites/${siteA.id}/placements`,
      headers: { Authorization: `Bearer ${pubB.rawApiKey}` },
      payload: { name: "Hijack", format: "native_card" },
    });
    expect(crossTenant.statusCode).toBe(400);

    const plRes = await harness.app.inject({
      method: "POST",
      url: `/v1/publishers/sites/${siteA.id}/placements`,
      headers: { Authorization: `Bearer ${pubA.rawApiKey}` },
      payload: { name: "Footer Native Card", format: "native_card", floor_cpm_usd_cents: 100 },
    });
    const placement = plRes.json().placement;

    // SIVT click (WebDriver / fast synthetic timing < IVT_MIN_CLICK_RENDER_MS) -> 0 spend, 0 earnings
    const badImp = await recordAdImpression(harness.pool, {
      placementId: placement.id,
      projectId: campaignId,
      device: "desktop",
      hmacSecret: "secret",
    });
    const sivtScore = await evaluateAdClickIvt({
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      subnetPrefix: "198.51.100",
      isWebdriver: true,
      clickRenderMs: 40,
      selfClickPublisher: false,
    });
    expect(sivtScore.ivtStatus).toBe("sivt");
    const sivtRes = await settleAdClick(harness.pool, {
      impressionTokenHmac: badImp.token_hmac,
      ivtStatus: sivtScore.ivtStatus,
      ivtReason: sivtScore.reason,
      cpcUsdCents: 100,
    });
    expect(sivtRes.advertiserCharged).toBe(0);
    expect(sivtRes.publisherEarned).toBe(0);

    // Conserve spend == platform_fee + publisher_earned across 25 valid clicks
    let sumSpent = 0;
    let sumPlatform = 0;
    let sumPub = 0;
    for (let i = 0; i < 25; i++) {
      const imp = await recordAdImpression(harness.pool, {
        placementId: placement.id,
        projectId: campaignId,
        device: "mobile",
        hmacSecret: "secret",
      });
      const valid = await settleAdClick(harness.pool, {
        impressionTokenHmac: imp.token_hmac,
        ivtStatus: "valid",
        ivtReason: null,
        clickRenderMs: 1200,
        cpcUsdCents: 100,
      });
      sumSpent += valid.advertiserCharged;
      sumPlatform += valid.platformFee ?? 0;
      sumPub += valid.publisherEarned ?? 0;
    }
    expect(sumSpent).toBe(2500);
    expect(sumSpent).toBe(sumPlatform + sumPub);
    expect(await getUserBucketBalance(harness.pool, adv.user.id, "reserved_hold", "usd_cents")).toBe(7500);

    // Age visits beyond PUBLISHER_EARNINGS_HOLD_DAYS and mature into publisher_available
    await harness.pool.query(
      "UPDATE ad_verified_visits SET created_at = now() - interval '8 days' WHERE project_id = $1",
      [campaignId],
    );
    const maturedCount = await maturePublisherEarnings(harness.pool, harness.runtimeParams.PUBLISHER_EARNINGS_HOLD_DAYS);
    expect(maturedCount).toBe(25);

    // Simulate payout gateway crash mid-transfer -> reconciliation_required with zero duplicate dispatch
    const payoutAttempt = await createPublisherPayoutAttempt(harness.pool, {
      userId: pubA.user.id,
      siteId: siteA.id,
      amountUsdCents: sumPub,
      provider: "stripe_connect",
    });

    let dispatchCalls = 0;
    const crashed = await executePublisherPayoutDispatch(harness.pool, {
      attemptId: payoutAttempt.id,
      dispatchTransfer: async () => {
        dispatchCalls += 1;
        throw new Error("Socket hang up after transfer POST");
      },
    });
    expect(dispatchCalls).toBe(1);
    expect(crashed.state).toBe("reconciliation_required");

    // Refuses blind retry while in reconciliation_required
    await expect(
      executePublisherPayoutDispatch(harness.pool, {
        attemptId: payoutAttempt.id,
        dispatchTransfer: async () => {
          dispatchCalls += 1;
          return { ok: true };
        },
      }),
    ).rejects.toThrow(/fail_closed_reconcile/);
    expect(dispatchCalls).toBe(1);

    // Explicit reconciliation settles cleanly
    const reconciled = await reconcilePublisherPayout(harness.pool, {
      attemptId: payoutAttempt.id,
      confirmedPaid: true,
    });
    expect(reconciled.state).toBe("succeeded");

    // Valkey pacing test
    const paceProj = `pace-${crypto.randomBytes(4).toString("hex")}`;
    const p1 = await allocatePacingToken({
      redis: harness.redis,
      runtimeParams: harness.runtimeParams,
      projectId: paceProj,
      dailyBudgetTokens: 288,
    });
    expect(p1.allowed).toBe(true);

    // SEO AES-256-GCM & Backlink Monitoring checks
    const masterKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    await saveGscConnection(harness.pool, {
      userId: adv.user.id,
      siteUrl: "https://mudu.example/",
      refreshToken: "1//gsc-super-secret-refresh-token",
      masterKeyHex: masterKey,
    });
    const rawRow = await harness.pool.query<{ refresh_token_ciphertext: string; iv: string; auth_tag: string }>(
      "SELECT refresh_token_ciphertext, iv, auth_tag FROM gsc_connections WHERE user_id = $1",
      [adv.user.id],
    );
    expect(rawRow.rows[0]!.refresh_token_ciphertext).not.toContain("gsc-super-secret");
    expect(
      decryptSecretAesGcm(
        {
          ciphertext: rawRow.rows[0]!.refresh_token_ciphertext,
          iv: rawRow.rows[0]!.iv,
          authTag: rawRow.rows[0]!.auth_tag,
        },
        masterKey,
      ),
    ).toBe("1//gsc-super-secret-refresh-token");

    const mon = await createBacklinkMonitor(harness.pool, {
      userId: adv.user.id,
      sourceUrl: "https://93.184.216.34/blog",
      expectedTargetUrl: "https://mudu.example/app",
    });
    const checked = await checkBacklinkMonitorTarget({
      pool: harness.pool,
      monitorId: mon.id,
      expectedTargetUrl: "https://mudu.example/app",
      runtimeParams: harness.runtimeParams,
      fetcher: async () => ({
        status: 200,
        html: '<p>Check <a href="https://mudu.example/app" rel="noopener">Mudu Platform</a></p>',
      }),
    });
    expect(checked.last_status).toBe("healthy");
  });
});
