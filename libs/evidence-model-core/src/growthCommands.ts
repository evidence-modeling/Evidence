import type { z } from 'zod';
import type {
  CompletionDraftSchema,
  FulfillmentChainSchema,
  SettlementClockSchema,
  TraceSourcesSchema,
} from './hostInputs/growth.js';

/** Ordered host capabilities; no operator names, callbacks or draft access. */
export type GrowthCommand =
  | { op: 'assign_fulfillment_context'; requestRef: string; contextRef: string }
  | ({ op: 'fulfillment_chain' } & z.output<typeof FulfillmentChainSchema>)
  | ({ op: 'settlement_clock' } & z.output<typeof SettlementClockSchema>)
  | ({ op: 'trace_sources' } & z.output<typeof TraceSourcesSchema>)
  | {
      op: 'complete_pair';
      requestRef: string;
      confirmationRef: string;
      completionRule: z.output<typeof CompletionDraftSchema>;
    };
