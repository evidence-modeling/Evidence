import type { StoryReviewBaseline } from '@evidence/desktop-contracts/story';
import {
  diffDomainModels,
  storyExecutionIndex,
  participantAccessRefs,
} from '@evidence/model-core';
import type { TurnCheckpoint } from '@evidence/model-session/view';
import {
  equalJsonData,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';

export interface ChangeReviewBaselineOption {
  key: string;
  label: string;
  baseline: StoryReviewBaseline;
  document?: DomainModelDocument;
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

export function changeReviewBaselines(
  openingDocument: DomainModelDocument | undefined,
  checkpoints: readonly TurnCheckpoint[],
): ChangeReviewBaselineOption[] {
  const options: ChangeReviewBaselineOption[] = [];
  if (openingDocument) {
    options.push({
      key: 'opening',
      label: '打开工作区时',
      baseline: { kind: 'opening' },
      document: openingDocument,
    });
  }
  for (let index = checkpoints.length - 1; index >= 0; index--) {
    const checkpoint = checkpoints[index]!;
    const summary =
      checkpoint.summary === 'Checkpoint' ? '检查点' : checkpoint.summary;
    const title = `${dateFormat.format(checkpoint.createdAt)} ${summary}`;
    for (const position of ['before', 'after'] as const) {
      const document =
        position === 'before'
          ? checkpoint.beforeDocument
          : checkpoint.afterDocument;
      options.push({
        key: `${position}:${checkpoint.turnId}`,
        label: `${title} · ${position === 'before' ? '变更前' : '变更后'}`,
        baseline: {
          kind: 'checkpoint',
          checkpointId: checkpoint.turnId,
          position,
        },
        document,
      });
    }
  }
  options.push({
    key: 'published',
    label: '已发布契约',
    baseline: { kind: 'published' },
  });
  return options;
}

type NodeType =
  | 'entity'
  | 'relationship'
  | 'rule'
  | 'flow'
  | 'assumption'
  | 'dispute';
export type ReviewStory = BusinessStory | DomainStory | FulfillmentStory;
export type ChangeImpactKind = 'object' | 'rule' | ReviewStory['type'];

function indexSources(document: DomainModelDocument) {
  const { sources } = storyExecutionIndex(document);
  const index = new Map<string, ReviewStory>();
  for (const stories of [
    sources.businessStories,
    sources.domainStories,
    sources.fulfillmentStories,
  ])
    for (const story of stories) index.set(story.id, story);
  return index;
}

export function reviewStorySources(
  baseline: DomainModelDocument,
  current: DomainModelDocument,
) {
  const before = indexSources(baseline);
  return {
    before,
    after: baseline === current ? before : indexSources(current),
  };
}

interface ImpactSubject {
  key: string;
  id: string;
  label: string;
  kind: ChangeImpactKind;
}

export interface ChangeImpact extends ImpactSubject {
  change: 'added' | 'removed' | 'modified' | 'affected';
  details: readonly string[];
  /** A shortest dependency path to a directly changed subject. */
  reason?: readonly ImpactSubject[];
}

const storyFieldLabels: Record<string, string> = {
  queries: '读操作',
  steps: '步骤',
  scenes: '分幕',
  assembly: '故事编排',
  rootStoryId: '主故事',
  title: '标题',
  description: '说明',
  type: '类型',
};
const nodeKey = (type: NodeType, id: string) => `${type}:${id}`;

function dependencyIndex(
  model: DomainModelDocument,
  stories: ReadonlyMap<string, ReviewStory>,
) {
  const subjects = new Map<string, ImpactSubject>();
  const consumers = new Map<string, Set<string>>();
  const entity = (id: string | undefined) => id && nodeKey('entity', id);
  const rule = (id: string | undefined) => id && nodeKey('rule', id);
  const flow = (id: string | undefined) => id && nodeKey('flow', id);
  const owner = (ref: string | undefined) =>
    ref?.includes('#') ? flow(ref.split('#', 1)[0]) : undefined;
  function add(
    type: NodeType,
    id: string,
    label: string,
    kind: ChangeImpactKind,
  ) {
    const key = nodeKey(type, id);
    subjects.set(key, { key, id, label, kind });
    return key;
  }
  function depend(consumer: string, ...providers: (string | undefined)[]) {
    for (const provider of providers) {
      if (!provider || provider === consumer) continue;
      let uses = consumers.get(provider);
      if (!uses) consumers.set(provider, (uses = new Set()));
      uses.add(consumer);
    }
  }
  for (const object of model.entities) {
    const key = add('entity', object.id, object.label, 'object');
    if (object.category !== 'context') depend(key, entity(object.contextRef));
    if (object.category === 'participant')
      depend(key, ...participantAccessRefs(object).map(entity));
    if (object.category === 'evidence')
      depend(
        key,
        entity(object.responsibleRoleRef),
        ...(object.roleRefs?.map(entity) ?? []),
        entity(object.delivery?.requestRef),
        entity(object.delivery?.resourceRef),
        ...(object.delivery?.invariantRefs?.map(rule) ?? []),
        ...(object.callbackRoleRefs?.map(entity) ?? []),
      );
    for (const attr of object.attributes ?? []) {
      depend(key, rule(attr.derivedByRuleRef));
      if (attr.source?.kind === 'reference')
        depend(key, entity(attr.source.entityRef));
      if (attr.source?.kind === 'capability-output')
        depend(key, entity(attr.source.roleRef));
    }
  }
  for (const relation of model.relationships) {
    const key = add('relationship', relation.id, relation.label, 'object');
    const source = entity(relation.sourceRef)!;
    const target = entity(relation.targetRef)!;
    depend(source, key);
    depend(target, key);
    if (relation.kind === 'references') depend(source, target);
    else depend(target, source);
    depend(key, rule(relation.breachRuleRef));
  }
  for (const item of model.rules) {
    const key = add('rule', item.id, item.label, 'rule');
    depend(key, entity(item.contextRef));
    for (const binding of Object.values(item.bindings))
      if ('ref' in binding) depend(key, entity(binding.ref));
    const target = entity(item.target?.entityRef ?? item.trigger?.subjectRef);
    if (target) {
      depend(key, target);
      depend(target, key);
    }
    const request = entity(item.trigger?.requestRef);
    if (request) {
      depend(key, request);
      depend(request, key);
    }
  }
  for (const story of stories.values()) {
    const key = add('flow', story.id, story.title, story.type);
    for (const input of Object.values(story.inputs)) depend(key, entity(input));
    if (story.type === 'business_story') {
      for (const scene of story.scenes)
        if (scene.kind !== 'narrative') depend(key, flow(scene.storyRef));
      const assembly = story.assembly;
      if (!assembly) continue;
      depend(
        key,
        flow(assembly.rootStoryRef),
        ...(assembly.prerequisites?.map(flow) ?? []),
      );
      for (const binding of assembly.prerequisiteBindings ?? [])
        depend(key, owner(binding.targetRef), flow(binding.providerStoryId));
      for (const binding of assembly.roleBindings ?? [])
        depend(
          key,
          owner(binding.slotStepRef),
          flow(binding.providerStoryId),
          ...Object.values(binding.inputBindings).map(owner),
        );
      continue;
    }
    depend(
      key,
      entity(story.contextRef),
      ...(story.prerequisites?.map(({ storyId }) => flow(storyId)) ?? []),
    );
    for (const step of story.steps) {
      depend(
        key,
        entity('entityRef' in step ? step.entityRef : step.evidenceRef),
        entity(step.actorRef),
        ...(step.deniedActorRefs?.map(entity) ?? []),
      );
      if ('targetRef' in step) depend(key, owner(step.targetRef));
      if ('parentRef' in step) depend(key, owner(step.parentRef));
      if (step.operation !== 'issue') continue;
      depend(
        key,
        entity(step.targetActorRef),
        ...(step.basedOn?.map(owner) ?? []),
      );
      for (const { stepRef } of Object.values(step.pathParameters ?? {}))
        depend(key, owner(stepRef));
    }
    if (story.type === 'domain_story') {
      depend(key, entity(story.rootEntityRef));
      continue;
    }
    depend(
      key,
      flow(story.forkedFrom?.storyId),
      rule(story.forkedFrom?.triggerRuleRef),
    );
    for (const activity of story.storytelling?.activities ?? [])
      depend(key, entity(activity.objectRef));
    for (const fixture of story.fixtures ?? []) {
      depend(
        key,
        entity(fixture.workObjectRef),
        ...(fixture.dependsOn?.map(owner) ?? []),
      );
      for (const { stepRef } of Object.values(fixture.pathParameters ?? {}))
        depend(key, owner(stepRef));
    }
    for (const ref of story.assumptionRefs ?? [])
      depend(key, nodeKey('assumption', ref));
  }
  for (const assumption of model.assumptions ?? []) {
    const key = add('assumption', assumption.id, assumption.summary, 'object');
    for (const target of assumption.targetRefs) {
      depend(flow(target.storyId)!, key);
      for (const id of target.entityIds ?? []) depend(entity(id)!, key);
      for (const id of target.ruleIds ?? []) depend(rule(id)!, key);
    }
  }
  for (const dispute of model.disputes ?? []) {
    const key = add('dispute', dispute.id, dispute.title, 'object');
    if (dispute.fieldTarget)
      depend(flow(dispute.fieldTarget.targetStepRef.storyId)!, key);
    for (const entry of dispute.evidenceChain)
      depend(flow(entry.stepRef.storyId)!, key);
  }
  return { subjects, consumers };
}

export function reviewModelChanges(
  baseline: DomainModelDocument,
  current: DomainModelDocument,
  sources = reviewStorySources(baseline, current),
): ChangeImpact[] {
  if (baseline === current) return [];
  const diff = diffDomainModels(baseline, current);
  const before = dependencyIndex(baseline, sources.before);
  const after = dependencyIndex(current, sources.after);
  const direct = new Map<string, ChangeImpact>();
  const impacted = new Map<string, ChangeImpact>();
  const record = (
    type: NodeType,
    id: string,
    change: ChangeImpact['change'] | 'unchanged',
    details: readonly string[] = [],
  ) => {
    if (change === 'unchanged') return;
    const key = nodeKey(type, id);
    const subject = after.subjects.get(key) ?? before.subjects.get(key);
    if (subject) direct.set(key, { ...subject, change, details });
  };
  for (const change of [...diff.contexts, ...diff.entities])
    record('entity', change.id, change.changeType, [
      ...(change.fields ?? []),
      ...(change.attributeDiffs
        ?.filter(({ changeType }) => changeType !== 'unchanged')
        .map(({ label }) => label) ?? []),
    ]);
  for (const change of diff.relationships)
    record('relationship', change.id, change.changeType, change.fields);
  for (const change of diff.rules)
    record('rule', change.id, change.changeType, change.fields);
  for (const change of diff.stories)
    record(
      'flow',
      change.id,
      change.changeType,
      change.fields.map((field) => storyFieldLabels[field] ?? field),
    );
  for (const type of ['assumption', 'dispute'] as const) {
    const items = (document: DomainModelDocument) =>
      new Map(
        (type === 'assumption'
          ? (document.assumptions ?? [])
          : (document.disputes ?? [])
        ).map((entry) => [entry.id, entry] as const),
      );
    const previous = items(baseline);
    const next = items(current);
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      if (!previous.has(id)) record(type, id, 'added');
      else if (!next.has(id)) record(type, id, 'removed');
      else if (!equalJsonData(previous.get(id), next.get(id)))
        record(type, id, 'modified');
    }
  }
  // Traverse each version independently, so a dependency path cannot mix old and new links.
  for (const { subjects, consumers } of [after, before]) {
    const queue: ImpactSubject[] = [];
    const origins = new Map<string, readonly ImpactSubject[]>();
    for (const [key, change] of direct) {
      if (!subjects.has(key)) continue;
      queue.push(change);
      origins.set(key, []);
    }
    for (const provider of queue) {
      for (const key of consumers.get(provider.key) ?? []) {
        const subject = subjects.get(key);
        if (!subject || origins.has(key)) continue;
        const reason = [...origins.get(provider.key)!, provider];
        origins.set(key, reason);
        queue.push(subject);
        const existing = impacted.get(key)?.reason;
        if (!existing || reason.length < existing.length)
          impacted.set(key, {
            ...(after.subjects.get(key) ?? subject),
            change: 'affected',
            details: [],
            reason,
          });
      }
    }
  }
  const results = [...direct.values(), ...impacted.values()];
  const beforeGenerated = storyExecutionIndex(baseline).generated;
  const afterGenerated = storyExecutionIndex(current).generated;
  if (!beforeGenerated.length && !afterGenerated.length) return results;
  // Walk through inline operations to reach their owners, but never list
  // compiler-generated steps as independently changed stories.
  const visible = (subject: ImpactSubject) => {
    if (subject.kind === 'object' || subject.kind === 'rule') return true;
    const generated = sources.after.has(subject.id)
      ? afterGenerated
      : beforeGenerated;
    return !generated.includes(subject.id);
  };
  return results.filter(visible).map((item) => {
    if (!item.reason) return item;
    const reason = item.reason.filter(visible);
    if (reason.length) return { ...item, reason };
    const { reason: _reason, ...change } = item;
    return { ...change, change: 'modified', details: ['步骤'] };
  });
}
