import type { McpPatchInput } from '@evidence/mcp';
import type { WhatIfFocusContext } from '@evidence/fulfillment';
import { findEntityByRef } from '@evidence/model-session';
import {
  canonicalStepRef,
  isRecord,
  type DomainModelDocument,
} from '@evidence/schema';
import type { ReviewWrite } from './reviewTurn.js';
import {
  prepareMcpReviewWrite,
  validateMcpReviewedChanges,
} from './mcpSessionReviewPolicy.js';
import {
  validateTurnWriteScope,
  type GuidedWriteAuthorization,
  type TurnWriteScope,
} from './turnWriteScope.js';

export type McpWriteAuthority = {
  readOnly: boolean;
  guidedAuthorization?: GuidedWriteAuthorization;
  writeScope?: TurnWriteScope;
  rehearsalSteps?: ReadonlySet<string>;
  whatIf?: WhatIfFocusContext;
  review?: ReviewWrite;
};

type McpWriteAccess = Pick<McpWriteAuthority, 'readOnly' | 'writeScope'> & {
  controller: AbortController;
  readonly sessionToken?: string;
  readonly running: boolean;
};

export type ApproveMcpWrite = (request: {
  taskId: string;
  revision: number;
  patch: McpPatchInput;
  signal: AbortSignal;
}) => Promise<boolean>;

export async function awaitMcpWriteApproval(
  approve: ApproveMcpWrite,
  turn: { id: string; review?: ReviewWrite },
  revision: number,
  patch: McpPatchInput,
  signal: AbortSignal,
): Promise<boolean> {
  const decision = Promise.withResolvers<boolean>();
  const expire = () => {
    if (turn.review) turn.review.rejected = true;
    decision.resolve(false);
  };
  signal.addEventListener('abort', expire, { once: true });
  try {
    void approve({
      taskId: turn.id,
      revision,
      patch: structuredClone(patch),
      signal,
    }).then(decision.resolve, decision.reject);
    return await decision.promise;
  } catch {
    return false;
  } finally {
    signal.removeEventListener('abort', expire);
  }
}

export type McpWriteRejection = {
  error: string;
  code?: string;
  requiredAction?: string;
  keepReview?: boolean;
};

export function checkMcpWriteAccess(
  turn: McpWriteAccess | null,
  sessionToken: string | undefined,
  expectedRevision: number,
  liveRevision: number | undefined,
): McpWriteRejection | undefined {
  if (
    sessionToken !== undefined &&
    (!turn?.running ||
      sessionToken !== turn.sessionToken ||
      turn.controller.signal.aborted)
  )
    return {
      error: '访谈已结束或取消，未提交模型变更。',
      code: 'request.cancelled',
      keepReview: true,
    };
  if (turn && sessionToken === undefined)
    return {
      error: 'AI 正在编辑模型，请等待本轮结束。',
      code: 'service.busy',
      keepReview: true,
    };
  if (turn?.readOnly)
    return {
      error: '本轮探问只读，未提交模型变更。',
      requiredAction: '请用户开启可编辑轮次并确认实际变更。',
      code: 'WRITE_SCOPE_READ_ONLY',
    };
  const scope = turn?.writeScope;
  if (
    scope &&
    (expectedRevision !== scope.revision || liveRevision !== scope.revision)
  )
    return {
      error: '本轮授权的模型修订已变化，请核对当前版本后发起新请求。',
      code: 'WRITE_SCOPE_STALE',
    };
  return undefined;
}

function reject(
  error: string,
  requiredAction?: string,
  code?: string,
): McpWriteRejection {
  return { error, requiredAction, code };
}

function requiresGuidedConfirmation(
  command: McpPatchInput['command'],
  document: DomainModelDocument | undefined,
) {
  switch (command.operator) {
    case 'delete_entities':
    case 'delete_relationships':
    case 'delete_stories':
    case 'rename_ubiquitous_term':
    case 'roleify_and_invert_dependency':
      return true;
    case 'rename_flow':
      return command.input.rename.mode === 'id';
    case 'mutate_rules':
      return Boolean(command.input.removeIds?.length);
    case 'upsert_entities':
      return command.input.entities.some(
        ({ attributes, capabilities, transform }) =>
          attributes?.remove?.length ||
          capabilities?.remove?.length ||
          transform,
      );
    case 'upsert_stories':
      return (
        (command.input.descriptions?.length ?? 0) > 1 ||
        command.input.descriptions?.some(
          ({ description }) => description === null,
        ) ||
        command.input.stories?.some((item) => {
          if (item.kind !== 'fulfillment') return false;
          if (item.story) {
            const replacement = item.story;
            const current = document?.stories.find(
              ({ id }) => id === replacement.id,
            );
            if (
              current?.storytelling &&
              (!replacement.storytelling ||
                current.storytelling.activities?.some(
                  ({ id }) =>
                    !replacement.storytelling?.activities?.some(
                      (item) => item.id === id,
                    ),
                ) ||
                current.storytelling.steps?.some(
                  ({ stepId }) =>
                    !replacement.storytelling?.steps?.some(
                      (note) => note.stepId === stepId,
                    ),
                ))
            )
              return true;
            return current?.steps.some(({ id, values }) => {
              const step = replacement.steps.find((step) => step.id === id);
              const nextValues = step?.values;
              return (
                !step ||
                Object.keys(values).some(
                  (name) =>
                    !isRecord(nextValues) || !Object.hasOwn(nextValues, name),
                )
              );
            });
          }
          return (
            item.steps?.remove?.length ||
            item.steps?.upsert?.some(
              (step) =>
                step.removeValues?.length || step.replaceValues !== undefined,
            )
          );
        })
      );
    default:
      return false;
  }
}

function checkRehearsalWrite(
  command: McpPatchInput['command'],
  steps: ReadonlySet<string>,
  document: DomainModelDocument | undefined,
): McpWriteRejection | undefined {
  if (command.operator !== 'upsert_stories')
    return reject('拟样轮次只能修改已有步骤的演练数据。');
  const { stories, journeys, descriptions, assumptions, disputePlaybacks } =
    command.input;
  if (
    !stories?.length ||
    journeys?.length ||
    descriptions?.length ||
    assumptions?.length ||
    disputePlaybacks?.length
  )
    return reject('拟样轮次只能修改已有步骤的演练数据。');
  for (const item of stories) {
    if (
      item.kind !== 'fulfillment' ||
      item.story ||
      item.forkFrom ||
      item.storytelling ||
      item.cast ||
      !item.storyId ||
      !item.steps?.upsert?.length ||
      item.steps.remove?.length ||
      item.steps.order
    )
      return reject('拟样轮次只能修改已有步骤的演练数据。');
    const { storyId } = item;
    const original = document?.stories.find(({ id }) => id === storyId);
    for (const patch of item.steps.upsert) {
      if (
        !original?.steps.some(({ id }) => id === patch.id) ||
        !steps.has(canonicalStepRef(storyId, patch.id))
      )
        return reject('步骤不在本轮选定的演练缺口范围内。');
      if (
        Object.keys(patch).some(
          (field) => !['id', 'asOf', 'values', 'narration'].includes(field),
        )
      )
        return reject('拟样轮次只能修改 asOf、values 或必要旁白。');
    }
  }
  return undefined;
}

function bindWhatIfWrite(
  request: McpPatchInput,
  whatIf: WhatIfFocusContext | undefined,
  document: DomainModelDocument | undefined,
): McpPatchInput {
  const command = request.command;
  if (
    command.operator === 'grow_fulfillment' &&
    command.input.breachOutcomes?.length &&
    whatIf &&
    whatIf.source !== 'structural'
  ) {
    const breachOutcomes = command.input.breachOutcomes.map((breach) => {
      const ref = document && findEntityByRef(document, breach.requestRef)?.id;
      if ((ref ?? breach.requestRef) !== whatIf.request.id) return breach;
      const { forkSource } = breach;
      if (
        forkSource &&
        (forkSource.storyId !== whatIf.forkSource.storyId ||
          forkSource.stepId !== whatIf.forkSource.stepId)
      )
        throw new Error('违约分支的起点与当前推演步骤不一致。');
      const triggerAsOf = whatIf.forkSource.asOf;
      const asOf = forkSource?.asOf ?? triggerAsOf;
      if (asOf && triggerAsOf && Date.parse(asOf) < Date.parse(triggerAsOf))
        throw new Error('违约分支首步的业务时点不能早于当前推演的触发时点。');
      return {
        ...breach,
        forkSource: {
          ...forkSource,
          ...whatIf.forkSource,
          ...(asOf !== undefined && { asOf }),
        },
      };
    });
    return {
      ...request,
      command: { ...command, input: { ...command.input, breachOutcomes } },
    };
  }
  return request;
}

interface PreparedMcpWrite {
  request: McpPatchInput;
  validateChanges?: (
    before: DomainModelDocument,
    after: DomainModelDocument,
  ) => { error: string; code: string } | undefined;
}

export function prepareMcpWrite(
  request: McpPatchInput,
  document: DomainModelDocument | undefined,
  turn: McpWriteAuthority | null,
): PreparedMcpWrite | McpWriteRejection {
  const command = request.command;
  const scope = turn?.writeScope;
  if (
    scope?.remove ||
    (turn?.guidedAuthorization?.kind === 'confirmed' &&
      command.operator === 'delete_stories')
  ) {
    if (
      !scope?.remove ||
      command.operator !== 'delete_stories' ||
      command.input.cascade ||
      command.input.deleteJourneys ||
      command.input.recycleDomainRefs?.length ||
      (command.input.storyIds?.length ?? 0) +
        (command.input.journeyIds?.length ?? 0) !==
        scope.targets.length ||
      !scope.targets.every(({ type, id }) =>
        (type === 'journey'
          ? command.input.journeyIds
          : command.input.storyIds
        )?.includes(id),
      )
    )
      return reject(
        '本轮只允许删除逐项确认的故事或旅程，不能扩大清理范围。',
        undefined,
        'WRITE_SCOPE_VIOLATION',
      );
  }
  if (
    turn?.guidedAuthorization?.kind === 'draft' &&
    requiresGuidedConfirmation(command, document)
  )
    return reject(
      '删除、批量修改或其他高影响变更须先说明影响并取得确认，未提交模型变更。',
      undefined,
      'WRITE_SCOPE_CONFIRMATION_REQUIRED',
    );
  const reviewed = prepareMcpReviewWrite(command, turn?.review, document);
  if (reviewed && 'error' in reviewed) return reviewed;
  if (turn?.rehearsalSteps) {
    const rejection = checkRehearsalWrite(
      command,
      turn.rehearsalSteps,
      document,
    );
    if (rejection) return rejection;
  }
  return {
    request: reviewed
      ? { ...request, command: reviewed }
      : bindWhatIfWrite(request, turn?.whatIf, document),
    validateChanges: turn
      ? (before, after) =>
          (scope && validateTurnWriteScope(scope, before, after)) ??
          validateMcpReviewedChanges(
            before,
            after,
            command,
            turn.review,
            turn.guidedAuthorization?.kind === 'confirmed'
              ? turn.guidedAuthorization.changes
              : undefined,
          )
      : undefined,
  };
}
