import crypto from "node:crypto";
import type { Pool } from "pg";

export function encryptSecretAesGcm(plaintext: string, masterKeyHex: string): {
  ciphertext: string;
  iv: string;
  authTag: string;
} {
  const key = Buffer.from(masterKeyHex, "hex");
  if (key.length !== 32) {
    throw new Error("OAUTH_KMS_MASTER_KEY_HEX must decode to 32 bytes for AES-256-GCM");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

export function decryptSecretAesGcm(
  enc: { ciphertext: string; iv: string; authTag: string },
  masterKeyHex: string,
): string {
  const key = Buffer.from(masterKeyHex, "hex");
  if (key.length !== 32) {
    throw new Error("OAUTH_KMS_MASTER_KEY_HEX must decode to 32 bytes for AES-256-GCM");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(enc.iv, "base64"));
  decipher.setAuthTag(Buffer.from(enc.authTag, "base64"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(enc.ciphertext, "base64")), decipher.final()]);
  return decrypted.toString("utf8");
}

export async function saveGscConnection(
  pool: Pool,
  params: { userId: string; siteUrl: string; refreshToken: string; masterKeyHex: string },
) {
  const enc = encryptSecretAesGcm(params.refreshToken, params.masterKeyHex);
  const res = await pool.query(
    `INSERT INTO gsc_connections (user_id, site_url, refresh_token_ciphertext, iv, auth_tag)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, site_url) DO UPDATE
       SET refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext,
           iv = EXCLUDED.iv,
           auth_tag = EXCLUDED.auth_tag
     RETURNING id, user_id, site_url, created_at`,
    [params.userId, params.siteUrl, enc.ciphertext, enc.iv, enc.authTag],
  );
  return res.rows[0]!;
}

export async function createLocalSeoProject(
  pool: Pool,
  params: { userId: string; placeId: string; businessName: string; keywords: string[] },
) {
  const res = await pool.query(
    `INSERT INTO local_seo_projects (user_id, place_id, business_name, keywords)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [params.userId, params.placeId, params.businessName, params.keywords],
  );
  return res.rows[0]!;
}

export async function createKeywordResearchOrder(
  pool: Pool,
  params: { userId: string; seedKeyword: string; countryCode: string; researchSize: string },
) {
  const summary = {
    seed: params.seedKeyword,
    country: params.countryCode,
    generated_at: new Date().toISOString(),
    metrics: [
      { keyword: params.seedKeyword, search_volume_estimate: 2400, difficulty: 42 },
      { keyword: `${params.seedKeyword} analytics`, search_volume_estimate: 720, difficulty: 31 },
    ],
  };
  const res = await pool.query(
    `INSERT INTO keyword_research_orders (user_id, seed_keyword, country_code, research_size, report_summary)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
    [params.userId, params.seedKeyword, params.countryCode, params.researchSize, JSON.stringify(summary)],
  );
  return res.rows[0]!;
}

/** Backlink Monitoring ONLY (outreach / paid placement marketplace excluded). */
export async function createBacklinkMonitor(
  pool: Pool,
  params: {
    userId: string;
    sourceUrl: string;
    expectedTargetUrl: string;
    expectedAnchorText?: string;
    requireDofollow?: boolean;
  },
) {
  const res = await pool.query(
    `INSERT INTO backlink_monitors (user_id, source_url, expected_target_url, expected_anchor_text, require_dofollow)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      params.userId,
      params.sourceUrl,
      params.expectedTargetUrl,
      params.expectedAnchorText ?? null,
      params.requireDofollow ?? false,
    ],
  );
  return res.rows[0]!;
}

export async function listBacklinkMonitors(pool: Pool, userId: string) {
  const res = await pool.query(
    `SELECT * FROM backlink_monitors WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function recordBacklinkSnapshot(
  pool: Pool,
  params: {
    monitorId: string;
    httpStatus: number;
    targetLinkPresent: boolean;
    relAttributes: string[];
    anchorTextObserved: string | null;
  },
) {
  await pool.query(
    `INSERT INTO backlink_check_snapshots (monitor_id, http_status, target_link_present, rel_attributes, anchor_text_observed)
     VALUES ($1, $2, $3, $4, $5)`,
    [params.monitorId, params.httpStatus, params.targetLinkPresent, params.relAttributes, params.anchorTextObserved],
  );
  const status = params.httpStatus >= 200 && params.httpStatus < 400 && params.targetLinkPresent ? "healthy" : "missing_or_error";
  const res = await pool.query(
    `UPDATE backlink_monitors SET last_status = $2, last_checked_at = now() WHERE id = $1 RETURNING *`,
    [params.monitorId, status],
  );
  return res.rows[0]!;
}
