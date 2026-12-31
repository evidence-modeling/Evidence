import { ZodError } from 'zod';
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
  canonicalStepRef,
  DisputePlaybackSchema,
  isJsonValue,
  isRecord,
  type DomainModelDocument,
  type Story,
  type StoryProvenance,
} from '@evidence/schema';
import { deleteRelationshipMutator } from '../mutations/relationshipMutations.js';
import { deleteRuleMutator } from '../mutations/ruleMutations.js';
import {
  editStorySources,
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
import { executeDraft } from './executeDraft.js';
import type { OperatorResult } from '../mutations/operators.js';

export interface CommandObserver {
  onResult(result: OperatorResult): void;
  onError(error: unknown, draft: DomainModelDocument): void;
}

/** Trusted transaction input, not a plan command or authoring permission. */
export interface PendingAssumptionChoice {
  id: string;
  choice: string;
}

function checkFulfillmentProvenance(
  draft: DomainModelDocument,
  id: string,
  provenance: StoryProvenance | undefined,
) {
  const existing =
    draft.stories.find((s) => s.id === id) ??
    draft.readStories.find((s) => s.id === id && !s.rootEntityRef);
  if (provenance !== (existing ? existing.provenance : 'simulation'))
    fail(
      'transaction.invalidSource',
      '新建履约故事必须标注模拟出处，不能变更已有故事的出处。',
    );
}

/** Resolve only entity slots. Text, aliases, bindings and sample data are not entity keys. */
function bindAuthoredStory(
  source: Story,
  ctx: ExecutionContext,
  origin: CommandOrigin,
  origins?: Record<string, CommandOrigin>,
) {
  const { id, locations } = ctx;
  const owners = (item: Pick<Story, 'contextRef' | 'rootEntityRef'>) => ({
    ...(item.contextRef !== undefined && { contextRef: id(item.contextRef) }),
    ...(item.rootEntityRef !== undefined && {
      rootEntityRef: id(item.rootEntityRef),
    }),
  });
  const cast = (bindings: Story['cast']) =>
    Array.isArray(bindings)
      ? {
          cast: bindings.map((binding) =>
            isRecord(binding)
              ? { ...binding, roleRef: id(binding.roleRef) }
              : binding,
          ),
        }
      : {};
  if (!Array.isArray(source.scenes)) fail('input.required', '缺少故事的幕。');
  const story = {
    ...source,
    ...owners(source),
    ...cast(source.cast),
    ...(Array.isArray(source.fixtures) && {
      fixtures: source.fixtures.map((f) =>
        isRecord(f) ? { ...f, workObjectRef: id(f.workObjectRef) } : f,
      ),
    }),
    ...(Array.isArray(source.storytelling?.activities) && {
      storytelling: {
        ...source.storytelling,
        activities: source.storytelling.activities.map((a) =>
          isRecord(a) && a.objectRef !== undefined
            ? { ...a, objectRef: id(a.objectRef) }
            : a,
        ),
      },
    }),
    ...(Array.isArray(source.composition?.prerequisiteBindings) && {
      composition: {
        ...source.composition,
        prerequisiteBindings: source.composition.prerequisiteBindings.map(
          (b) =>
            b?.instanceOverrides?.cast
              ? {
                  ...b,
                  instanceOverrides: {
                    ...b.instanceOverrides,
                    ...cast(b.instanceOverrides.cast),
                  },
                }
              : b,
        ),
      },
    }),
    scenes: source.scenes.map((scene) => {
      if (!isRecord(scene) || !Array.isArray(scene.steps))
        fail('input.required', '缺少故事步骤。');
      return {
        ...scene,
        steps: scene.steps.map((step) => {
          if (!isRecord(step)) fail('input.required', '缺少故事步骤。');
          locations.at =
            (typeof step.id === 'string' &&
              origins?.[canonicalStepRef(source.id, step.id)]) ||
            origin;
          if (step.kind === 'reference' && step.overrides?.cast)
            return {
              ...step,
              overrides: { ...step.overrides, ...cast(step.overrides.cast) },
            };
          if (step.kind !== 'operation') return step;
          return {
            ...step,
            ...owners(step),
            actorRef: id(step.actorRef),
            objectRef: id(step.objectRef),
            ...('targetActorRef' in step &&
              step.targetActorRef !== undefined && {
                targetActorRef: id(step.targetActorRef),
              }),
            ...(Array.isArray(step.deniedActorRefs) && {
              deniedActorRefs: step.deniedActorRefs.map(id),
            }),
          };
        }),
      };
    }),
  };
  locations.at = origin;
  locations.locateSource(source, origin, origins);
  return story;
}

/** The host has checked the base and envelope. Authority is still checked at
 * every command, independently of the origin and declared read/write sets. */
export function executeCommands(
  before: DomainModelDocument,
  commands: readonly PlannedCommand[],
  scope: PlanExecutionScope,
  locations: CommandLocations,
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
      // A source batch may retire both a callee and its callers, or replace a
      // caller in the immediately following author_sources declaration.
      let removals: { type: 'story'; id: string }[] | undefined;
      for (const [
        index,
        { command: cmd, origin, stepOrigins },
      ] of commands.entries()) {
        locations.at = origin;
        switch (cmd.op) {
          case 'create':
            ctx.create(cmd.entity, cmd.parentRef);
            break;
          case 'link':
          case 'represent':
          case 'revoke_representation':
          case 'declare_fields':
          case 'change_access':
          case 'change_delivery':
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
              case 'story': {
                const next = commands[index + 1]?.command;
                const more =
                  next?.op === 'author_sources' ||
                  (next?.op === 'remove' && next.kind === 'story');
                if (
                  more ||
                  removals ||
                  draft.storyLayout ||
                  !draft.stories.some(({ id }) => id === cmd.ref)
                ) {
                  (removals ??= []).push({ type: 'story', id: cmd.ref });
                  if (more) break;
                  editStorySources(draft, { remove: removals });
                  removals = undefined;
                  break;
                }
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
              }
              case 'journey':
                if (
                  draft.storyLayout &&
                  draft.businessStories?.some(
                    (s) => s.id === cmd.ref && s.assembly,
                  )
                )
                  editStorySources(draft, {
                    remove: [{ type: 'story', id: cmd.ref }],
                  });
                else deleteJourney(draft, cmd.ref);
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
          case 'author_sources': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的故事。');
            ctx.flushRoots();
            locations.at = origin;
            const upsert = cmd.sources.map((source) => {
              if (
                !isRecord(source) ||
                typeof source.id !== 'string' ||
                !isRecord(source.inputs)
              )
                fail('input.required', '缺少故事及其输入声明。');
              const sourceOrigin =
                stepOrigins && Object.hasOwn(stepOrigins, source.id)
                  ? stepOrigins[source.id]
                  : origin;
              locations.at = sourceOrigin;
              const inputs = Object.fromEntries(
                Object.entries(source.inputs).map(([key, ref]) => [
                  key,
                  ctx.id(ref),
                ]),
              );
              if (source.type === 'story')
                return bindAuthoredStory(
                  { ...source, inputs },
                  ctx,
                  sourceOrigin,
                  stepOrigins,
                );
              if (source.type === 'business_story') {
                if (
                  !Array.isArray(source.scenes) ||
                  !source.scenes.every(isRecord)
                )
                  fail('input.required', '缺少业务故事的幕。');
                locations.locateSource(source, sourceOrigin, stepOrigins);
                return { ...source, inputs };
              }
              if (!Array.isArray(source.steps))
                fail('input.required', '缺少系统故事步骤。');
              // Only bind entity slots. A narrative, sample value or scene alias can equal a new entity key.
              const steps = source.steps.map((step) => {
                if (!isRecord(step))
                  fail('input.required', '缺少系统故事步骤。');
                locations.at =
                  (typeof step.id === 'string' &&
                    stepOrigins?.[canonicalStepRef(source.id, step.id)]) ||
                  sourceOrigin;
                return {
                  ...step,
                  actorRef: ctx.id(step.actorRef),
                  ...('entityRef' in step && {
                    entityRef: ctx.id(step.entityRef),
                  }),
                  ...('evidenceRef' in step && {
                    evidenceRef: ctx.id(step.evidenceRef),
                  }),
                  ...('targetActorRef' in step &&
                    step.targetActorRef !== undefined && {
                      targetActorRef: ctx.id(step.targetActorRef),
                    }),
                  ...(Array.isArray(step.deniedActorRefs) && {
                    deniedActorRefs: step.deniedActorRefs.map(ctx.id),
                  }),
                };
              });
              locations.at = sourceOrigin;
              locations.locateSource(source, sourceOrigin, stepOrigins);
              return {
                ...source,
                inputs,
                steps,
                contextRef: ctx.id(source.contextRef),
                ...(source.type === 'domain_story' && {
                  rootEntityRef: ctx.id(source.rootEntityRef),
                }),
              };
            });
            try {
              const result = editStorySources(
                draft,
                { upsert, remove: removals },
                true,
              );
              removals = undefined;
              locations.locateGenerated(draft, stepOrigins);
              observer?.onResult(result);
            } catch (error) {
              // Lowering errors carry a qualified operation before there is an IR index.
              if (error instanceof Error && stepOrigins) {
                const ref = error.message.split(':', 1)[0]!;
                if (Object.hasOwn(stepOrigins, ref))
                  locations.at = stepOrigins[ref]!;
              }
              if (error instanceof ZodError) {
                const [collection, index, ...path] = error.issues[0].path;
                if (collection === 'upsert' && typeof index === 'number')
                  locations.at = locations.origin(
                    upsert[index]?.id,
                    `upsert.${path.join('.')}`,
                  );
              }
              throw error;
            }
            break;
          }
          case 'story': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的故事。');
            const { story } = cmd;
            if (!scope.allowHostCommands)
              checkFulfillmentProvenance(draft, story.id, story.provenance);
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
