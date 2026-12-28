import { z } from 'zod';
import type { AdministrativeCommand } from '@evidence/model-core/change-plan';
import { AssumptionSchema, type DomainModelDocument } from '@evidence/schema';
import { operatorContracts } from '../contracts.js';
import { updateModelManifest } from '../mutations/manifest.js';
import { roleifyConfirmationMutator } from '../mutations/operators.js';
import { EntityRefSchema, entityIdOf } from '../mutations/resolveRef.js';
import {
  recordAssumptions,
  resolveAssumptions,
  reviewDispute,
  upsertDisputePlaybacks,
} from '../mutations/storyReviewMutations.js';
import { renameFlow } from '../operators/renameFlow.js';
import {
  renameUbiquitousTerm,
  RenameUbiquitousTermInputSchema,
} from '../operators/renameUbiquitousTerm.js';

const [entityTarget, activityTarget] =
  RenameUbiquitousTermInputSchema.shape.target.options;
const RenameTermPlanInputSchema = RenameUbiquitousTermInputSchema.extend({
  target: z.discriminatedUnion('kind', [
    entityTarget.extend({ entityId: EntityRefSchema }),
    activityTarget,
  ]),
});

const RecordAssumptionsSchema =
  operatorContracts.record_assumptions.inputSchema.extend({
    assumptions: AssumptionSchema.safeExtend({
      targetRefs: AssumptionSchema.shape.targetRefs.element
        .extend({
          entityIds: EntityRefSchema.array().optional(),
        })
        .array()
        .min(1),
    })
      .array()
      .min(1),
  });

export function applyAdministrativeCommand(
  draft: DomainModelDocument,
  command: AdministrativeCommand,
): void {
  const { op, ...input } = command;
  switch (op) {
    case 'update_model_manifest':
      updateModelManifest(
        draft,
        operatorContracts.update_model_manifest.inputSchema.parse(input),
      );
      return;
    case 'record_assumptions': {
      const { assumptions } = RecordAssumptionsSchema.parse(input);
      for (const assumption of assumptions)
        for (const target of assumption.targetRefs)
          if (target.entityIds)
            target.entityIds = target.entityIds.map((ref) =>
              entityIdOf(draft, ref),
            );
      recordAssumptions(draft, assumptions);
      return;
    }
    case 'resolve_assumptions': {
      const { resolutions } =
        operatorContracts.resolve_assumptions.inputSchema.parse(input);
      resolveAssumptions(draft, resolutions);
      return;
    }
    case 'upsert_dispute_playbacks': {
      const { disputes } =
        operatorContracts.upsert_dispute_playbacks.inputSchema.parse(input);
      upsertDisputePlaybacks(draft, disputes);
      return;
    }
    case 'review_dispute': {
      const { id, status } =
        operatorContracts.review_dispute.inputSchema.parse(input);
      reviewDispute(draft, id, status);
      return;
    }
    case 'rename_flow':
      renameFlow(draft, operatorContracts.rename_flow.inputSchema.parse(input));
      return;
    case 'rename_ubiquitous_term': {
      const parsed = RenameTermPlanInputSchema.parse(input);
      if (parsed.target.kind === 'entity')
        parsed.target.entityId = entityIdOf(draft, parsed.target.entityId);
      renameUbiquitousTerm(draft, parsed);
      return;
    }
    case 'roleify_and_invert_dependency': {
      const { targetConfirmationRef, providerConfirmationRef, socket } =
        operatorContracts.roleify_and_invert_dependency.inputSchema.parse(
          input,
        );
      if (socket.mode === 'reuse') socket.ref = entityIdOf(draft, socket.ref);
      roleifyConfirmationMutator(draft, {
        targetConfirmationRef: entityIdOf(draft, targetConfirmationRef),
        providerConfirmationRef: entityIdOf(draft, providerConfirmationRef),
        socket,
      });
      return;
    }
  }
}
