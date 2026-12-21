import crypto from "node:crypto";
import argon2 from "argon2";
import type { Pool } from "pg";

export interface UserRecord {
  id: string;
  email: string;
  role: "advertiser" | "publisher" | "admin";
  country_code: string | null;
  preferred_currency: string;
  created_at: Date;
}

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export async function registerUser(
  pool: Pool,
  input: {
    email: string;
    password: string;
    role?: "advertiser" | "publisher" | "admin";
    countryCode?: string;
  },
): Promise<UserRecord> {
  const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
  const res = await pool.query<UserRecord>(
    `INSERT INTO users (email, password_hash, role, country_code)
     VALUES ($1, $2, $3, $4)
     RETURNING id, email, role, country_code, preferred_currency, created_at`,
    [input.email.trim().toLowerCase(), passwordHash, input.role ?? "advertiser", input.countryCode ?? null],
  );
  return res.rows[0]!;
}

export async function verifyUserCredentials(
  pool: Pool,
  email: string,
  password: string,
): Promise<UserRecord | null> {
  const res = await pool.query<UserRecord & { password_hash: string }>(
    `SELECT id, email, password_hash, role, country_code, preferred_currency, created_at
     FROM users WHERE email = $1`,
    [email.trim().toLowerCase()],
  );
  const user = res.rows[0];
  if (!user) return null;
  const ok = await argon2.verify(user.password_hash, password);
  if (!ok) return null;
  const { password_hash: _ignored, ...safeUser } = user;
  return safeUser;
}

export async function createSession(pool: Pool, userId: string, ttlSeconds = 86400 * 7): Promise<string> {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = sha256Hex(token);
  await pool.query(
    `INSERT INTO sessions (user_id, token_sha256, expires_at)
     VALUES ($1, $2, now() + ($3 || ' seconds')::interval)`,
    [userId, tokenHash, String(ttlSeconds)],
  );
  return token;
}

export async function resolveSessionUser(pool: Pool, token: string): Promise<UserRecord | null> {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const res = await pool.query<UserRecord>(
    `SELECT u.id, u.email, u.role, u.country_code, u.preferred_currency, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_sha256 = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  return res.rows[0] ?? null;
}

export async function createApiKey(
  pool: Pool,
  userId: string,
  title: string,
  scopes: string[] = ["v2:read", "v2:write"],
): Promise<{ id: string; rawKey: string; keyPrefix: string; title: string }> {
  const rawKey = `mdk_${crypto.randomBytes(24).toString("hex")}`;
  const keyPrefix = rawKey.slice(0, 12);
  const hash = sha256Hex(rawKey);
  const res = await pool.query<{ id: string }>(
    `INSERT INTO api_keys (user_id, title, key_prefix, key_hash_sha256, scopes)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [userId, title, keyPrefix, hash, scopes],
  );
  return { id: res.rows[0]!.id, rawKey, keyPrefix, title };
}

export async function listApiKeys(pool: Pool, userId: string) {
  const res = await pool.query(
    `SELECT id, title, key_prefix, scopes, last_used_at, revoked_at, created_at
     FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function revokeApiKey(pool: Pool, userId: string, keyId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [keyId, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function resolveApiKeyUser(pool: Pool, rawKey: string): Promise<UserRecord | null> {
  if (!rawKey) return null;
  const hash = sha256Hex(rawKey);
  const res = await pool.query<UserRecord & { api_key_id: string }>(
    `SELECT k.id AS api_key_id, u.id, u.email, u.role, u.country_code, u.preferred_currency, u.created_at
     FROM api_keys k
     JOIN users u ON u.id = k.user_id
     WHERE k.key_hash_sha256 = $1 AND k.revoked_at IS NULL`,
    [hash],
  );
  const row = res.rows[0];
  if (!row) return null;
  await pool.query("UPDATE api_keys SET last_used_at = now() WHERE id = $1", [row.api_key_id]);
  const { api_key_id: _k, ...user } = row;
  return user;
}
