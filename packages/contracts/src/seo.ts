import { z } from "zod";

export const GscConnectSchema = z.object({
  site_url: z.string().url(),
  oauth_refresh_token: z.string().min(8),
});

export const LocalSeoCreateSchema = z.object({
  place_id: z.string().min(3).max(128),
  business_name: z.string().min(1).max(160),
  keywords: z.array(z.string().min(1)).min(1).max(100),
});

export const KeywordResearchCreateSchema = z.object({
  seed_keyword: z.string().min(1).max(120),
  country_code: z.string().length(2).default("US"),
  research_size: z.enum(["standard", "deep"]).default("standard"),
});

/** Backlink Monitoring ONLY (outreach / paid placement marketplace explicitly excluded). */
export const BacklinkMonitorCreateSchema = z.object({
  source_url: z.string().url(),
  expected_target_url: z.string().url(),
  expected_anchor_text: z.string().max(200).optional(),
  require_dofollow: z.boolean().default(false),
});

export const BacklinkCheckSnapshotSchema = z.object({
  monitor_id: z.string().uuid(),
  http_status: z.number().int().min(100).max(599),
  target_link_present: z.boolean(),
  rel_attributes: z.array(z.string()),
  anchor_text_observed: z.string().nullable(),
});
