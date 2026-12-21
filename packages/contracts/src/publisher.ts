import { z } from "zod";

export const IvtStatusSchema = z.enum(["valid", "givt", "sivt"]);
export type IvtStatus = z.infer<typeof IvtStatusSchema>;

export const PublisherSiteCreateSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/),
  category: z.string().min(2).max(64).default("general"),
  verification_method: z.enum(["dns_txt", "well_known"]).default("dns_txt"),
});

export const AdPlacementCreateSchema = z.object({
  name: z.string().min(2).max(80),
  format: z.enum(["native_card", "banner_display", "text_link"]),
  floor_cpm_usd_cents: z.number().int().nonnegative().default(50),
  allowed_countries: z.array(z.string().length(2)).default([]),
});

export const AdServeQuerySchema = z.object({
  slot: z.string().uuid(),
  country: z.string().length(2).optional(),
  device: z.enum(["desktop", "mobile"]).default("desktop"),
  is_bot_ua: z.coerce.boolean().optional(),
  is_webdriver: z.coerce.boolean().optional(),
  is_datacenter_asn: z.coerce.boolean().optional(),
  click_render_ms: z.coerce.number().int().nonnegative().optional(),
  subnet_prefix: z.string().optional(),
});

export const PublisherPayoutRequestSchema = z.object({
  site_id: z.string().uuid(),
  amount_usd_cents: z.number().int().positive(),
  provider: z.enum(["stripe_connect", "paypal_payout", "manual_wire"]).default("stripe_connect"),
});
