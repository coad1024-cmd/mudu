import { z } from "zod";

export const SUPPLY_MODES = ["synthetic", "authorized_test", "ad_network"] as const;
export const SupplyModeSchema = z.enum(SUPPLY_MODES);
export type SupplyMode = z.infer<typeof SupplyModeSchema>;

export const SUPPLY_MODE_TELEMETRY_TABLES: Record<SupplyMode, string> = {
  synthetic: "telemetry_synthetic_events",
  authorized_test: "telemetry_test_samples",
  ad_network: "ad_verified_visits",
};

export const ProjectStatsSeriesPointSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hits: z.number().int().nonnegative(),
  visits: z.number().int().nonnegative(),
});
export type ProjectStatsSeriesPoint = z.infer<typeof ProjectStatsSeriesPointSchema>;

export const ProjectStatsBucketSchema = z.object({
  series: z.array(ProjectStatsSeriesPointSchema),
});

export const SingleModeProjectStatsResponseSchema = z
  .object({
    supply_mode: SupplyModeSchema,
    series: z.array(ProjectStatsSeriesPointSchema),
  })
  .strict();
export type SingleModeProjectStatsResponse = z.infer<typeof SingleModeProjectStatsResponseSchema>;

export const PartitionedProjectStatsResponseSchema = z
  .object({
    partition_mode: z.literal("by_supply_mode"),
    by_supply_mode: z
      .object({
        synthetic: ProjectStatsBucketSchema,
        authorized_test: ProjectStatsBucketSchema,
        ad_network: ProjectStatsBucketSchema,
      })
      .strict(),
  })
  .strict();
export type PartitionedProjectStatsResponse = z.infer<typeof PartitionedProjectStatsResponseSchema>;

export const ProjectStatsResponseSchema = z.union([
  SingleModeProjectStatsResponseSchema,
  PartitionedProjectStatsResponseSchema,
]);
export type ProjectStatsResponse = z.infer<typeof ProjectStatsResponseSchema>;

export const RealtimeStatsBucketSchema = z.object({
  window_minutes: z.number().int().positive(),
  hits: z.number().int().nonnegative(),
  visits: z.number().int().nonnegative(),
});

export const SingleModeRealtimeStatsResponseSchema = z
  .object({
    supply_mode: SupplyModeSchema,
    window_minutes: z.number().int().positive(),
    hits: z.number().int().nonnegative(),
    visits: z.number().int().nonnegative(),
  })
  .strict();
export type SingleModeRealtimeStatsResponse = z.infer<typeof SingleModeRealtimeStatsResponseSchema>;

export const PartitionedRealtimeStatsResponseSchema = z
  .object({
    partition_mode: z.literal("by_supply_mode"),
    by_supply_mode: z
      .object({
        synthetic: RealtimeStatsBucketSchema,
        authorized_test: RealtimeStatsBucketSchema,
        ad_network: RealtimeStatsBucketSchema,
      })
      .strict(),
  })
  .strict();
export type PartitionedRealtimeStatsResponse = z.infer<typeof PartitionedRealtimeStatsResponseSchema>;

export const RealtimeStatsResponseSchema = z.union([
  SingleModeRealtimeStatsResponseSchema,
  PartitionedRealtimeStatsResponseSchema,
]);
export type RealtimeStatsResponse = z.infer<typeof RealtimeStatsResponseSchema>;

export const WsProjectEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("realtime.updated"),
    project_id: z.string(),
    supply_mode: SupplyModeSchema,
    revision: z.number().int().nonnegative(),
    payload: z.object({
      traffic_type: z.enum(["hits", "visits"]),
      hits: z.number().int().nonnegative(),
      visits: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    event: z.literal("daily.updated"),
    project_id: z.string(),
    supply_mode: SupplyModeSchema,
    revision: z.number().int().nonnegative(),
    payload: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      hits: z.number().int().nonnegative(),
      visits: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    event: z.literal("map.updated"),
    project_id: z.string(),
    supply_mode: SupplyModeSchema,
    revision: z.number().int().nonnegative(),
    payload: z.object({
      cities: z.array(
        z.object({
          countryCode: z.string().length(2),
          cityName: z.string(),
          latitude: z.number(),
          longitude: z.number(),
          visits: z.number().int().nonnegative(),
        }),
      ),
    }),
  }),
]);
export type WsProjectEvent = z.infer<typeof WsProjectEventSchema>;
