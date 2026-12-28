import { z } from 'zod';
import type { DomainModelDocument } from '@evidence/schema';
import type { GrowthCommand } from '@evidence/model-core/change-plan';
import {
  CompletionDraftSchema,
  EntityRefSchema,
  FulfillmentChainSchema,
  SettlementClockSchema,
  TraceSourcesSchema,
} from '@evidence/model-core/host-inputs';
import { assignFulfillmentContextMutator } from '../mutations/evidenceGrowth.js';
import {
  applyFulfillmentChain,
  addSettlementClock,
} from '../mutations/growthOperators.js';
import { resolveTraceSources } from '../mutations/traceEvidence.js';
import { writeFulfillmentPair } from '../mutations/fulfillmentPairMutations.js';
import { entityIdOf } from '../mutations/resolveRef.js';
import type { OperatorResult } from '../mutations/operators.js';

const assignment = z.strictObject({
  requestRef: EntityRefSchema,
  contextRef: EntityRefSchema,
});
const completion = z.strictObject({
  requestRef: EntityRefSchema,
  confirmationRef: EntityRefSchema,
  completionRule: CompletionDraftSchema,
});

export function applyGrowthCommand(
  draft: DomainModelDocument,
  before: DomainModelDocument,
  command: GrowthCommand,
): OperatorResult {
  const { op, ...input } = command;
  switch (op) {
    case 'assign_fulfillment_context': {
      const { requestRef, contextRef } = assignment.parse(input);
      return assignFulfillmentContextMutator(draft, {
        requestRef: entityIdOf(draft, requestRef),
        contextRef: entityIdOf(draft, contextRef),
      });
    }
    case 'fulfillment_chain':
      return applyFulfillmentChain(draft, FulfillmentChainSchema.parse(input));
    case 'settlement_clock':
      return {
        createdIds: addSettlementClock(
          draft,
          SettlementClockSchema.parse(input),
        ),
      };
    case 'trace_sources':
      return resolveTraceSources(
        draft,
        before,
        TraceSourcesSchema.parse(input),
      );
    case 'complete_pair':
      return {
        createdIds: writeFulfillmentPair(draft, completion.parse(input)),
      };
  }
}
