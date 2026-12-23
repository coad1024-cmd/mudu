import dns from "node:dns/promises";
import net from "node:net";
import http from "node:http";
import https from "node:https";

const BLOCKED_COMMERCIAL_DOMAINS = [
  "googlesyndication.com",
  "doubleclick.net",
  "googleadservices.com",
  "googletagmanager.com",
  "google-analytics.com",
  "connect.facebook.net",
  "stripe.com",
  "paypal.com",
  "braintreegateway.com",
];

const GA_TAG_HOSTS = new Set(["googletagmanager.com", "google-analytics.com", "analytics.google.com"]);

export type HostLookupFn = (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid IPv4: ${ip}`);
  }
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1) >>> 0);
  return (ipInt & mask) === (baseInt & mask);
}

function isForbiddenIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return (
    inCidr4(n, "0.0.0.0", 8) ||
    inCidr4(n, "10.0.0.0", 8) ||
    inCidr4(n, "100.64.0.0", 10) ||
    inCidr4(n, "127.0.0.0", 8) ||
    inCidr4(n, "169.254.0.0", 16) ||
    inCidr4(n, "172.16.0.0", 12) ||
    inCidr4(n, "192.168.0.0", 16) ||
    inCidr4(n, "224.0.0.0", 4) ||
    inCidr4(n, "240.0.0.0", 4)
  );
}

function expandIpv6Words(rawIp: string): number[] {
  const zoneIdx = rawIp.indexOf("%");
  const ip = zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp;
  const halves = ip.split("::");
  if (halves.length > 2) throw new Error(`Invalid IPv6: ${rawIp}`);

  const parseSide = (side: string): number[] => {
    if (!side) return [];
    const tokens = side.split(":");
    const words: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes(".") && i === tokens.length - 1) {
        const v4 = ipv4ToInt(tok);
        words.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        words.push(parseInt(tok, 16));
      }
    }
    return words;
  };

  if (halves.length === 1) {
    const words = parseSide(halves[0]!);
    if (words.length !== 8) throw new Error(`Invalid IPv6 length: ${rawIp}`);
    return words;
  }
  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  const zerosNeeded = 8 - left.length - right.length;
  if (zerosNeeded < 0) throw new Error(`Invalid IPv6 compression: ${rawIp}`);
  return [...left, ...new Array<number>(zerosNeeded).fill(0), ...right];
}

export function isForbiddenIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "");
  const kind = net.isIP(ip);
  if (kind === 4) {
    return isForbiddenIpv4(ip);
  }
  if (kind !== 6) {
    return true;
  }
  const words = expandIpv6Words(ip);
  const allZeroExceptLast = words.slice(0, 7).every((w) => w === 0);
  if (allZeroExceptLast && (words[7] === 0 || words[7] === 1)) {
    return true;
  }
  const isV4Mapped = words.slice(0, 5).every((w) => w === 0) && (words[5] === 0xffff || words[5] === 0x0000);
  if (isV4Mapped) {
    const hi = words[6]!;
    const lo = words[7]!;
    const v4 = `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
    return isForbiddenIpv4(v4);
  }
  if ((words[0]! & 0xfe00) === 0xfc00) return true;
  if ((words[0]! & 0xffc0) === 0xfe80) return true;
  if ((words[0]! & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedCommercialHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return BLOCKED_COMMERCIAL_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

export async function defaultHostLookup(hostname: string): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address, family: r.family as 4 | 6 }));
}

export interface SafePinResult {
  hostname: string;
  pinnedIp: string;
  family: 4 | 6;
}

export async function resolveAndPinSafeTarget(
  rawUrl: string,
  opts: {
    allowedDomains?: string[];
    lookupHost?: HostLookupFn;
    allowGaTagHosts?: boolean;
  } = {},
): Promise<SafePinResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Malformed URL: ${rawUrl}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SsrfBlockedError(`Unsupported protocol: ${url.protocol}`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isGaHost = [...GA_TAG_HOSTS].some((g) => host === g || host.endsWith(`.${g}`));
  if (isBlockedCommercialHost(host) && !(opts.allowGaTagHosts && isGaHost)) {
    throw new SsrfBlockedError(`Blocked third-party ad/payment host: ${host}`);
  }

  if (opts.allowedDomains && opts.allowedDomains.length > 0) {
    const allowed = opts.allowedDomains.some((dom) => {
      const d = dom.toLowerCase();
      return host === d || host.endsWith(`.${d}`);
    });
    if (!allowed) {
      throw new SsrfBlockedError(`Target host '${host}' outside verified tenant domains`);
    }
  }

  if (net.isIP(host) !== 0) {
    if (isForbiddenIp(host)) {
      throw new SsrfBlockedError(`Forbidden literal IP address: ${host}`);
    }
    return { hostname: host, pinnedIp: host, family: net.isIP(host) as 4 | 6 };
  }

  const lookup = opts.lookupHost ?? defaultHostLookup;
  const resolved = await lookup(host);
  if (resolved.length === 0) {
    throw new SsrfBlockedError(`DNS returned no records for ${host}`);
  }
  for (const rec of resolved) {
    if (isForbiddenIp(rec.address)) {
      throw new SsrfBlockedError(`DNS resolved ${host} to forbidden IP ${rec.address}`);
    }
  }
  const first = resolved[0]!;
  return { hostname: host, pinnedIp: first.address, family: first.family };
}

export type SafeHttpRequester = (params: {
  url: URL;
  pinned: SafePinResult;
  timeoutMs: number;
}) => Promise<{ status: number; location?: string; body: string }>;

const defaultSafeHttpRequester: SafeHttpRequester = ({ url, pinned, timeoutMs }) => {
  const lib = url.protocol === "https:" ? https : http;
  return new Promise<{ status: number; location?: string; body: string }>((resolve, reject) => {
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        method: "GET",
        timeout: timeoutMs,
        headers: { Host: url.host, "User-Agent": "Mudu-Authorized-Check/1.0" },
        // Pin exact validated IP across Node >=20 `{ all: true }` and scalar `lookup` callbacks
        lookup: (_h, opts, cb) => {
          if (opts && typeof opts === "object" && "all" in opts && opts.all) {
            (cb as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
              null,
              [{ address: pinned.pinnedIp, family: pinned.family }],
            );
            return;
          }
          cb(null, pinned.pinnedIp, pinned.family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const loc = Array.isArray(res.headers.location) ? res.headers.location[0] : res.headers.location;
          resolve({
            status: res.statusCode ?? 0,
            location: loc,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timeout")));
    req.on("error", reject);
    req.end();
  });
};

export async function fetchWithSsrfGuard(
  initialUrl: string,
  opts: {
    allowedDomains?: string[];
    lookupHost?: HostLookupFn;
    requester?: SafeHttpRequester;
    maxRedirects?: number;
    timeoutMs?: number;
  } = {},
): Promise<{ finalUrl: string; status: number; body: string; pinnedIp: string }> {
  const maxRedirects = opts.maxRedirects ?? 5;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const requester = opts.requester ?? defaultSafeHttpRequester;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const pinned = await resolveAndPinSafeTarget(currentUrl, opts);
    const parsed = new URL(currentUrl);
    const resp = await requester({ url: parsed, pinned, timeoutMs });

    if (resp.status >= 300 && resp.status < 400 && resp.location) {
      if (hop === maxRedirects) {
        throw new SsrfBlockedError("Maximum redirect limit exceeded");
      }
      currentUrl = new URL(resp.location, currentUrl).toString();
      continue;
    }

    return { finalUrl: currentUrl, status: resp.status, body: resp.body, pinnedIp: pinned.pinnedIp };
  }

  throw new SsrfBlockedError("Redirect resolution exhausted");
}
