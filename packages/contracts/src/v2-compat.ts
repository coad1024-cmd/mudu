import { z } from "zod";
import { SupplyModeSchema } from "./supply-mode.js";
import { GeoTypeSchema, TimeOnPageSchema, TrafficTypeSchema } from "./projects.js";

export const YesNoValueSchema = z.union([z.boolean(), z.enum(["true", "false", "yes", "no"])]);

export const BalanceResponseSchema = z.object({
  economy: z.number().int(),
  professional: z.number().int(),
  expert: z.number().int(),
  seo_clicks: z.number().int(),
  backlinks: z.number().int(),
});
export type BalanceResponse = z.infer<typeof BalanceResponseSchema>;

export const BadRequestResponseSchema = z.object({
  method: z.string(),
  error: z.string(),
});

export const ProjectFilterItemSchema = z.object({
  field: z.string().min(1),
  operator: z.enum(["equal", "contain"]),
  value: z.string(),
});

export const V2ProjectFiltersBodySchema = z
  .object({
    filters: z.array(ProjectFilterItemSchema).optional(),
  })
  .optional();

export const V2WebsiteTrafficProjectSchema = z.object({
  unique_id: z.string().optional(),
  created_at: z.number().int().optional(),
  title: z.string().min(1).max(160).optional(),
  speed: z.number().int().min(0).optional(),
  "urls-1": z.string().optional(),
  "urls-2": z.string().optional(),
  "urls-3": z.string().optional(),
  traffic_type: TrafficTypeSchema.optional(),
  keywords: z.string().optional(),
  referrers: z.string().optional(),
  social_links: z.string().optional(),
  languages: z.string().optional(),
  bounce_rate: z.number().int().min(0).max(100).optional(),
  return_rate: z.number().int().min(0).max(100).optional(),
  click_outbound_events: z.number().int().min(0).max(100).optional(),
  form_submit_events: z.number().int().min(0).max(100).optional(),
  scroll_events: z.number().int().min(0).max(100).optional(),
  time_on_page: TimeOnPageSchema.optional(),
  desktop_rate: z.number().int().min(0).max(100).optional(),
  auto_renew: YesNoValueSchema.optional(),
  geo_type: GeoTypeSchema.optional(),
  geo: z.string().optional(),
  shortener: z.string().optional(),
  rss_feed: z.string().optional(),
  ga_id: z.string().optional(),
  supply_mode: SupplyModeSchema.optional(),
});
export type V2WebsiteTrafficProject = z.infer<typeof V2WebsiteTrafficProjectSchema>;

export const V2ModifyWebsiteTrafficProjectSchema = V2WebsiteTrafficProjectSchema.extend({
  unique_id: z.string().min(1),
});
export type V2ModifyWebsiteTrafficProject = z.infer<typeof V2ModifyWebsiteTrafficProjectSchema>;

export function normalizeYesNoFlag(v: unknown): boolean {
  return v === true || v === "true" || v === "yes";
}
