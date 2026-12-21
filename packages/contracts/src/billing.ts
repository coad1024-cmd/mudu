import { z } from "zod";

export const ACCOUNT_KINDS = [
  "available",
  "reserved_hold",
  "publisher_pending",
  "publisher_available",
  "platform_revenue",
  "refunds_expense",
  "stripe_clearing",
] as const;
export const AccountKindSchema = z.enum(ACCOUNT_KINDS);
export type AccountKind = z.infer<typeof AccountKindSchema>;

export const ACCOUNT_BUCKETS = [
  "usd_cents",
  "economy",
  "pro",
  "expert",
  "testing_cu",
  "seo_checks",
] as const;
export const AccountBucketSchema = z.enum(ACCOUNT_BUCKETS);
export type AccountBucket = z.infer<typeof AccountBucketSchema>;

export const LEDGER_TX_TYPES = [
  "purchase",
  "conversion",
  "reserve",
  "settlement",
  "refund",
  "chargeback",
  "publisher_maturation",
  "publisher_payout",
] as const;
export const LedgerTxTypeSchema = z.enum(LEDGER_TX_TYPES);
export type LedgerTxType = z.infer<typeof LedgerTxTypeSchema>;

export const TrafficCreditTierSchema = z.enum(["economy", "pro", "expert"]);
export type TrafficCreditTier = z.infer<typeof TrafficCreditTierSchema>;

/** `[Observed]` SparkTraffic Economy/Pro/Expert integer weight ratios: 1 Pro = 2 Economy, 1 Expert = 3 Economy. */
export const TIER_QUALITY_WEIGHTS: Record<TrafficCreditTier, number> = {
  economy: 1,
  pro: 2,
  expert: 3,
};

export const API_PLAN_SIZE_TO_TIER = {
  unlim: "economy",
  unlim_pro: "pro",
  unlim_expert: "expert",
} as const;

export function convertCredits(amount: number, fromTier: TrafficCreditTier, toTier: TrafficCreditTier): number {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Credit conversion amount must be a positive integer");
  }
  const qOld = TIER_QUALITY_WEIGHTS[fromTier];
  const qNew = TIER_QUALITY_WEIGHTS[toTier];
  return Math.floor((amount * qOld) / qNew);
}

export const ConvertCreditsRequestSchema = z.object({
  from_tier: TrafficCreditTierSchema,
  to_tier: TrafficCreditTierSchema,
  credits: z.number().int().positive(),
});

export const CHECKOUT_TOKEN_RX = /^[0-9a-f]{64}$/i;

export const CreatePaymentIntentRequestSchema = z.object({
  checkout_token: z.string().regex(CHECKOUT_TOKEN_RX),
  bucket: z.enum(["economy", "pro", "expert", "testing_cu", "seo_checks"]),
  credits_amount: z.number().int().positive(),
  currency: z.enum(["USD", "EUR", "INR"]).default("USD"),
  country_code: z.string().length(2).optional(),
  eu_vat_id: z.string().min(4).max(32).optional(),
  india_gstin: z.string().length(15).optional(),
  coupon_code: z.string().max(40).optional(),
});

export const WebhookEventPayloadSchema = z.object({
  provider_event_id: z.string().min(1),
  event_type: z.enum([
    "payment_intent.succeeded",
    "charge.dispute.created",
    "charge.refunded",
    "payout.paid",
    "payout.failed",
  ]),
  payment_order_id: z.string().uuid().optional(),
  payout_attempt_id: z.string().uuid().optional(),
  user_id: z.string().uuid().optional(),
  amount_usd_cents: z.number().int().positive().optional(),
});

export function computeTaxRatePct(input: {
  country_code?: string;
  eu_vat_id?: string;
  india_gstin?: string;
}): number {
  const cc = input.country_code?.toUpperCase();
  if (cc === "IN") {
    return 18; // India GST baseline (GSTIN recorded for B2B input credit)
  }
  const euCountries = new Set(["DE", "FR", "NL", "ES", "IT", "PL", "SE", "AT", "BE", "IE"]);
  if (cc && euCountries.has(cc)) {
    return input.eu_vat_id ? 0 : 20; // Reverse-charge when EU VAT supplied
  }
  return 0;
}
