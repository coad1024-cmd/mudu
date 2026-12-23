import { z } from "zod";
import { SupplyModeSchema } from "./supply-mode.js";

export const ProjectTierSchema = z.enum(["economy", "pro", "expert"]);
export type ProjectTier = z.infer<typeof ProjectTierSchema>;

export const ProjectStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "no_credits",
  "deleted",
  "archived",
  "frozen_dispute",
  "degraded_backoff",
]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

/** Excluded: backlink outreach/placement marketplace & artificial SERP click automation. */
export const ProductKindSchema = z.enum([
  "website_traffic",
  "testing",
  "seo_gsc",
  "local_seo",
  "backlink_monitoring",
  "keyword_research",
]);
export type ProductKind = z.infer<typeof ProductKindSchema>;

export const GeoTypeSchema = z.enum(["global", "countries", "cities"]);
export const TrafficTypeSchema = z.enum(["direct", "organic", "referral", "social"]);
export const TimeOnPageSchema = z.enum(["5sec", "30sec", "1min", "2min", "3min", "4min", "5min"]);

export const CreateProjectSchema = z.object({
  title: z.string().min(1).max(160),
  product_kind: ProductKindSchema.default("website_traffic"),
  supply_mode: SupplyModeSchema.default("synthetic"),
  tier: ProjectTierSchema.default("economy"),
  verified_domain_id: z.string().uuid().optional(),
  speed: z.number().int().min(0).default(100),
  traffic_type: TrafficTypeSchema.default("direct"),
  urls_1: z.array(z.string().url()).min(1).max(1000),
  urls_2: z.array(z.string().url()).max(1000).default([]),
  urls_3: z.array(z.string().url()).max(1000).default([]),
  keywords: z.array(z.string()).default([]),
  referrers: z.array(z.string().url()).default([]),
  social_links: z.array(z.string().url()).default([]),
  languages: z.array(z.string()).default(["en-US"]),
  bounce_rate: z.number().int().min(0).max(100).default(20),
  return_rate: z.number().int().min(0).max(100).default(10),
  desktop_rate: z.number().int().min(0).max(100).default(60),
  time_on_page: TimeOnPageSchema.default("30sec"),
  click_outbound_events: z.number().int().min(0).max(100).default(0),
  form_submit_events: z.number().int().min(0).max(100).default(0),
  scroll_events: z.number().int().min(0).max(100).default(0),
  geo_type: GeoTypeSchema.default("global"),
  geo_targets: z.array(z.string()).default([]),
  day_of_week_weights: z.array(z.number().int().min(0).max(300)).length(7).default([100, 125, 143, 110, 100, 56, 66]),
  hourly_weights: z.array(z.number().int().min(0).max(300)).length(24).optional(),
  rss_feed: z.string().url().optional(),
  geo_cities: z.array(z.string()).default([]),
  accept_language: z.string().max(120).optional(),
  utm_source: z.string().max(120).optional(),
  utm_medium: z.string().max(120).optional(),
  utm_campaign: z.string().max(120).optional(),
  utm_content: z.string().max(120).optional(),
  utm_term: z.string().max(120).optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const VerifiedDomainCreateSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/),
  verification_method: z.enum(["dns_txt", "well_known"]),
});

/** `[Observed]` SparkTraffic non-lifetime page-views formula (`Project-swXKyZh6.js`). */
export function computeDailyPageViews(visits: number, innerUrlsCount: number, useShortener = false): number {
  const countUrls = Math.max(0, innerUrlsCount) + 2;
  const rawViews = Math.max(200, Math.round(visits * countUrls));
  if (!useShortener) {
    return rawViews;
  }
  const deduction = Math.round(rawViews / (innerUrlsCount > 0 ? 4 : 3));
  return Math.max(200, rawViews - deduction);
}

/** Canonicalize external owned target URLs to lowercase HTTPS while preserving loopback test origins. */
export function canonicalizeHttpsTarget(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  const isLoopback =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (!isLoopback) {
    parsed.protocol = "https:";
  }
  parsed.hostname = parsed.hostname.toLowerCase();
  return parsed.toString();
}
