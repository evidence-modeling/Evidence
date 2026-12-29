import { applyGrowthCommand } from './growthCommands.js';
import type { HostCommand } from '@evidence/model-core/change-plan';
import type { DomainModelDocument } from '@evidence/schema';
import {
  deleteStories,
  DeleteStoriesInputSchema,
  editStorySources,
  stageStoryChanges,
  UpsertStoriesInputSchema,
} from '../mutations/batchStories.js';
import { fail } from '../mutations/guards.js';
import type { OperatorResult } from '../mutations/operators.js';
import { applyAdministrativeCommand } from './administrativeCommands.js';
import { applyGraphCommand } from './graphCommands.js';

/** Host-only commands run on the same isolated draft, never through dispatch. */
export function applyHostCommand(
  draft: DomainModelDocument,
  command: HostCommand,
  createContexts: boolean,
  before: DomainModelDocument,
  record: (id: string) => void,
): OperatorResult | void {
  switch (command.op) {
    case 'assign_fulfillment_context':
    case 'fulfillment_chain':
    case 'settlement_clock':
    case 'trace_sources':
    case 'complete_pair':
      return applyGrowthCommand(draft, before, command);
    case 'merge_entities':
    case 'merge_relationships':
    case 'merge_rule':
    case 'replace_context_roots':
    case 'update_entity':
    case 'rename_entity_identity':
    case 'delete_entities':
    case 'add_attribute':
    case 'update_attribute':
    case 'delete_attribute':
    case 'define_role_capability':
    case 'delete_role_capability':
    case 'bind_field_source':
    case 'update_relationship':
    case 'update_rule':
    case 'patch_rule':
    case 'delete_rule':
      return applyGraphCommand(draft, command, createContexts, record);
    case 'update_model_manifest':
    case 'record_assumptions':
    case 'resolve_assumptions':
    case 'upsert_dispute_playbacks':
    case 'review_dispute':
    case 'rename_flow':
    case 'rename_ubiquitous_term':
    case 'roleify_and_invert_dependency':
      return applyAdministrativeCommand(draft, command, before);
    case 'edit_story_sources': {
      const { op: _, ...input } = command;
      const result = editStorySources(draft, input);
      for (const { id } of input.upsert ?? []) record(id);
      for (const { id } of input.remove ?? []) record(id);
      return result;
    }
    case 'delete_flows':
    case 'domain_story':
    case 'read_story':
    case 'edit_story':
    case 'describe_flow': {
      const { op, ...input } = command;
      if (op === 'delete_flows') {
        return deleteStories(draft, DeleteStoriesInputSchema.parse(input));
      }
      const batch =
        op === 'describe_flow'
          ? { descriptions: [input] }
          : {
              stories: [
                {
                  ...input,
                  kind:
                    op === 'edit_story'
                      ? 'fulfillment'
                      : op === 'domain_story'
                        ? 'domain'
                        : 'read',
                },
              ],
            };
      return stageStoryChanges(draft, UpsertStoriesInputSchema.parse(batch));
    }
    default:
      command satisfies never;
      fail('operator.unknown', '未知的建模指令。');
  }
}
