import { diffDomainModels } from '@evidence/model-core';
import type {
  ModelingExecuteResponse,
  ModelingRef,
} from '@evidence/protocol/modeling';
import {
  entityKindLabel,
  equalJsonData,
  type DomainModelDocument as Document,
} from '@evidence/schema';
import { entityKind, type References } from './inspect.js';

type Preview = Extract<ModelingExecuteResponse, { status: 'previewed' }>;
export type Targets = readonly { id: string; fields: readonly string[] }[];
export function differences(
  before: Document,
  after: Document,
  affected: string[],
  refs: References,
  targets?: Targets,
) {
  const model = diffDomainModels(before, after);
  const impact: Preview['impact'] = [],
    diff: Preview['diff'] = [],
    requiredApprovals: Preview['impact'] = [];
  const changes: { kind: ModelingRef['kind']; key: string }[] = [];
  let allowed = true;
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
    if (
      previous ||
      kind === 'rule' ||
      kind === 'dispute' ||
      (kind === 'assumption' &&
        value &&
        'impact' in value &&
        value.impact === 'high') ||
      (kind === 'relationship' && value && 'representativeRefs' in value)
    )
      requiredApprovals.push(item);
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
            'expression',
            'title',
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
    for (const field of new Set([
      ...Object.keys(previous),
      ...Object.keys(value),
    ])) {
      const a = Reflect.get(previous, field),
        b = Reflect.get(value, field);
      if (equalJsonData(a, b)) continue;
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
  }
  for (const e of [...model.contexts, ...model.entities])
    if (e.changeType !== 'unchanged')
      add(
        entityKind(e.category),
        e.id,
        e.label,
        e.base,
        e.target,
        entityKindLabel((e.target ?? e.base)!),
      );
  for (const r of model.relationships)
    if (r.changeType !== 'unchanged')
      add('relationship', r.id, r.label, r.base, r.target);
  for (const r of model.rules)
    if (r.changeType !== 'unchanged')
      add('rule', r.id, r.label, r.base, r.target);
  for (const s of model.stories)
    if (s.changeType !== 'unchanged')
      add(
        [s.target, s.base].some((flow) => flow && 'rootStoryId' in flow)
          ? 'journey'
          : 'story',
        s.id,
        s.title,
        s.base,
        s.target,
      );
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
  for (const id of affected) {
    const journey = before.journeys.find((j) => j.id === id);
    const flow =
      journey ??
      before.stories.find((s) => s.id === id) ??
      before.readStories.find((s) => s.id === id) ??
      before.domainStories?.find((s) => s.id === id);
    if (!flow) continue;
    const item = {
      ref: refs.issue(journey ? 'journey' : 'story', id),
      summary: `需重新验证 · ${flow.title}`,
    };
    impact.push(item);
    requiredApprovals.push(item);
  }
  return { diff, impact, requiredApprovals, changes, allowed };
}
