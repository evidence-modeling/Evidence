import {
  authoredStories,
  createDomainGraph,
  diffDomainModels,
  projectRehearsalFacts,
  resolveStory,
  type DomainGraph,
  type ModelDiff,
} from '@evidence/model-core';
import type {
  ModelingExecuteResponse,
  ModelingRef,
} from '@evidence/protocol/modeling';
import {
  canonicalStepRef,
  entityKindLabel,
  equalJsonData,
  isContractContext,
  isFulfillmentConfirmation,
  type DomainModelDocument as Document,
  type RelationshipAST,
  type OperationStep,
  type Story,
  type StoryStepAST,
} from '@evidence/schema';
import { entityKind, type References } from './inspect.js';
import {
  matchesAssumptionCorrection,
  type AssumptionCorrection,
} from './assumptionCorrection.js';

type Preview = Extract<ModelingExecuteResponse, { status: 'previewed' }>;
type StoryChanges = Extract<
  ModelingExecuteResponse,
  { status: 'committed' }
>['storyChanges'];
export type Targets = readonly { id: string; fields: readonly string[] }[];

type Change = { kind: ModelingRef['kind']; key: string };
type Impact = Preview['impact'][number];
type ReviewStory = ModelDiff['stories'][number]['base'];

const presentation = {
  label: true,
  title: true,
  summary: true,
  description: true,
  storytelling: true,
  cast: true,
  testCases: true,
  activity: true,
  narration: true,
  tags: true,
  notes: true,
};
const nonStructuralStepFields = {
  title: true,
  values: true,
  asOf: true,
  activity: true,
  narration: true,
  sequence: true,
};

// Both sides must use the same representation as the diff, including when
// the first catalog replaces an engine-only fixture.
function stepOf(story: ReviewStory, stepId: string) {
  if (!story) return;
  if (story.type === 'business_story')
    return story.scenes.find(({ id }) => id === stepId);
  if ('scenes' in story) {
    for (const scene of story.scenes) {
      const step = scene.steps.find((s) => s.id === stepId);
      if (step) return step;
    }
    return;
  }
  return (
    story.steps.find(({ id }) => id === stepId) ??
    ('queries' in story
      ? story.queries?.find(({ id }) => id === stepId)
      : undefined)
  );
}

function reviewedFieldProjection(doc: Document, readGraph: () => DomainGraph) {
  const facts = new Map<
    string,
    ReturnType<typeof projectRehearsalFacts> | undefined
  >();
  return (
    target: { storyId: string; stepId: string },
    field: string,
    step: StoryStepAST | OperationStep,
  ) => {
    if (field === 'asOf') return { value: step.asOf };
    if ('values' in step && step.values && Object.hasOwn(step.values, field))
      return { value: step.values[field] };
    if (!facts.has(target.storyId)) {
      let resolved: ReturnType<typeof resolveStory> | undefined;
      try {
        resolved = resolveStory(doc, target.storyId);
      } catch {
        // Draft prerequisites may not yet be resolved.
      }
      facts.set(
        target.storyId,
        resolved && projectRehearsalFacts(readGraph(), resolved, true),
      );
    }
    const story = facts.get(target.storyId);
    const ref = canonicalStepRef(target.storyId, target.stepId);
    const visited = new Map<string, Set<string>>();
    const dependencies: unknown[] = [];
    const visit = (ref: string, field: string) => {
      const fields = visited.get(ref) ?? new Set<string>();
      if (fields.has(field)) return;
      visited.set(ref, fields);
      fields.add(field);
      const fact = story?.get(ref);
      const trace = fact?.receiptFields?.[field];
      if (!trace) return;
      dependencies.push({ ref, field, trace });
      if (trace.kind === 'reference')
        visit(trace.source.ref, trace.source.attribute);
      else
        for (const source of trace.operands)
          visit(source.ref, source.attribute);
    };
    visit(ref, field);
    return { value: story?.get(ref)?.values[field], dependencies };
  };
}

function materialFields(object: object, ignored: object) {
  return Object.fromEntries(
    Object.entries(object).filter(([field]) => !Object.hasOwn(ignored, field)),
  );
}

/** An added provider can change existing terms even when no existing row changes. */
function widensReceiptAcceptance(
  readBefore: () => DomainGraph,
  after: DomainGraph,
  edge: RelationshipAST,
) {
  const endpoint = after.getEntity(edge.targetRef);
  const role =
    endpoint?.category === 'role' && endpoint.kind === 'evidence'
      ? endpoint
      : undefined;
  const direct =
    edge.kind === 'references' && isFulfillmentConfirmation(endpoint)
      ? endpoint
      : undefined;
  if (!direct && !role) return false;
  const before = readBefore();
  const receivers =
    edge.kind === 'references'
      ? [edge.sourceRef]
      : after
          .incoming(edge.targetRef)
          .flatMap((link) =>
            link.kind === 'references' &&
            (link.flowKind ?? 'primary') === 'primary'
              ? [link.sourceRef]
              : [],
          );
  // When both halves are new, the provider addition already carries approval.
  const providers = direct
    ? [direct]
    : edge.kind === 'references'
      ? after
          .confirmationProvidersOf(edge.targetRef)
          .filter(({ id }) =>
            before
              .incoming(edge.targetRef)
              .some(
                (link) => link.kind === 'plays_role' && link.sourceRef === id,
              ),
          )
      : [after.getEntity(edge.sourceRef)];
  for (const id of receivers) {
    const receiver = after.getEntity(id);
    if (
      !isFulfillmentConfirmation(before.getEntity(id)) ||
      !isFulfillmentConfirmation(receiver) ||
      (role && receiver.contextRef !== role.contextRef) ||
      !isContractContext(after.getEntity(receiver.contextRef))
    )
      continue;
    const priorLinks = before
      .outgoing(receiver.id)
      .filter(
        (link) =>
          link.kind === 'references' &&
          (link.flowKind ?? 'primary') === 'primary',
      );
    // Another slot may accept the same proof, but rules bind to the specific role ID.
    const wasUsingRole =
      role && priorLinks.some(({ targetRef }) => targetRef === role.id);
    for (const provider of providers) {
      if (
        !isFulfillmentConfirmation(provider) ||
        provider.contextRef === receiver.contextRef ||
        !isContractContext(after.getEntity(provider.contextRef))
      )
        continue;
      if (edge.kind === 'plays_role' && wasUsingRole) {
        if (
          !before
            .confirmationProvidersOf(role.id)
            .some(({ id }) => id === provider.id)
        )
          return true;
        continue;
      }
      const accepted = priorLinks.some((link) => {
        if (link.targetRef === provider.id) return true;
        const previousRole = before.getEntity(link.targetRef);
        return (
          previousRole?.category === 'role' &&
          previousRole.kind === 'evidence' &&
          previousRole.contextRef === receiver.contextRef &&
          before
            .confirmationProvidersOf(previousRole.id)
            .some(({ id }) => id === provider.id)
        );
      });
      if (!accepted) return true;
    }
  }
  return false;
}

function operations(story?: Story) {
  const result: OperationStep[] = [];
  if (story)
    for (const scene of story.scenes)
      for (const step of scene.steps)
        if (step.kind === 'operation') result.push(step);
  return result;
}

function changedOperations(before: OperationStep[], after: OperationStep[]) {
  if (!before.length || !after.length) return before.length + after.length;
  const retained = new Set(after.map(({ id }) => id));
  const previous = new Map<string, OperationStep>();
  for (const step of before)
    if (retained.has(step.id)) previous.set(step.id, step);
  // Compare relative order only among survivors. An insertion should not
  // also count every operation that follows it as a move.
  let changes = before.length - previous.size;
  const order = previous.keys();
  for (const step of after) {
    const prior = previous.get(step.id);
    if (!prior) {
      changes++;
      continue;
    }
    if (order.next().value !== step.id || !equalJsonData(prior, step))
      changes++;
  }
  return changes;
}

// Compare authored steps, not generated helpers or the query execution index.
function recordedStories(stories: ReadonlyMap<string, Story>) {
  const protectedIds = new Set<string>();
  for (const story of stories.values())
    if (story.provenance === 'record') protectedIds.add(story.id);
  for (const id of protectedIds) {
    const story = stories.get(id);
    if (!story) continue;
    for (const scene of story.scenes)
      for (const step of scene.steps)
        if (step.kind === 'reference') protectedIds.add(step.storyRef);
    for (const dependency of story.prerequisites ?? [])
      protectedIds.add(dependency.storyId);
    if (story.forkedFrom) protectedIds.add(story.forkedFrom.storyId);
    if (story.composition) protectedIds.add(story.composition.rootStoryRef);
    for (const ref of story.composition?.prerequisites ?? [])
      protectedIds.add(ref);
    for (const binding of story.composition?.roleBindings ?? [])
      protectedIds.add(binding.providerStoryId);
    for (const binding of story.composition?.prerequisiteBindings ?? [])
      if (binding.providerStoryId) protectedIds.add(binding.providerStoryId);
  }
  return protectedIds;
}

function* changedStories(before: Document, after: Document, diff: ModelDiff) {
  if (before.storyCatalog || after.storyCatalog) {
    const authored = (value: ReviewStory) =>
      value?.type === 'story' && 'scenes' in value ? value : undefined;
    const previous = new Map<string, Story>();
    for (const { base } of diff.stories) {
      const story = authored(base);
      if (story) previous.set(story.id, story);
    }
    const protectedIds = recordedStories(previous);
    for (const { id, target, changeType } of diff.stories) {
      if (changeType === 'unchanged') continue;
      yield {
        prior: previous.get(id),
        story: authored(target),
        recorded: protectedIds.has(id),
      };
    }
    return;
  }
  const previous = new Map(authoredStories(before).map((s) => [s.id, s]));
  const protectedIds = recordedStories(previous);
  for (const story of authoredStories(after)) {
    const prior = previous.get(story.id);
    previous.delete(story.id);
    if (!equalJsonData(prior, story))
      yield { prior, story, recorded: protectedIds.has(story.id) };
  }
  for (const prior of previous.values())
    yield { prior, story: undefined, recorded: protectedIds.has(prior.id) };
}

// Keep stable step IDs at the level where add() checks overwrites and removals.
function reviewStory(story: Story | undefined, other: Story | undefined) {
  if (!story) return;
  const { scenes, ...metadata } = story;
  return {
    ...metadata,
    steps: scenes.flatMap(({ id, title, steps }) => {
      // Omit the implicit heading on both sides or neither. Renaming a
      // story alone must not look like moving every step into a new scene.
      if (
        id === 'main' &&
        title === story.title &&
        (!other || other.scenes.find((s) => s.id === id)?.title === other.title)
      )
        return steps;
      return steps.map((step) => ({ sectionId: id, title, ...step }));
    }),
  };
}

export function differences(
  before: Document,
  after: Document,
  affected: string[],
  refs: References,
  targets?: Targets,
  review?: AssumptionCorrection,
  supplementId?: string,
) {
  const model = diffDomainModels(before, after);
  let originalGraph: DomainGraph | undefined;
  let candidateGraph: DomainGraph | undefined;
  const impact: Preview['impact'] = [],
    diff: Preview['diff'] = [],
    requiredApprovals: Preview['impact'] = [];
  const changes: Change[] = [];
  const overwrites: Impact[] = [];
  const approvals = new Set<Impact>();
  const changedRows = new Map<string, Impact>();
  const materialRows = new Map<string, Impact>();
  let allowed = true;
  let reviewDecision = false;
  let reviewApplied = false;
  function add(
    kind: ModelingRef['kind'],
    key: string,
    title: string,
    previous: object | undefined,
    value: object | undefined,
    kindLabel?: string,
  ) {
    const ref = refs.issue(kind, key);
    changes.push({ kind, key });
    const item = {
      ref,
      summary: `${!previous ? '新增' : !value ? '移除' : '修改'} · ${title}`,
    };
    impact.push(item);
    changedRows.set(key, item);
    if (
      !value ||
      (kind === 'relationship' &&
        !equalJsonData(
          (previous && Reflect.get(previous, 'representativeRefs')) ?? [],
          Reflect.get(value, 'representativeRefs') ?? [],
        ))
    )
      approvals.add(item);
    const authorizedOverride =
      review &&
      kind === 'assumption' &&
      key === review.assumption.id &&
      previous &&
      value &&
      Reflect.get(previous, 'status') === 'ai_assumed' &&
      Reflect.get(value, 'status') === 'user_overridden' &&
      Reflect.get(value, 'currentChoice') === review.choice;
    if (authorizedOverride) reviewApplied = true;
    if (kind === 'assumption' || kind === 'dispute') {
      const draftStatus =
        kind === 'assumption' ? 'ai_assumed' : 'pending_review';
      const priorStatus = previous && Reflect.get(previous, 'status');
      const nextStatus = value && Reflect.get(value, 'status');
      const supplemented =
        kind === 'dispute' &&
        key === supplementId &&
        priorStatus === 'gap_reported' &&
        nextStatus === 'pending_review';
      // Opening a review does not decide it. A previously accepted dispute may
      // reopen when its proof changes, but the evidence edit still needs approval.
      const reopensDispute =
        kind === 'dispute' &&
        priorStatus === 'accepted' &&
        nextStatus === 'pending_review';
      if (
        !value ||
        (nextStatus !== priorStatus &&
          !(previous
            ? authorizedOverride || reopensDispute || supplemented
            : nextStatus === draftStatus))
      )
        reviewDecision = true;
      if (previous && priorStatus !== draftStatus && !supplemented)
        approvals.add(item);
    }
    if (!previous || !value) {
      if (targets) allowed = false;
      const object = previous ?? value!;
      const summary = Object.fromEntries(
        Object.entries(object).filter(([name]) =>
          [
            'label',
            'kind',
            'category',
            'sourceRef',
            'targetRef',
            'representativeRefs',
            'access',
            'delivery',
            'expression',
            'title',
            'provenance',
            'summary',
            'impact',
            'status',
            'currentChoice',
            'rationale',
            'alternatives',
            'targetRefs',
            'challengerRole',
            'claim',
            'fieldTarget',
            'evidenceChain',
            'verdict',
            'suggestedGapFix',
          ].includes(name),
        ),
      );
      if (kindLabel) summary.kindLabel = kindLabel;
      if (previous)
        diff.push({ kind: 'removed', ref, field: kind, before: summary });
      else diff.push({ kind: 'added', ref, field: kind, after: summary });
      return;
    }
    let overwrite = false;
    for (const field of new Set([
      ...Object.keys(previous),
      ...Object.keys(value),
    ])) {
      const a = Reflect.get(previous, field),
        b = Reflect.get(value, field);
      if (equalJsonData(a, b)) continue;
      if (field === 'access' || field === 'delivery') approvals.add(item);
      if (
        (kind === 'story' || kind === 'journey') &&
        field === 'steps' &&
        Array.isArray(a) &&
        Array.isArray(b)
      ) {
        const steps = new Map(
          b.map((step, index) => [step.id, { step, index }]),
        );
        let replacedSteps = 0;
        let offset = -1;
        for (const prior of a) {
          const next = steps.get(prior.id);
          if (!next) {
            overwrite = true;
            approvals.add(item);
            continue;
          }
          if (next.index < offset) overwrite = true;
          offset = next.index;
          if (
            !equalJsonData(
              materialFields(prior, nonStructuralStepFields),
              materialFields(next.step, nonStructuralStepFields),
            )
          ) {
            overwrite = true;
            replacedSteps++;
          }
        }
        if (replacedSteps > 1) approvals.add(item);
      } else if (field === 'attributes' && Array.isArray(b)) {
        const attributes = new Map(
          b.map((attribute) => [attribute.name, attribute]),
        );
        if (Array.isArray(a)) {
          for (const attribute of a) {
            const next = attributes.get(attribute.name);
            if (!next) approvals.add(item);
            if (!equalJsonData(attribute, next)) overwrite = true;
          }
        }
      } else if (
        !Object.hasOwn(presentation, field) &&
        field !== 'fixtures' &&
        // Registering new domain actors appends roots without overwriting any.
        !(
          kind === 'context' &&
          field === 'rootRefs' &&
          Array.isArray(b) &&
          (a === undefined ||
            (Array.isArray(a) && a.every((id) => b.includes(id))))
        )
      )
        overwrite = true;
      if (
        targets &&
        !targets.some((t) => t.id === key && t.fields.includes(field))
      )
        allowed = false;
      if (a === undefined) diff.push({ kind: 'added', ref, field, after: b });
      else if (b === undefined)
        diff.push({ kind: 'removed', ref, field, before: a });
      else diff.push({ kind: 'updated', ref, field, before: a, after: b });
    }
    if (overwrite && !authorizedOverride) {
      materialRows.set(key, item);
      overwrites.push(item);
    }
  }
  const receiptEndpoints = new Set<string>();
  for (const e of [...model.contexts, ...model.entities]) {
    if (
      before.entities.length &&
      (isFulfillmentConfirmation(e.target) ||
        (e.target?.category === 'role' && e.target.kind === 'evidence'))
    )
      receiptEndpoints.add(e.id);
    if (e.changeType !== 'unchanged')
      add(
        entityKind(e.category),
        e.id,
        e.label,
        e.base,
        e.target,
        entityKindLabel((e.target ?? e.base)!),
      );
  }
  for (const r of model.relationships) {
    if (r.changeType === 'unchanged') continue;
    add('relationship', r.id, r.label, r.base, r.target);
    const edge = r.target;
    if (
      edge &&
      receiptEndpoints.has(edge.targetRef) &&
      (edge.kind === 'references' || edge.kind === 'plays_role') &&
      (edge.flowKind ?? 'primary') === 'primary' &&
      (!r.base ||
        r.base.sourceRef !== edge.sourceRef ||
        r.base.targetRef !== edge.targetRef ||
        r.base.kind !== edge.kind ||
        (r.base.flowKind ?? 'primary') !== 'primary') &&
      widensReceiptAcceptance(
        () => (originalGraph ??= createDomainGraph(before)),
        (candidateGraph ??= createDomainGraph(after)),
        edge,
      )
    )
      approvals.add(changedRows.get(r.id)!);
  }
  for (const r of model.rules) {
    if (r.changeType === 'unchanged') continue;
    add('rule', r.id, r.label, r.base, r.target);
    if (
      review &&
      r.base?.counterexamples?.some(
        ({ id }) =>
          !r.target?.counterexamples?.some((example) => example.id === id),
      )
    )
      approvals.add(changedRows.get(r.id)!);
  }
  let storyChanges: StoryChanges;
  if (model.stories.some((s) => s.changeType !== 'unchanged')) {
    for (const { prior, story, recorded } of changedStories(
      before,
      after,
      model,
    )) {
      const { id, title } = (story ?? prior)!;
      storyChanges ??= { stories: 0, operations: 0 };
      storyChanges.stories++;
      storyChanges.operations += changedOperations(
        operations(prior),
        operations(story),
      );
      add(
        story?.composition || prior?.composition ? 'journey' : 'story',
        id,
        title,
        reviewStory(prior, story),
        reviewStory(story, prior),
      );
      if (recorded || story?.provenance === 'record')
        approvals.add(changedRows.get(id)!);
    }
  }
  if (!equalJsonData(before.assumptions, after.assumptions)) {
    const previous = new Map(
      before.assumptions?.map((item) => [item.id, item]),
    );
    for (const assumption of after.assumptions ?? []) {
      const prior = previous.get(assumption.id);
      previous.delete(assumption.id);
      if (!equalJsonData(prior, assumption))
        add('assumption', assumption.id, assumption.summary, prior, assumption);
    }
    for (const assumption of previous.values())
      add(
        'assumption',
        assumption.id,
        assumption.summary,
        assumption,
        undefined,
      );
  }
  if (!equalJsonData(before.disputes, after.disputes)) {
    const previous = new Map(before.disputes?.map((item) => [item.id, item]));
    for (const dispute of after.disputes ?? []) {
      const prior = previous.get(dispute.id);
      previous.delete(dispute.id);
      if (!equalJsonData(prior, dispute))
        add('dispute', dispute.id, dispute.title, prior, dispute);
    }
    for (const dispute of previous.values())
      add('dispute', dispute.id, dispute.title, dispute, undefined);
  }
  const changedRuleTerms = new Map<string, Impact>();
  for (const rule of model.rules) {
    const item =
      rule.changeType === 'added'
        ? changedRows.get(rule.id)
        : materialRows.get(rule.id);
    if (item) changedRuleTerms.set(rule.id, item);
  }
  const protectedEntities = new Set<string>();
  for (const assumption of before.assumptions ?? []) {
    if (
      assumption.status !== 'user_confirmed' &&
      assumption.status !== 'user_overridden'
    )
      continue;
    for (const target of assumption.targetRefs) {
      const storyDiff = model.stories.find(({ id }) => id === target.storyId);
      const prior = target.stepId
        ? stepOf(storyDiff?.base, target.stepId)
        : storyDiff?.base;
      const next = target.stepId
        ? stepOf(storyDiff?.target, target.stepId)
        : storyDiff?.target;
      for (const id of target.ruleIds ?? []) {
        const item = changedRuleTerms.get(id);
        if (item) approvals.add(item);
      }
      for (const id of target.entityIds ?? []) protectedEntities.add(id);
      if (prior) {
        const steps =
          'steps' in prior
            ? prior.steps
            : 'scenes' in prior && prior.type === 'story'
              ? operations(prior)
              : [prior];
        for (const step of steps) {
          if ('workObjectRef' in step)
            protectedEntities.add(step.workObjectRef);
          if ('objectRef' in step) protectedEntities.add(step.objectRef);
          if ('entityRef' in step) protectedEntities.add(step.entityRef);
          if ('targetEntityRef' in step)
            protectedEntities.add(step.targetEntityRef);
          if ('actorRef' in step) protectedEntities.add(step.actorRef);
          if ('targetActorRef' in step && step.targetActorRef)
            protectedEntities.add(step.targetActorRef);
        }
      }
      const storyChange = changedRows.get(target.storyId);
      if (
        storyChange &&
        (!prior ||
          !next ||
          !equalJsonData(
            materialFields(prior, presentation),
            materialFields(next, presentation),
          ))
      )
        approvals.add(storyChange);
    }
  }
  const previousField = reviewedFieldProjection(
    before,
    () => (originalGraph ??= createDomainGraph(before)),
  );
  const nextField = reviewedFieldProjection(
    after,
    () => (candidateGraph ??= createDomainGraph(after)),
  );
  for (const dispute of before.disputes ?? []) {
    if (dispute.status !== 'accepted') continue;
    const target = dispute.fieldTarget;
    if (!target) continue;
    const { targetStepRef: step, fieldName } = target;
    const story = model.stories.find(({ id }) => id === step.storyId);
    const prior = stepOf(story?.base, step.stepId);
    const next = stepOf(story?.target, step.stepId);
    if (!prior || !next) continue;
    const workObject = (fact: typeof prior) =>
      'workObjectRef' in fact
        ? fact.workObjectRef
        : 'objectRef' in fact
          ? fact.objectRef
          : undefined;
    const field = (fact: typeof prior, read: typeof previousField) =>
      'workObjectRef' in fact || 'objectRef' in fact
        ? read(step, fieldName, fact)
        : undefined;
    const beforeObject = workObject(prior);
    const afterObject = workObject(next);
    const beforeRule =
      beforeObject && changedRuleTerms.size
        ? (originalGraph ??= createDomainGraph(before)).derivationRule(
            beforeObject,
            fieldName,
          )
        : undefined;
    const afterRule =
      afterObject && changedRuleTerms.size
        ? (candidateGraph ??= createDomainGraph(after)).derivationRule(
            afterObject,
            fieldName,
          )
        : undefined;
    if (
      beforeObject !== afterObject ||
      (beforeRule && changedRuleTerms.has(beforeRule.id)) ||
      (afterRule && changedRuleTerms.has(afterRule.id)) ||
      !equalJsonData(field(prior, previousField), field(next, nextField))
    ) {
      // A protected target can change without a diff on the story itself.
      const item = changedRows.get(dispute.id) ?? {
        ref: refs.issue('dispute', dispute.id),
        summary: `已审争议 · ${dispute.title}`,
      };
      if (!changedRows.has(dispute.id)) impact.push(item);
      approvals.add(item);
    }
  }
  if (protectedEntities.size && changedRuleTerms.size)
    for (const rule of model.rules) {
      const item = changedRuleTerms.get(rule.id);
      if (!item) continue;
      for (const term of [rule.base, rule.target]) {
        const trigger = term?.trigger;
        if (
          trigger &&
          (protectedEntities.has(trigger.subjectRef) ||
            (trigger.requestRef && protectedEntities.has(trigger.requestRef)))
        )
          approvals.add(item);
      }
    }
  for (const id of protectedEntities) {
    const item = materialRows.get(id);
    if (item) approvals.add(item);
    if (changedRuleTerms.size) {
      originalGraph ??= createDomainGraph(before);
      candidateGraph ??= createDomainGraph(after);
      for (const graph of [originalGraph, candidateGraph]) {
        for (const rule of graph.rulesAffecting(id)) {
          const impact = changedRuleTerms.get(rule.id);
          if (impact) approvals.add(impact);
        }
      }
    }
  }
  const reviewMatches =
    !!review &&
    reviewApplied &&
    matchesAssumptionCorrection(before, after, model, review);
  if (overwrites.length > 1) for (const item of overwrites) approvals.add(item);
  for (const item of impact)
    if (approvals.has(item)) requiredApprovals.push(item);
  for (const id of affected) {
    const flow = model.stories.find((s) => s.id === id)?.base;
    if (!flow) continue;
    const journey =
      ('composition' in flow && flow.composition) ||
      (flow.type === 'business_story' && flow.assembly);
    const item = {
      ref: refs.issue(journey ? 'journey' : 'story', id),
      summary: `需重新验证 · ${flow.title}`,
    };
    impact.push(item);
  }
  return {
    diff,
    impact,
    requiredApprovals,
    changes,
    ...(storyChanges && { storyChanges }),
    allowed,
    reviewDecision,
    reviewMatches,
  };
}
