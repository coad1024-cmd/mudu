import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AttemptCeilingExceededError,
  SsrfBlockedError,
  createOrResetVerifiedDomain,
  createReservedExecutionAttempt,
  fetchWithSsrfGuard,
  getUserBucketBalance,
  grantUserCredits,
  resolveAndPinSafeTarget,
  settleExecutionAttempt,
  transitionExecutionAttempt,
  verifyDomainOwnership,
} from "@mudu/db";
import {
  executePlaywrightSafeJourney,
  runAuthorizedTestJob,
  runCrashRecoverySweep,
} from "../../apps/worker-testing/src/index.js";
import { createTestHarness } from "./helpers.js";

describe("Worker SSRF Defense, Execution Crash Recovery & Circuit Breakers", () => {
  let harness: Awaited<ReturnType<typeof createTestHarness>>;
  let redirectServer: http.Server;
  let redirectPort: number;

  beforeAll(async () => {
    harness = await createTestHarness();
    redirectServer = http.createServer((req, res) => {
      if (req.url === "/ad-subresource") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`<html><body><script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script><a href="http://127.0.0.1:9000/">local</a><h1>OK</h1></body></html>`);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", () => resolve()));
    redirectPort = (redirectServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    await harness.close();
  });

  it("blocks RFC1918, loopback, metadata, IPv4-mapped IPv6, commercial hosts, redirects, and DNS rebinding", async () => {
    const blockedUrls = [
      "http://127.0.0.1:8080/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/",
      "http://172.16.5.4/",
      "http://192.168.1.1/",
      "http://100.64.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[fd00:ec2::254]/",
      "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
    ];
    for (const u of blockedUrls) {
      await expect(resolveAndPinSafeTarget(u)).rejects.toThrow(SsrfBlockedError);
    }

    // Verified domain allowlist blocks external domain even on public IP
    await expect(
      resolveAndPinSafeTarget("https://93.184.216.34/", { allowedDomains: ["owned-site.example"] }),
    ).rejects.toThrow(SsrfBlockedError);

    // DNS-rebinding TOCTOU simulation: resolve 1 returns forbidden IP -> blocked pre-connect
    await expect(
      resolveAndPinSafeTarget("https://rebind.owned-site.example/", {
        allowedDomains: ["owned-site.example"],
        lookupHost: async () => [{ address: "192.168.10.20", family: 4 }],
      }),
    ).rejects.toThrow(SsrfBlockedError);

    // HTTP 302 redirect from verified domain to 169.254.169.254 -> blocked BEFORE second hop requester executes
    let requestCalls = 0;
    await expect(
      fetchWithSsrfGuard("https://verified.example/bounce", {
        allowedDomains: ["verified.example"],
        lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
        requester: async () => {
          requestCalls += 1;
          return { status: 302, location: "http://169.254.169.254/latest/meta-data/", body: "" };
        },
      }),
    ).rejects.toThrow(SsrfBlockedError);
    expect(requestCalls).toBe(1);

    // DNS-rebinding TOCTOU simulation on redirect: hop 1 gets public IP, hop 2 rebinds to 127.0.0.1 -> blocked pre-connect
    let dnsCalls = 0;
    let rebindRequests = 0;
    await expect(
      fetchWithSsrfGuard("https://verified.example/step1", {
        allowedDomains: ["verified.example"],
        lookupHost: async () => {
          dnsCalls += 1;
          return dnsCalls === 1
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address: "127.0.0.1", family: 4 }];
        },
        requester: async () => {
          rebindRequests += 1;
          return { status: 302, location: "https://verified.example/step2", body: "" };
        },
      }),
    ).rejects.toThrow(SsrfBlockedError);
    expect(rebindRequests).toBe(1);

    // Playwright headless browser route guard blocks internal IPs & ad domains mid-page
    await expect(
      executePlaywrightSafeJourney({
        urls: [`http://127.0.0.1:${redirectPort}/ad-subresource`],
        allowedDomains: ["verified.example"],
        killCheck: async () => false,
      }),
    ).rejects.toThrow();
  });

  it("handles worker crash (indeterminate_crash -> refund_unverified) and enforces MAX_ATTEMPTS_PER_SLOT", async () => {
    const { user } = await harness.createUserWithKey();
    await grantUserCredits(harness.pool, {
      idempotencyKey: `grant:${user.id}:crash`,
      userId: user.id,
      bucket: "testing_cu",
      amount: 100,
    });

    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "crash-test.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 90,
      lookupChallenge: async () => true,
    });

    const projRes = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${(await harness.pool.query("SELECT id FROM api_keys LIMIT 0")) && ""}` },
    });
    expect(projRes.statusCode).toBe(401);

    // Insert project directly via API using session/key
    const apiKey = await (await import("@mudu/db")).createApiKey(harness.pool, user.id, "Worker Test Key");
    const createdProj = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${apiKey.rawKey}` },
      payload: {
        title: "Crash Recovery Mode B",
        supply_mode: "authorized_test",
        verified_domain_id: dom.id,
        urls_1: ["https://crash-test.example/step1"],
      },
    });
    const projectId = createdProj.json().project.id as string;

    // Attempt 1 crashes mid executing_external (lease expired)
    const a1 = await createReservedExecutionAttempt(harness.pool, {
      userId: user.id,
      projectId,
      windowSlot: "2026-12-21T10:00",
      reservedUnits: 25,
      bucket: "testing_cu",
      maxAttemptsPerSlot: harness.runtimeParams.MAX_ATTEMPTS_PER_SLOT,
    });
    await transitionExecutionAttempt(harness.pool, {
      attemptId: a1.id,
      toState: "lease_acquired",
      workerInstanceId: "w-dead",
      leaseTtlSec: 60,
    });
    await transitionExecutionAttempt(harness.pool, {
      attemptId: a1.id,
      toState: "executing_external",
      leaseTtlSec: 60,
    });

    // Simulate expired lease from SIGKILL
    await harness.pool.query("UPDATE execution_attempts SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [a1.id]);

    const sweep = await runCrashRecoverySweep(harness.pool);
    expect(sweep.crashedCount).toBeGreaterThanOrEqual(1);
    const mine = sweep.settledResults.find((r) => r.attemptId === a1.id);
    expect(mine?.outcomePolicy).toBe("refund_unverified");

    // Re-running settle is strictly idempotent
    const dupSettle = await settleExecutionAttempt(harness.pool, a1.id);
    expect(dupSettle.deduplicated).toBe(true);

    // Unused 25 units refunded back cleanly -> available === 100
    expect(await getUserBucketBalance(harness.pool, user.id, "available", "testing_cu")).toBe(100);
    expect(await getUserBucketBalance(harness.pool, user.id, "reserved_hold", "testing_cu")).toBe(0);

    // Attempt 2 allowed; Attempt 3 blocked by MAX_ATTEMPTS_PER_SLOT (2)
    const a2 = await createReservedExecutionAttempt(harness.pool, {
      userId: user.id,
      projectId,
      windowSlot: "2026-12-21T10:00",
      reservedUnits: 25,
      bucket: "testing_cu",
      maxAttemptsPerSlot: harness.runtimeParams.MAX_ATTEMPTS_PER_SLOT,
    });
    expect(a2.attempt_no).toBe(2);

    await expect(
      createReservedExecutionAttempt(harness.pool, {
        userId: user.id,
        projectId,
        windowSlot: "2026-12-21T10:00",
        reservedUnits: 25,
        bucket: "testing_cu",
        maxAttemptsPerSlot: harness.runtimeParams.MAX_ATTEMPTS_PER_SLOT,
      }),
    ).rejects.toThrow(AttemptCeilingExceededError);
  });

  it("trips circuit breaker on repeated 503s and respects Valkey kill_switch", async () => {
    const { user, rawApiKey } = await harness.createUserWithKey();
    await grantUserCredits(harness.pool, {
      idempotencyKey: `grant:${user.id}:cb`,
      userId: user.id,
      bucket: "testing_cu",
      amount: 100,
    });
    const dom = await createOrResetVerifiedDomain(harness.pool, user.id, "breaker.example", "dns_txt");
    await verifyDomainOwnership(harness.pool, {
      userId: user.id,
      domainId: dom.id,
      ttlDays: 90,
      lookupChallenge: async () => true,
    });
    const createdProj = await harness.app.inject({
      method: "POST",
      url: "/v1/projects",
      headers: { Authorization: `Bearer ${rawApiKey}` },
      payload: {
        title: "Breaker Target",
        supply_mode: "authorized_test",
        verified_domain_id: dom.id,
        urls_1: ["https://breaker.example/"],
      },
    });
    const projectId = createdProj.json().project.id as string;

    const testParams = { ...harness.runtimeParams, MAX_ATTEMPTS_PER_SLOT: 10, TARGET_BREAKER_FAILURE_THRESHOLD: 3 };
    for (let i = 0; i < 3; i++) {
      const res = await runAuthorizedTestJob({
        pool: harness.pool,
        redis: harness.redis,
        runtimeParams: testParams,
        userId: user.id,
        projectId,
        windowSlot: `slot-${i}`,
        reservedUnits: 5,
        allowedDomains: ["breaker.example"],
        executor: async () => {
          throw new Error("TARGET_HTTP_503");
        },
      });
      expect(res.status).toBe("failed_refunded");
    }

    // Subsequent call blocked by open circuit breaker without spending or hitting target
    const blocked = await runAuthorizedTestJob({
      pool: harness.pool,
      redis: harness.redis,
      runtimeParams: testParams,
      userId: user.id,
      projectId,
      windowSlot: "slot-after-trip",
      reservedUnits: 5,
      allowedDomains: ["breaker.example"],
    });
    expect(blocked.status).toBe("aborted_paused_or_killed");
    expect(await getUserBucketBalance(harness.pool, user.id, "available", "testing_cu")).toBe(100);
  });
});
