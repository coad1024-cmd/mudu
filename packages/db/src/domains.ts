import crypto from "node:crypto";
import dns from "node:dns/promises";
import type { Pool } from "pg";

export interface VerifiedDomainRecord {
  id: string;
  user_id: string;
  domain_ascii: string;
  verification_method: "dns_txt" | "well_known";
  token: string;
  status: "pending" | "verified" | "expired";
  verified_at: Date | null;
  expires_at: Date | null;
}

export async function createOrResetVerifiedDomain(
  pool: Pool,
  userId: string,
  domainAscii: string,
  method: "dns_txt" | "well_known",
): Promise<VerifiedDomainRecord> {
  const token = `mudu-verify=${crypto.randomBytes(16).toString("hex")}`;
  const res = await pool.query<VerifiedDomainRecord>(
    `INSERT INTO verified_domains (user_id, domain_ascii, verification_method, token, status, verified_at, expires_at)
     VALUES ($1, $2, $3, $4, 'pending', NULL, NULL)
     ON CONFLICT (user_id, domain_ascii) DO UPDATE
       SET verification_method = EXCLUDED.verification_method,
           token = EXCLUDED.token,
           status = 'pending',
           verified_at = NULL,
           expires_at = NULL
     RETURNING *`,
    [userId, domainAscii.toLowerCase(), method, token],
  );
  return res.rows[0]!;
}

export async function verifyDomainOwnership(
  pool: Pool,
  params: {
    userId: string;
    domainId: string;
    ttlDays: number;
    lookupChallenge?: (domain: VerifiedDomainRecord) => Promise<boolean>;
  },
): Promise<VerifiedDomainRecord> {
  const existing = await pool.query<VerifiedDomainRecord>(
    "SELECT * FROM verified_domains WHERE id = $1 AND user_id = $2",
    [params.domainId, params.userId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new Error("Verified domain record not found");
  }

  let verified = false;
  if (params.lookupChallenge) {
    verified = await params.lookupChallenge(row);
  } else if (row.verification_method === "dns_txt") {
    const records = await dns.resolveTxt(row.domain_ascii).catch(() => [] as string[][]);
    verified = records.some((chunks) => chunks.join("").includes(row.token));
  } else {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const resp = await fetch(`https://${row.domain_ascii}/.well-known/mudu-verify.txt`, {
        signal: ctrl.signal,
        redirect: "manual",
      });
      if (resp.ok) {
        const body = await resp.text();
        verified = body.includes(row.token);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (!verified) {
    throw new Error(`Ownership verification challenge not found for ${row.domain_ascii}`);
  }

  const updated = await pool.query<VerifiedDomainRecord>(
    `UPDATE verified_domains
     SET status = 'verified',
         verified_at = now(),
         expires_at = now() + ($3 || ' days')::interval
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [params.domainId, params.userId, String(params.ttlDays)],
  );
  return updated.rows[0]!;
}

export async function assertDomainAuthorizedForUrls(
  pool: Pool,
  userId: string,
  verifiedDomainId: string | null | undefined,
  urls: string[],
): Promise<VerifiedDomainRecord> {
  if (!verifiedDomainId) {
    throw new Error("Mode B authorized_test requires verified_domain_id");
  }
  const res = await pool.query<VerifiedDomainRecord>(
    `SELECT * FROM verified_domains
     WHERE id = $1 AND user_id = $2 AND status = 'verified' AND expires_at > now()`,
    [verifiedDomainId, userId],
  );
  const dom = res.rows[0];
  if (!dom) {
    throw new Error("Target domain is not verified or verification has expired");
  }
  for (const raw of urls) {
    const host = new URL(raw).hostname.toLowerCase();
    if (host !== dom.domain_ascii && !host.endsWith(`.${dom.domain_ascii}`)) {
      throw new Error(`Target URL host '${host}' does not belong to verified domain '${dom.domain_ascii}'`);
    }
  }
  return dom;
}
