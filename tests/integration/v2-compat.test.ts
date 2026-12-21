import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ProjectStatsResponseSchema,
  RealtimeStatsResponseSchema,
} from "@mudu/contracts";
import {
  createOrResetVerifiedDomain,
  grantUserCredits,
  recordAuthorizedTestSample,
  recordSyntheticTelemetry,
  verifyDomainOwnership,
} from "@mudu/db";
import { createTestHarness } from "./helpers.js";

describe("OpenAPI 3.1.0 Public /v2 Compatibility & Anti-Mixing Stats Contracts", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("enforces /v2 auth, CRUD, demo check, and immutable supply_mode", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey();
    await grantUserCredits(harness.pool, {
      idempotencyKey: `v2:${user.id}`,
      userId: user.id,
      bucket: "economy",
      amount: 1000,
    });

    const unauth = await harness.app.inject({ method: "GET", url: "/v2/balance" });
    expect(unauth.statusCode).toBe(401);

    const bal = await harness.app.inject({
      method: "GET",
      url: "/v2/balance",
      headers: { API_KEY: rawApiKey },
    });
    expect(bal.statusCode).toBe(200);
    expect(bal.json()).toEqual({
      economy: 1000,
      professional: 0,
      expert: 0,
      seo_clicks: 0,
      backlinks: 0,
    });

    const ssrfDemo = await harness.app.inject({
      method: "GET",
      url: "/v2/is-demo-allowed?url=http://169.254.169.254/latest/meta-data/",
      headers: { API_KEY: rawApiKey },
    });
    expect(ssrfDemo.statusCode).toBe(400);
    expect(ssrfDemo.json().method).toBe("is-demo-allowed");

    const add = await harness.app.inject({
      method: "POST",
      url: "/v2/add-website-traffic-project",
      headers: { API_KEY: rawApiKey },
      payload: {
        title: "SDK V2 Smoke",
        "urls-1": "https://93.184.216.34/",
        speed: 500,
        supply_mode: "synthetic",
        auto_renew: "true",
      },
    });
    expect(add.statusCode).toBe(200);
    const projectUniqueId = add.json()["new-id"] as string;
    expect(projectUniqueId).toMatch(/^md_/);

    const fetched = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project?unique_id=${projectUniqueId}`,
      headers: { API_KEY: rawApiKey },
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().supply_mode).toBe("synthetic");
    expect(fetched.json().auto_renew).toBe("true");

    const mutateModeAttempt = await harness.app.inject({
      method: "POST",
      url: "/v2/modify-website-traffic-project",
      headers: { API_KEY: rawApiKey },
      payload: {
        unique_id: projectUniqueId,
        supply_mode: "ad_network",
      },
    });
    expect(mutateModeAttempt.statusCode).toBe(400);

    const validMod = await harness.app.inject({
      method: "POST",
      url: "/v2/modify-website-traffic-project",
      headers: { API_KEY: rawApiKey },
      payload: {
        unique_id: projectUniqueId,
        title: "Updated SDK Title",
      },
    });
    expect(validMod.statusCode).toBe(200);
    expect(validMod.json()).toEqual({ status: "ok" });

    const listFiltered = await harness.app.inject({
      method: "POST",
      url: "/v2/get-all-website-traffic-projects?supply_mode=synthetic",
      headers: { API_KEY: rawApiKey },
      payload: {
        filters: [{ field: "title", operator: "contain", value: "Updated SDK" }],
      },
    });
    expect(listFiltered.statusCode).toBe(200);
    expect(listFiltered.json()).toContain(projectUniqueId);
  });

  it("strictly partitions account-wide stats by_supply_mode and rejects conflicts", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey();
    const today = new Date().toISOString().slice(0, 10);

    // 1. Mode A synthetic project
    const synRes = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        title: "Mode A Synth",
        supply_mode: "synthetic",
        urls_1: ["https://93.184.216.34/"],
      },
    });
    const synProj = synRes.json().project;
    const dupId = crypto.randomUUID();
    const r1 = await recordSyntheticTelemetry(harness.pool, {
      projectId: synProj.id,
      eventId: dupId,
      bucketDate: today,
      hits: 20,
      visits: 10,
    });
    const r2 = await recordSyntheticTelemetry(harness.pool, {
      projectId: synProj.id,
      eventId: dupId,
      bucketDate: today,
      hits: 20,
      visits: 10,
    });
    expect(r1.inserted).toBe(true);
    expect(r2.inserted).toBe(false); // Deduplicated identical event_id

    // 2. Mode B authorized_test project with verified domain
    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "owned-probe.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 90,
      lookupChallenge: async () => true,
    });
    const authRes = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        title: "Mode B Auth Test",
        supply_mode: "authorized_test",
        verified_domain_id: dom.id,
        urls_1: ["https://owned-probe.example/"],
      },
    });
    const authProj = authRes.json().project;
    await recordAuthorizedTestSample(harness.pool, {
      projectId: authProj.id,
      eventId: crypto.randomUUID(),
      bucketDate: today,
      hits: 4,
      visits: 2,
      durationMs: 250,
      httpStatus: 200,
    });

    // Single-mode stats require matching supply_mode
    const single = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project-stats?unique_id=${synProj.unique_key}&from=${today}&to=${today}`,
      headers: { API_KEY: rawApiKey },
    });
    expect(single.statusCode).toBe(200);
    const parsedSingle = ProjectStatsResponseSchema.parse(single.json());
    expect("supply_mode" in parsedSingle && parsedSingle.supply_mode).toBe("synthetic");
    if ("supply_mode" in parsedSingle) {
      expect(parsedSingle.series[0]?.visits).toBe(10);
    }

    // Mismatched supply_mode fails 400
    const conflict = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project-stats?unique_id=${synProj.unique_key}&supply_mode=authorized_test&from=${today}&to=${today}`,
      headers: { API_KEY: rawApiKey },
    });
    expect(conflict.statusCode).toBe(400);

    // Unsupported supply_mode fails 400
    const bogus = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project-stats?supply_mode=bot_mode&from=${today}&to=${today}`,
      headers: { API_KEY: rawApiKey },
    });
    expect(bogus.statusCode).toBe(400);

    // Account-wide stats (neither unique_id nor supply_mode) partitions cleanly by_supply_mode
    const acctStats = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project-stats?from=${today}&to=${today}`,
      headers: { API_KEY: rawApiKey },
    });
    expect(acctStats.statusCode).toBe(200);
    const body = acctStats.json();
    const parsedPart = ProjectStatsResponseSchema.parse(body);
    expect("partition_mode" in parsedPart).toBe(true);
    expect(body.hits).toBeUndefined();
    expect(body.visits).toBeUndefined();
    expect(body.series).toBeUndefined();
    expect(body.by_supply_mode.synthetic.series[0].visits).toBe(10);
    expect(body.by_supply_mode.authorized_test.series[0].visits).toBe(2);

    const rtAcct = await harness.app.inject({
      method: "POST",
      url: `/v2/get-website-traffic-project-realtime-stats`,
      headers: { API_KEY: rawApiKey },
    });
    expect(rtAcct.statusCode).toBe(200);
    const rtParsed = RealtimeStatsResponseSchema.parse(rtAcct.json());
    expect("partition_mode" in rtParsed).toBe(true);

    // WebSocket single-use ticket issuance, live frame streaming, and replay close
    await harness.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = harness.app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const ticketRes = await harness.app.inject({
      method: "POST",
      url: "/v1/ws/ticket",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {},
    });
    expect(ticketRes.statusCode).toBe(200);
    const ticketBody = ticketRes.json() as { ticket: string; expires_in_sec: number };
    expect(ticketBody.ticket).toMatch(/^[0-9a-f]{48}$/);
    expect(ticketBody.expires_in_sec).toBe(harness.runtimeParams.WS_TICKET_TTL_SEC);

    const received: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/stream/projects?ticket=${ticketBody.ticket}`);
      ws.onmessage = async (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        received.push(msg);
        if (msg.event === "connected") {
          await harness.app.inject({
            method: "POST",
            url: `/v1/projects/${synProj.id}/simulate`,
            headers: { Authorization: `Bearer ${rawApiKey}` },
            payload: { hits: 5, visits: 3 },
          });
        } else if (msg.event === "realtime.updated") {
          ws.close();
          resolve();
        }
      };
      ws.onerror = () => reject(new Error("WebSocket error"));
    });
    const rtFrame = received.find((m) => m.event === "realtime.updated");
    expect(rtFrame?.supply_mode).toBe("synthetic");

    // Reusing the same one-time ticket must close with policy code 1008
    const replayCode = await new Promise<number>((resolve) => {
      const ws2 = new WebSocket(`ws://127.0.0.1:${port}/v1/stream/projects?ticket=${ticketBody.ticket}`);
      ws2.onclose = (ev) => resolve(ev.code);
    });
    expect(replayCode).toBe(1008);
  });
});
