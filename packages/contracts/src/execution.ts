import { z } from "zod";

export const EXECUTION_ATTEMPT_STATES = [
  "reserved",
  "lease_acquired",
  "executing_external",
  "succeeded",
  "failed",
  "indeterminate_crash",
  "settled",
] as const;
export const ExecutionAttemptStateSchema = z.enum(EXECUTION_ATTEMPT_STATES);
export type ExecutionAttemptState = z.infer<typeof ExecutionAttemptStateSchema>;

export const PAYOUT_ATTEMPT_STATES = [
  "pending",
  "executing_external",
  "succeeded",
  "failed",
  "indeterminate_crash",
  "reconciliation_required",
] as const;
export const PayoutAttemptStateSchema = z.enum(PAYOUT_ATTEMPT_STATES);
export type PayoutAttemptState = z.infer<typeof PayoutAttemptStateSchema>;

export const EXECUTION_TRANSITIONS: Record<ExecutionAttemptState, readonly ExecutionAttemptState[]> = {
  reserved: ["lease_acquired", "settled"],
  lease_acquired: ["executing_external", "failed", "settled"],
  executing_external: ["succeeded", "failed", "indeterminate_crash"],
  succeeded: ["settled"],
  failed: ["settled"],
  indeterminate_crash: ["settled"],
  settled: [],
};

export function assertValidExecutionTransition(from: ExecutionAttemptState, to: ExecutionAttemptState): void {
  if (!EXECUTION_TRANSITIONS[from].includes(to)) {
    throw new Error(`Invalid execution lease transition: ${from} -> ${to}`);
  }
}
