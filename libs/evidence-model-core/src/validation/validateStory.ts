import {
  type DomainModelDocument,
  expectedStoryRejectionStatus,
  isContractContext,
  isEvidenceEntity,
  isFulfillmentRequest,
  isPreContractContext,
  isPartyRole,
  timeAttributeOf,
  type EntityAST,
  decisionRequestRef,
  isRuleClockBinding,
  type RuleAST,
  type RoleEntityAST,
  type DomainStoryAST,
  type ReadStoryAST,
  isTimestampText,
  isStoryValueOfType,
  type StoryFixtureAST,
  type StoryStepAST,
} from '@evidence/schema';

import { isDomainParticipant } from '../queries/domainParticipant.js';
import { storyCastBindingIssue } from '../queries/storyCast.js';
import {
  isStoryCaller,
  isStoryEvidenceSlot,
  isTerminalHandoff,
  isStoryWorkObject,
} from '../queries/storyWorkObject.js';
import {
  buildStoryDependencyGraph,
  missingRemedyEvidence,
  forkClockConflict,
  deriveStoryStepInputs,
  storyStepObservations,
  validateStoryStepValues,
  storyLineage,
  storyRehearsalValues,
  type OwnedStoryStep,
} from '../queries/storyLineage.js';
import type { ValidationCode } from './errors.js';
import type { StoryExecutionIndex } from '../story/storySources.js';
import { addIssue, type IssueContext, type ModelIndex } from './modelIndex.js';
import { isStoryInputResource } from './storyInputResource.js';
import { signingContextsOf } from './validateRelationship.js';

type Report = (
  code: ValidationCode,
  path: (string | number)[],
  message: string,
) => void;

function validateFixtureValues(
  entity: EntityAST,
  values: StoryFixtureAST['values'],
  report: Report,
): void {
  for (const [name, value] of Object.entries(values)) {
    const attribute = entity.attributes?.find((item) => item.name === name);
    if (!attribute || !isStoryValueOfType(value, attribute.valueType))
      report(
        'story.value',
        ['values', name],
        `unknown or invalid attribute '${entity.id}.${name}'`,
      );
  }
}

function isEarlier(
  source: { asOf?: string },
  target: { asOf?: string },
): boolean {
  return (
    !source.asOf ||
    !target.asOf ||
    Date.parse(source.asOf) <= Date.parse(target.asOf)
  );
}

const observationGraph = (
  entities: ReadonlyMap<string, EntityAST>,
  outgoing: ModelIndex['outgoing'],
) => ({
  getEntity: (id: string) => entities.get(id),
  outgoing: (id: string) => outgoing.get(id) ?? [],
});

export function validateStoryInstanceValues(
  steps: readonly OwnedStoryStep[],
  document: DomainModelDocument,
  entities: ReadonlyMap<string, EntityAST>,
  outgoing: ModelIndex['outgoing'],
  report: Report,
): void {
  for (const fact of steps) {
    const { ref, step, rehearsal } = fact;
    const entity = entities.get(step.workObjectRef);
    if (!rehearsal || !entity) continue;
    const reportValue: Report = (code, path, message) =>
      report(code, path, `story instance '${ref}': ${message}`);
    try {
      storyRehearsalValues(fact, entity, document.rules);
    } catch (error) {
      reportValue('story.value', ['asOf'], String(error));
    }
    if (!rehearsal.values) continue;
    const inputs = deriveStoryStepInputs(
      entity,
      document.rules,
      outgoing.get(entity.id) ?? [],
      entities,
    );
    for (const { kind, name, message } of validateStoryStepValues(
      inputs,
      rehearsal.values,
      storyStepObservations(
        entity,
        document.rules,
        observationGraph(entities, outgoing),
      ),
    ))
      if (kind === 'invalid')
        reportValue('story.value', ['values', name], message);
  }
}

function validateRemedyCause(
  fact: OwnedStoryStep,
  preceding: ReadonlyMap<string, OwnedStoryStep>,
  targets: ReadonlyMap<string, readonly (string | undefined)[]>,
  rules: ReadonlyMap<string, RuleAST>,
  entities: ReadonlyMap<string, EntityAST>,
  triggerRef: string | undefined,
  report: Report,
  automaticExpiry: boolean,
): boolean {
  if (!targets.size) return false;
  const causes = ({ step, resolveRef }: OwnedStoryStep) =>
    [
      ...step.basedOn,
      ...Object.values(step.pathParameters ?? {}).map(({ stepRef }) => stepRef),
    ].map(resolveRef);
  const requests: OwnedStoryStep[] = [];
  for (const ref of new Set(causes(fact))) {
    // The ancestry below handles a confirmation or other intermediate evidence.
    if (targets.has(preceding.get(ref)?.step.workObjectRef ?? ''))
      requests.push(preceding.get(ref)!);
  }
  if (!requests.length) {
    const pending = new Set(causes(fact));
    for (const ref of pending) {
      const parent = preceding.get(ref);
      if (!parent) continue;
      if (targets.has(parent.step.workObjectRef)) requests.push(parent);
      else for (const ancestor of causes(parent)) pending.add(ancestor);
    }
  }
  if (requests.length !== 1) return false;
  const request = requests[0]!;
  const requestRef = request.step.workObjectRef;
  const linked = targets
    .get(requestRef)
    ?.filter((ref): ref is string => ref !== undefined);
  const candidates = [...rules.values()].filter(
    (rule) => rule.kind === 'breach' && decisionRequestRef(rule) === requestRef,
  );
  if (
    (!candidates.length && !automaticExpiry) ||
    (triggerRef &&
      (!candidates.some(({ id }) => id === triggerRef) ||
        (linked?.length && !linked.includes(triggerRef))))
  ) {
    report(
      'story.fork',
      ['basedOn'],
      triggerRef
        ? `remedy requires a breach rule for request '${request.ref}'; '${triggerRef}' does not decide it`
        : `remedy for request '${request.ref}' has no breach rule`,
    );
    return true;
  }
  const entity = entities.get(requestRef)!;
  const field = timeAttributeOf(entity, 'deadline');
  if (
    !field ||
    request.origin === 'prerequisite' ||
    request.rehearsal ||
    candidates.some((rule) => rule.trigger?.event !== 'on_deadline')
  )
    return true;
  const callerDeadline = deriveStoryStepInputs(
    entity,
    [...rules.values()],
    [],
    entities,
  ).some(({ name }) => name === field.name);
  const due = request.step.values[field.name];
  const at = fact.step.asOf;
  if (!callerDeadline || !isTimestampText(due) || !isTimestampText(at))
    return true;
  const elapsed = Date.parse(at) - Date.parse(due);
  if (elapsed > 0) return true;
  // Only a rule that can decide this remedy can delegate equality to CEL.
  const clockBound = candidates.some(
    (rule) =>
      (!triggerRef || rule.id === triggerRef) &&
      (!linked?.length || linked.includes(rule.id)) &&
      Object.entries(rule.bindings).some(([name, binding]) =>
        isRuleClockBinding(name, binding),
      ),
  );
  const inclusive = clockBound || (automaticExpiry && !candidates.length);
  if (elapsed === 0 && inclusive) return true;
  const boundary = inclusive ? 'at or after' : 'strictly after';
  report(
    'story.fork',
    ['asOf'],
    `remedy for request '${request.ref}' at ${at} requires a time ${boundary} deadline ${due} (${candidates.map(({ id }) => id).join(', ')})`,
  );
  return true;
}

function validateFork(
  story: Pick<ReadStoryAST, 'kind' | 'primaryContextRef' | 'forkedFrom'>,
  firstAsOf: string | undefined,
  stories: ReadonlyMap<string, DomainStoryAST>,
  entities: ReadonlyMap<string, EntityAST>,
  rules: ReadonlyMap<string, RuleAST>,
  remedySources: ReadonlySet<string>,
  report: Report,
): void {
  if (
    story.kind === 'breach_branch' &&
    !isContractContext(entities.get(story.primaryContextRef))
  )
    report(
      'story.fork',
      ['primaryContextRef'],
      'a breach branch requires a Contract Context',
    );
  const fork = story.forkedFrom;
  if (!fork) return;
  if (
    fork.triggerRuleRef &&
    !['breach', 'completion'].includes(
      rules.get(fork.triggerRuleRef)?.kind ?? '',
    )
  )
    report(
      'story.fork',
      ['forkedFrom', 'triggerRuleRef'],
      `expected a breach or completion rule at '${fork.triggerRuleRef}'`,
    );
  const parent = stories.get(fork.storyId);
  if (parent?.primaryContextRef !== story.primaryContextRef)
    report(
      'story.fork',
      ['forkedFrom', 'storyId'],
      'a breach branch must fork within its own context',
    );
  const anchor = parent?.steps.find(({ id }) => id === fork.stepId);
  const evidence = anchor && entities.get(anchor.workObjectRef);
  if (
    !anchor ||
    expectedStoryRejectionStatus(anchor) !== undefined ||
    !isEvidenceEntity(evidence) ||
    (!isFulfillmentRequest(evidence) && !remedySources.has(evidence.id))
  )
    report(
      'story.fork',
      ['forkedFrom', 'stepId'],
      'expected a fulfillment request or evidence with an outgoing compensation or escalation reference',
    );
  if (
    anchor &&
    fork.asOf &&
    forkClockConflict(fork.asOf, anchor.asOf, firstAsOf)
  )
    report(
      'story.fork',
      ['forkedFrom', 'asOf'],
      'forkedFrom.asOf must be between the parent anchor and the first branch step',
    );
}

/** A dangling target must not hide independent invalid samples in the same draft. */
export function validateUnlinkedSamples(
  document: DomainModelDocument,
  index: ModelIndex,
  ctx: IssueContext,
) {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const graph = observationGraph(entities, index.outgoing);
  for (const [i, story] of document.stories.entries()) {
    if (
      story.kind === 'breach_branch' &&
      story.contextRef &&
      !isContractContext(entities.get(story.contextRef))
    )
      addIssue(
        ctx,
        'story.fork',
        ['stories', i, 'contextRef'],
        'a breach branch requires a Contract Context',
        story.id,
      );
    for (const [j, scene] of story.scenes.entries())
      for (const [k, step] of scene.steps.entries()) {
        if (step.kind !== 'operation' || !('values' in step) || !step.values)
          continue;
        const entity = entities.get(step.objectRef);
        if (!isStoryWorkObject(entity)) continue;
        const inputs = deriveStoryStepInputs(
          entity,
          document.rules,
          graph.outgoing(entity.id),
          entities,
        );
        const observations = storyStepObservations(
          entity,
          document.rules,
          graph,
        );
        for (const { kind, name, message } of validateStoryStepValues(
          inputs,
          step.values,
          observations,
        ))
          if (kind === 'invalid')
            addIssue(
              ctx,
              'story.value',
              ['stories', i, 'scenes', j, 'steps', k, 'values', name],
              message,
              story.id,
            );
      }
  }
}

export function validateStories(
  document: DomainModelDocument,
  { issueStories, readStories }: StoryExecutionIndex,
  outgoing: ModelIndex['outgoing'],
  ctx: IssueContext,
  warnings?: IssueContext,
): void {
  const stories = new Map(issueStories.map((story) => [story.id, story]));
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const rules = new Map(document.rules.map((rule) => [rule.id, rule]));
  const remedySources = new Set(
    document.relationships
      .filter(
        (edge) =>
          edge.flowKind === 'breach_compensation' ||
          edge.flowKind === 'escalation' ||
          edge.flowKind === 'automatic_expiry',
      )
      .map((edge) => edge.sourceRef),
  );
  const remedyTargets = new Map<string, Map<string, (string | undefined)[]>>();
  const automaticRecords = new Set<string>();
  for (const edge of document.relationships) {
    if (
      edge.kind !== 'references' ||
      !isFulfillmentRequest(entities.get(edge.targetRef)) ||
      !(
        edge.flowKind === 'breach_compensation' ||
        edge.flowKind === 'automatic_expiry' ||
        (edge.flowKind === 'escalation' && edge.terminalRemedyKind)
      )
    )
      continue;
    if (edge.terminalRemedyKind === 'auto_expire')
      automaticRecords.add(edge.sourceRef);
    const targets =
      remedyTargets.get(edge.sourceRef) ??
      new Map<string, (string | undefined)[]>();
    const links = targets.get(edge.targetRef) ?? [];
    links.push(edge.breachRuleRef);
    targets.set(edge.targetRef, links);
    remedyTargets.set(edge.sourceRef, targets);
  }
  const dependencyGraph = buildStoryDependencyGraph(issueStories);
  let channelParties: Map<string, RoleEntityAST[]> | undefined;
  const queriesByOwner = new Map(
    readStories.flatMap((read) =>
      read.fulfillmentStoryRef === undefined
        ? []
        : [
            [
              read.fulfillmentStoryRef,
              new Map(read.steps.map((step) => [step.id, step])),
            ] as const,
          ],
    ),
  );
  for (const [position, story] of issueStories.entries()) {
    const report: Report = (code, path, message) =>
      addIssue(
        ctx,
        code,
        ['issueStories', position, ...path],
        message,
        story.id,
      );
    const warn: Report | undefined =
      warnings &&
      ((code, path, message) =>
        addIssue(
          warnings,
          code,
          ['issueStories', position, ...path],
          message,
          story.id,
        ));
    const trigger = story.forkedFrom?.triggerRuleRef;
    const queries = queriesByOwner.get(story.id);
    const context = entities.get(story.primaryContextRef);
    if (!isContractContext(context) && !isPreContractContext(context))
      report(
        'story.reference',
        ['primaryContextRef'],
        `expected a Contract or Pre-contract Context at '${story.primaryContextRef}'`,
      );
    for (const [index, { objectRef }] of (
      story.storytelling?.activities ?? []
    ).entries()) {
      if (objectRef && !entities.has(objectRef))
        report(
          'story.reference',
          ['storytelling', 'activities', index, 'objectRef'],
          `找不到故事活动的工作对象 '${objectRef}'`,
        );
    }
    for (const [index, { roleRef }] of (story.cast ?? []).entries()) {
      const reads =
        queries &&
        [...queries.values()].some(({ actorRef }) => actorRef === roleRef);
      const issue =
        reads && entities.get(roleRef)?.category === 'role'
          ? undefined
          : storyCastBindingIssue(roleRef, story, entities);
      if (issue) report('story.reference', ['cast', index, 'roleRef'], issue);
    }
    const inputEntities = new Map<string, string>();
    for (const [index, input] of (story.inputs ?? []).entries()) {
      const entity = entities.get(input.entityRef);
      if (!isStoryInputResource(entity))
        report(
          'story.reference',
          ['inputs', index, 'entityRef'],
          'expected a resource or evidence work object for this input',
        );
      inputEntities.set(`${story.id}#${input.id}`, input.entityRef);
    }
    if (story.kind === 'breach_branch' || story.forkedFrom) {
      let first:
        | { asOf?: string; sequence: number; sourcePosition?: number }
        | undefined;
      for (const step of story.steps)
        if (
          !first ||
          (step.sourcePosition ?? step.sequence) <
            (first.sourcePosition ?? first.sequence)
        )
          first = step;
      if (queries)
        for (const step of queries.values())
          if (
            !first ||
            (step.sourcePosition ?? step.sequence) <
              (first.sourcePosition ?? first.sequence)
          )
            first = step;
      validateFork(
        story,
        first?.asOf,
        stories,
        entities,
        rules,
        remedySources,
        report,
      );
    }
    let lineage: ReturnType<typeof storyLineage>;
    try {
      lineage = storyLineage(stories, story.id, dependencyGraph);
    } catch (error) {
      report(
        'story.fork',
        [story.prerequisites?.length ? 'prerequisites' : 'forkedFrom'],
        String(error),
      );
      continue;
    }
    for (const [index, edge] of (story.prerequisites ?? []).entries()) {
      const error = missingRemedyEvidence(
        story,
        edge,
        stories.get(edge.storyId)!,
        entities,
      );
      if (error) report('story.dependency', ['prerequisites', index], error);
    }
    // Templates are declared through input slots or delegated evidence roles in the lineage.
    const template = lineage.steps.some(
      ({ storyId, step }) =>
        !!stories.get(storyId)?.inputs?.length ||
        isStoryEvidenceSlot(entities.get(step.workObjectRef)),
    );
    const stepRefs = new Set(lineage.steps.map(({ ref }) => ref));
    const preceding = new Map<string, StoryStepAST | StoryFixtureAST>();
    for (const { origin, fixture, ref, resolveRef } of lineage.fixtures) {
      let valid = true;
      const issue: Report = (code, path, message) => {
        valid = false;
        if (origin === 'local')
          report(
            code,
            ['fixtures', story.fixtures!.indexOf(fixture), ...path],
            message,
          );
      };
      const entity = entities.get(fixture.workObjectRef);
      if (!isDomainParticipant(entity, entities))
        issue(
          'story.reference',
          ['workObjectRef'],
          `expected a participant owned by a Domain Context at '${fixture.workObjectRef}'`,
        );
      else validateFixtureValues(entity, fixture.values, issue);
      const check = (ref: string, location: (string | number)[]) => {
        const source = preceding.get(resolveRef(ref));
        if (!source)
          issue(
            'story.dependency',
            location,
            `'${ref}' must reference a preceding fixture`,
          );
      };
      fixture.dependsOn?.forEach((ref, i) => check(ref, ['dependsOn', i]));
      for (const [name, source] of Object.entries(fixture.pathParameters ?? {}))
        check(source.stepRef, ['pathParameters', name, 'stepRef']);
      if (valid) preceding.set(ref, fixture);
    }
    const precedingSteps = new Map<string, OwnedStoryStep>();
    let firstRemedy = true;
    for (const fact of lineage.steps) {
      const { origin, step, ref, resolveRef } = fact;
      if (origin === 'local') {
        const path = ['steps', story.steps.indexOf(step)];
        const issue: Report = (code, location, message) =>
          report(code, [...path, ...location], message);
        const entity = entities.get(step.workObjectRef);
        const role = entities.get(step.actorRef);
        if (!isStoryCaller(role, entity))
          issue(
            'story.reference',
            ['actorRef'],
            'Use a party role or a third-party callback declared on this confirmation. Capability outputs supply fields, not proof of fulfillment.',
          );
        if (
          step.targetActorRef &&
          entities.get(step.targetActorRef)?.category !== 'role'
        )
          issue(
            'story.reference',
            ['targetActorRef'],
            `expected a role at '${step.targetActorRef}'`,
          );
        for (const [i, denied] of (step.deniedActorRefs ?? []).entries())
          if (!isStoryCaller(entities.get(denied), entity))
            issue(
              'story.reference',
              ['deniedActorRefs', i],
              `Expected a denied party role or a third-party callback declared on this confirmation at '${denied}'.`,
            );
        if (!isStoryWorkObject(entity))
          issue(
            'story.reference',
            ['workObjectRef'],
            `expected evidence or an evidence role at '${step.workObjectRef}'`,
          );
        else if (
          entity.category === 'evidence' &&
          entity.kind === 'other_evidence' &&
          !automaticRecords.has(entity.id) &&
          !isTerminalHandoff(entity.id, outgoing.get(entity.id) ?? [], (ref) =>
            entities.get(ref),
          )
        )
          issue(
            'story.reference',
            ['workObjectRef'],
            `other_evidence '${entity.id}' cannot be a standalone story step unless it is an escalation hand-off; model independently emitted confirmations as fulfillment_confirmation, or keep external/supporting originals as referenced evidence without a story step`,
          );
        else {
          if (
            entity.category === 'evidence' &&
            isPartyRole(role) &&
            step.expect?.['$.status'] !== 403
          ) {
            const signer = isContractContext(context)
              ? entities.get(context.rootRefs?.[0] ?? '')
              : undefined;
            const responsible =
              role.contextRef === entity.contextRef &&
              (signer?.category !== 'evidence' ||
                signer.roleRefs?.includes(role.id)) &&
              (entity.responsibleRoleRef === undefined ||
                entity.responsibleRoleRef === role.id);
            let acceptsProposal = false;
            if (
              !responsible &&
              entity.kind === 'contract' &&
              isPreContractContext(entities.get(role.contextRef))
            ) {
              const causes = [
                ...step.basedOn,
                ...Object.values(step.pathParameters ?? {}).map(
                  ({ stepRef }) => stepRef,
                ),
              ];
              for (const cause of causes) {
                const ref = resolveRef(cause);
                const basis =
                  preceding.get(ref)?.workObjectRef ?? inputEntities.get(ref);
                const proposal =
                  basis === undefined ? undefined : entities.get(basis);
                if (
                  proposal?.category !== 'evidence' ||
                  proposal.kind !== 'proposal' ||
                  proposal.contextRef !== role.contextRef ||
                  !outgoing
                    .get(proposal.id)
                    ?.some(
                      (edge) =>
                        edge.targetRef === entity.id &&
                        signingContextsOf(edge, (ref) => entities.get(ref)),
                    )
                )
                  continue;
                if (!channelParties) {
                  const played = new Set(
                    document.relationships
                      .filter((edge) => edge.kind === 'plays_role')
                      .map((edge) => edge.targetRef),
                  );
                  channelParties = Map.groupBy(
                    [...entities.values()].filter(
                      (member): member is RoleEntityAST =>
                        isPartyRole(member) && played.has(member.id),
                    ),
                    ({ contextRef }) => contextRef,
                  );
                }
                const parties = channelParties.get(role.contextRef) ?? [];
                acceptsProposal =
                  parties.some(({ id }) => id === role.id) &&
                  (role.id !== proposal.responsibleRoleRef ||
                    parties.length === 1);
                if (acceptsProposal) break;
              }
            }
            if (!responsible && !acceptsProposal)
              issue(
                'story.reference',
                ['actorRef'],
                'expected a party or delegate authorized to issue this evidence',
              );
          }
          const inputs = deriveStoryStepInputs(
            entity,
            document.rules,
            outgoing.get(entity.id) ?? [],
            entities,
          );
          const observations = storyStepObservations(
            entity,
            document.rules,
            observationGraph(entities, outgoing),
          );
          const draft = !step.asOf && !Object.keys(step.values).length;
          for (const { kind, name, message } of validateStoryStepValues(
            inputs,
            step.values,
            observations,
          )) {
            const code =
              kind === 'missing-observation'
                ? 'story.observation.required'
                : kind === 'missing'
                  ? 'story.input.required'
                  : 'story.value';
            // Tracing an existing confirmation and recording the simulated
            // receipt are separate edits. Compilation still requires the sample.
            const pendingReceipt =
              kind === 'missing-observation' &&
              entity.attributes?.some(
                (field) =>
                  field.name === name && field.source?.kind === 'reference',
              );
            if (kind !== 'invalid' && (draft || template || pendingReceipt))
              warn?.(code, [...path, 'values', name], message);
            else issue(code, ['values', name], message);
          }
          if (entity.contextRef !== story.primaryContextRef)
            issue(
              'story.reference',
              ['workObjectRef'],
              `work object '${entity.id}' is outside the story's primary context`,
            );
        }
        const check = (ref: string, location: (string | number)[]) => {
          const resolved = resolveRef(ref);
          if (inputEntities.has(resolved)) return;
          const source = preceding.get(resolved);
          const message = `'${ref}' must reference a preceding fixture or step at or before this business clock`;
          const localPrefix = `${story.id}#`;
          const query = resolved.startsWith(localPrefix)
            ? queries?.get(resolved.slice(localPrefix.length))
            : undefined;
          if (query) {
            if (
              (query.sourcePosition ?? query.sequence) >=
                (step.sourcePosition ?? step.sequence) ||
              query.readKind.endsWith('_collection') ||
              expectedStoryRejectionStatus(query) !== undefined ||
              !isEarlier(query, step)
            )
              issue('story.dependency', location, message);
            return;
          }
          if (
            !source &&
            !stepRefs.has(resolved) &&
            step.sourcePosition === undefined
          )
            warn?.('story.dependency', [...path, ...location], message);
          else if (
            !source ||
            ('sequence' in source && !isEarlier(source, step))
          )
            issue('story.dependency', location, message);
        };
        if (!step.asOf)
          warn?.(
            'story.shape',
            [...path, 'asOf'],
            'business clock is not specified',
          );
        const targets = remedyTargets.get(step.workObjectRef);
        if (
          targets &&
          validateRemedyCause(
            fact,
            precedingSteps,
            targets,
            rules,
            entities,
            firstRemedy ? trigger : undefined,
            issue,
            automaticRecords.has(step.workObjectRef),
          )
        )
          firstRemedy = false;
        step.basedOn.forEach((ref, i) => check(ref, ['basedOn', i]));
        for (const [name, source] of Object.entries(step.pathParameters ?? {}))
          check(source.stepRef, ['pathParameters', name, 'stepRef']);
      }
      if (expectedStoryRejectionStatus(step) === undefined) {
        preceding.set(ref, step);
        precedingSteps.set(ref, fact);
      }
    }
  }
  for (const [position, story] of readStories.entries()) {
    if (
      story.fulfillmentStoryRef !== undefined ||
      story.rootEntityRef !== undefined
    )
      continue;
    const report: Report = (code, path, message) =>
      addIssue(
        ctx,
        code,
        ['readStories', position, ...path],
        message,
        story.id,
      );
    if (story.kind === 'breach_branch' || story.forkedFrom) {
      const first = story.steps.reduce((earlier, step) =>
        (step.sourcePosition ?? step.sequence) <
        (earlier.sourcePosition ?? earlier.sequence)
          ? step
          : earlier,
      );
      validateFork(
        story,
        first.asOf,
        stories,
        entities,
        rules,
        remedySources,
        report,
      );
    }
    for (const [i, { roleRef }] of (story.cast ?? []).entries()) {
      if (entities.get(roleRef)?.category !== 'role')
        report(
          'story.reference',
          ['cast', i, 'roleRef'],
          `expected a role at '${roleRef}'`,
        );
      else if (!story.steps.some(({ actorRef }) => actorRef === roleRef))
        report(
          'story.reference',
          ['cast', i, 'roleRef'],
          `role '${roleRef}' must act or receive in story '${story.id}'`,
        );
    }
  }
}
