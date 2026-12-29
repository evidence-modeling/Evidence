import { DomainModelValidationError } from '@evidence/model-core';
import type {
  ChangeCommand,
  CommandOrigin,
  HostCommand,
  PlanExecutionScope,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  AssumptionSchema,
  DisputePlaybackSchema,
  isJsonValue,
  type DomainModelDocument,
} from '@evidence/schema';
import { deleteRelationshipMutator } from '../mutations/relationshipMutations.js';
import { deleteRuleMutator } from '../mutations/ruleMutations.js';
import {
  stageStoryChanges,
  UpsertStoriesInputSchema,
} from '../mutations/batchStories.js';
import { invertDependency, spawnVariation } from '../mutations/evolution.js';
import { fail, modelIds } from '../mutations/guards.js';
import { deleteJourney, requireStory } from '../mutations/storyMutations.js';
import { uniqueId } from '../mutations/uniqueId.js';
import {
  recordAssumptions,
  upsertDisputePlaybacks,
} from '../mutations/storyReviewMutations.js';
import { applyHostCommand } from '../session/hostCommands.js';
import { ExecutionContext } from './context.js';
import { applyGraphEdit } from './graph.js';
import { applyRule } from './rules.js';
import type { CommandLocations } from './locations.js';
import {
  executeDraft,
  type MaintainReads,
  type ReadPolicy,
  type ReadEdits,
} from './executeDraft.js';
import type { OperatorResult } from '../mutations/operators.js';

export interface CommandObserver {
  onResult(result: OperatorResult): void;
  onError(error: unknown, draft: DomainModelDocument): void;
}

function readPolicy(commands: readonly PlannedCommand[]): ReadPolicy {
  if (
    commands.some(
      ({ command }) =>
        command.op === 'story' ||
        command.op === 'edit_story' ||
        command.op === 'domain_story' ||
        command.op === 'journey',
    )
  )
    return 'rewrite-sources';
  return commands.every(
    ({ command }) =>
      command.op === 'rename_flow' ||
      command.op === 'delete_flows' ||
      command.op === 'describe_flow' ||
      (command.op === 'edit_story_sources' &&
        (command.upsert === undefined ||
          (Array.isArray(command.upsert) &&
            command.upsert.every(
              (story) => story?.type === 'business_story',
            ))) &&
        (command.remove === undefined ||
          (Array.isArray(command.remove) &&
            command.remove.every(
              (story) => story?.type === 'business_story',
            )))),
  )
    ? 'preserve'
    : 'refresh';
}

function explicitReadEdits(
  before: DomainModelDocument,
  commands: readonly PlannedCommand[],
): ReadEdits | undefined {
  let edits: ReadEdits | undefined;
  let existing: Set<string> | undefined;
  for (const { command } of commands) {
    if (command.op === 'delete_flows' && Array.isArray(command.storyIds)) {
      if (!command.storyIds.length) continue;
      existing ??= new Set(before.readStories.map(({ id }) => id));
      for (const id of command.storyIds)
        if (existing.has(id)) (edits ??= new Map()).set(id, 'replace');
    } else if (command.op === 'edit_story_sources') {
      // A system story can compile to a read record as well as its write steps.
      // Do not let companion projection replace or reintroduce an explicit edit.
      for (const items of [command.upsert, command.remove])
        if (Array.isArray(items))
          for (const item of items)
            if (item?.type !== 'business_story' && typeof item?.id === 'string')
              (edits ??= new Map()).set(item.id, 'replace');
    } else if (
      command.op === 'read_story' &&
      typeof command.story?.id === 'string'
    ) {
      (edits ??= new Map()).set(command.story.id, 'replace');
    } else if (
      command.op === 'describe_flow' &&
      command.type === 'read_story' &&
      !edits?.has(command.id) &&
      !before.readStories.some(
        (read) => read.id === command.id && read.fulfillmentStoryRef,
      )
    ) {
      (edits ??= new Map()).set(command.id, 'description');
    }
  }
  return edits;
}

/** Trusted transaction input, not a plan command or authoring permission. */
export interface PendingAssumptionChoice {
  id: string;
  choice: string;
}

/** The host has checked the base and envelope. Authority is still checked at
 * every command, independently of the origin and declared read/write sets. */
export function executeCommands(
  before: DomainModelDocument,
  commands: readonly PlannedCommand[],
  scope: PlanExecutionScope,
  locations: CommandLocations,
  maintainReads?: MaintainReads,
  observer?: CommandObserver,
  pendingAssumptionChoice?: PendingAssumptionChoice,
) {
  const host = (
    draft: DomainModelDocument,
    command: HostCommand,
    ctx?: ExecutionContext,
  ) => {
    const entityCount = draft.entities.length;
    const result = applyHostCommand(
      draft,
      command,
      scope.createContexts,
      before,
      locations.record,
    );
    ctx?.trackHostCreations(entityCount);
    if (result) observer?.onResult(result);
  };
  const decisions: {
    at: CommandOrigin;
    command: Extract<
      ChangeCommand,
      { op: 'resolve_assumptions' | 'review_dispute' }
    >;
  }[] = [];
  const reviews: {
    at: CommandOrigin;
    command: Extract<ChangeCommand, { op: 'assumption' | 'dispute' }>;
  }[] = [];

  const reads = scope.preserveDerivedReads ? 'preserve' : readPolicy(commands);
  return executeDraft(before, {
    onError(error, draft) {
      if (observer) observer.onError(error, draft);
      else if (error instanceof DomainModelValidationError) {
        locations.locateRemovedDependencies(draft, commands);
        for (const { code, objectId, path } of error.issues)
          if (
            code === 'story.input.required' ||
            code === 'story.observation.required'
          )
            locations.locateStoryInput(draft, objectId, path);
      }
    },
    maintainReads,
    reads,
    readEdits:
      maintainReads && reads !== 'preserve'
        ? explicitReadEdits(before, commands)
        : undefined,
    renameFlow: commands[0].command.op === 'rename_flow',
    apply(draft) {
      const ctx = new ExecutionContext(
        draft,
        scope,
        locations,
        before,
        commands,
      );
      const { allowed } = ctx;
      for (const { command: cmd, origin, stepOrigins } of commands) {
        locations.at = origin;
        switch (cmd.op) {
          case 'create':
            ctx.create(cmd.entity);
            break;
          case 'link':
          case 'represent':
          case 'revoke_representation':
          case 'declare_fields':
          case 'rename':
            applyGraphEdit(ctx, cmd);
            break;
          case 'rule':
          case 'change_rule':
            applyRule(ctx, cmd);
            break;
          case 'remove':
            if (allowed)
              fail(
                'transaction.invalidSource',
                '未授权移除可能影响其他上下文的对象。',
              );
            locations.positions.set(cmd.ref, locations.at);
            switch (cmd.kind) {
              case 'entity':
                ctx.removeEntity(cmd.ref);
                break;
              case 'relationship':
                deleteRelationshipMutator(draft, cmd.ref);
                break;
              case 'rule':
                deleteRuleMutator(draft, cmd.ref);
                break;
              case 'story':
                requireStory(draft, cmd.ref);
                draft.stories = draft.stories.filter(
                  ({ id }) => id !== cmd.ref,
                );
                if (
                  draft.readStories.some(
                    (read) => read.fulfillmentStoryRef === cmd.ref,
                  )
                )
                  draft.readStories = draft.readStories.filter(
                    (read) => read.fulfillmentStoryRef !== cmd.ref,
                  );
                break;
              case 'journey':
                deleteJourney(draft, cmd.ref);
                break;
            }
            break;
          case 'assumption':
          case 'dispute':
            if (allowed)
              fail(
                'transaction.invalidSource',
                '未授权修改跨上下文的审阅事项。',
              );
            reviews.push({ at: locations.at, command: cmd });
            break;
          case 'story': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的故事。');
            const { story } = cmd;
            const result = stageStoryChanges(
              draft,
              UpsertStoriesInputSchema.parse({
                stories: [{ kind: 'fulfillment', story }],
              }),
            );
            locations.locateStory(story, locations.at, stepOrigins);
            observer?.onResult(result);
            break;
          }
          case 'journey': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的旅程。');
            locations.positions.set(cmd.journey.id, locations.at);
            const result = stageStoryChanges(
              draft,
              UpsertStoriesInputSchema.parse({ journeys: [cmd.journey] }),
            );
            observer?.onResult(result);
            break;
          }

          case 'spawn_variation': {
            if (allowed)
              fail(
                'transaction.invalidSource',
                '未授权登记跨上下文的第二例子。',
              );
            const result = spawnVariation(draft, before, cmd);
            observer?.onResult(result);
            break;
          }
          case 'invert_dependency': {
            if (allowed)
              fail('transaction.invalidSource', '未授权反转跨合同依赖。');
            ctx.flushRoots();
            const entityCount = draft.entities.length;
            const { socket } = cmd;
            const result = invertDependency(
              draft,
              before,
              ctx.id(cmd.targetConfirmationRef),
              ctx.id(cmd.providerConfirmationRef),
              socket.mode === 'reuse'
                ? { ...socket, ref: ctx.id(socket.ref) }
                : socket,
            );
            ctx.trackHostCreations(entityCount);
            for (const id of result.createdIds) locations.record(id);
            observer?.onResult(result);
            break;
          }
          default: {
            if (allowed || scope.allowHostCommands !== true)
              fail(
                'transaction.invalidSource',
                '该指令需要宿主授权和完整模型范围。',
              );
            if (!isJsonValue(cmd))
              fail('input.required', '宿主指令必须是可序列化的数据。');
            if (cmd.op === 'rename_flow' && commands.length !== 1)
              fail(
                'flowRename.stalePreview',
                '已预览的流程重命名必须单独提交。',
              );
            if (
              cmd.op === 'resolve_assumptions' ||
              cmd.op === 'review_dispute'
            ) {
              decisions.push({ at: locations.at, command: cmd });
              break;
            }
            // A host edit (e.g. replacing roots) must observe earlier creations.
            ctx.flushRoots();
            locations.at = origin;
            host(draft, cmd, ctx);
            if (cmd.op === 'describe_flow' && cmd.type === 'read_story')
              locations.record(cmd.id);
            if (cmd.op === 'domain_story' || cmd.op === 'read_story')
              locations.locateStory(cmd.story, locations.at, stepOrigins);
            if (cmd.op === 'edit_story')
              locations.locateStory(
                requireStory(draft, cmd.storyId),
                locations.at,
                stepOrigins,
              );
            break;
          }
        }
      }

      ctx.flushRoots();
      for (const review of reviews) {
        locations.at = review.at;
        const cmd = review.command;
        if (cmd.op === 'assumption') {
          const id = uniqueId(
            'assumption',
            cmd.assumption.summary,
            modelIds(draft),
          );
          recordAssumptions(draft, [
            AssumptionSchema.parse({
              ...cmd.assumption,
              id,
              status: 'ai_assumed',
            }),
          ]);
          locations.positions.set(id, locations.at);
        } else {
          const id = uniqueId('dispute', cmd.dispute.title, modelIds(draft));
          upsertDisputePlaybacks(draft, [
            DisputePlaybackSchema.parse({
              ...cmd.dispute,
              id,
              status: 'pending_review',
            }),
          ]);
          locations.positions.set(id, locations.at);
        }
      }
    },
    decide(draft) {
      for (const decision of decisions) {
        locations.at = decision.at;
        host(draft, decision.command);
      }
      if (!pendingAssumptionChoice) return;
      locations.at = { kind: 'operator', name: 'resolve_assumptions' };
      const { id, choice } = pendingAssumptionChoice;
      const item = draft.assumptions?.find((item) => item.id === id);
      if (
        !item ||
        item.status !== 'ai_assumed' ||
        item.currentChoice === choice
      )
        fail('operator.rejected', '该假设已不适用此次业务更正。');
      const option = item.alternatives.find(({ label }) => label === choice);
      host(draft, {
        op: 'resolve_assumptions',
        resolutions: [
          option
            ? { id, action: 'select_alternative', alternativeId: option.id }
            : { id, action: 'override', choice },
        ],
      });
    },
  });
}
