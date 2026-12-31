import {
  resolveParticipantAccess,
  type DomainGraph,
} from '@evidence/model-core';
import { expectedStoryRejectionStatus } from '@evidence/schema';
import type { ReactNode } from 'react';
import type { SourceLine } from './useSourceStories';

type Operation = NonNullable<SourceLine['operation']>;

/** Resolve in this scene occurrence, never by the first matching story or resource type. */
function occurrence(op: Operation, ref: string) {
  const prefix = `${op.story.id}#`;
  const local = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  return local.startsWith('input.')
    ? (op.bindings?.[local.slice(6)] ?? local)
    : `${op.sceneId}#${local}`;
}

export function businessBasis(op: Operation, lines: readonly SourceLine[]) {
  const { step } = op;
  const refs = new Set<string>();
  const add = (ref?: string) => {
    if (ref) refs.add(occurrence(op, ref));
  };
  if (step.operation === 'issue') {
    if (op.resolvedBasis) for (const ref of op.resolvedBasis) refs.add(ref);
    else step.basedOn?.forEach(add);
    for (const binding of Object.values(step.pathParameters ?? {}))
      add(binding.stepRef);
  }
  if ('uses' in step) Object.values(step.uses ?? {}).forEach(add);
  if ('parentRef' in step) add(step.parentRef);
  if ('targetRef' in step) add(step.targetRef);
  if ('entitlementRef' in step) add(step.entitlementRef);
  return lines.filter(
    (line): line is SourceLine & { operation: Operation } =>
      !!line.operation &&
      line.operation.sequence < op.sequence &&
      refs.has(line.key),
  );
}

function deliveryLinks(
  graph: DomainGraph,
  steps: ReadonlyMap<string, Operation>,
  selected: Operation,
) {
  const query =
    selected.step.operation === 'read' || selected.step.operation === 'list';
  const subject =
    query && 'entitlementRef' in selected.step && selected.step.entitlementRef
      ? occurrence(selected, selected.step.entitlementRef)
      : selected.ref;
  const links: { request: Operation; write: Operation; receipt: Operation }[] =
    [];
  for (const receipt of steps.values()) {
    if (query && receipt.sequence >= selected.sequence) break;
    const step = receipt.step;
    if (step.operation !== 'issue' || expectedStoryRejectionStatus(step))
      continue;
    const entity = graph.getEntity(receipt.entityId);
    if (entity?.category !== 'evidence' || !entity.delivery) continue;
    const { resultUse, requestUse, resourceRef, requestRef } = entity.delivery;
    const result = step.uses?.[resultUse];
    if (!result) continue;
    const writeRef = occurrence(receipt, result);
    const write = steps.get(writeRef);
    if (
      !write ||
      write.entityId !== resourceRef ||
      write.sequence >= receipt.sequence ||
      (write.step.operation !== 'create' &&
        write.step.operation !== 'update' &&
        write.step.operation !== 'replace') ||
      expectedStoryRejectionStatus(write.step)
    )
      continue;
    const order = write.step.uses?.[requestUse];
    if (!order) continue;
    const basis = occurrence(write, order);
    if (subject !== write.ref && subject !== basis && subject !== receipt.ref)
      continue;
    const request = steps.get(basis);
    if (
      request &&
      request.step.operation === 'issue' &&
      request.entityId === requestRef &&
      !expectedStoryRejectionStatus(request.step) &&
      request.sequence < write.sequence &&
      step.basedOn?.some((ref) => occurrence(receipt, ref) === basis)
    )
      links.push({ request, write, receipt });
  }
  return links;
}

export function SourceOperationDetails({
  operation: op,
  steps,
  graph,
  onFollow,
}: {
  operation: Operation;
  steps: readonly Operation[];
  graph: DomainGraph;
  onFollow: (ref: string) => void;
}) {
  const { step, story } = op;
  const entity = graph.getEntity(op.entityId);
  const rows: [string, ReactNode][] = [];
  const query = step.operation === 'read' || step.operation === 'list';
  const label = (id: string) => graph.getEntity(id)?.label ?? id;
  const byRef = new Map(steps.map((item) => [item.ref, item]));
  const reference = (ref: string) => {
    const source = byRef.get(ref);
    if (!source || ref === op.ref) return <code>{ref}</code>;
    const values = 'values' in source.step ? source.step.values : undefined;
    return (
      <button
        type="button"
        className="text-start text-primary underline-offset-2 hover:underline"
        onClick={() => onFollow(ref)}
      >
        {source.label} · <code>{ref}</code>
        {typeof values?.id === 'string' && ` · ${values.id}`}
      </button>
    );
  };
  if (op.bindings) {
    rows.push(['来源故事', <code>{story.id}</code>]);
    for (const [name, ref] of Object.entries(op.bindings)) {
      rows.push([`输入 · ${name}`, reference(ref)]);
    }
  }
  const players = graph.partiesOfRole(step.actorRef);
  const actors = Object.entries(story.inputs).filter(
    ([name, type]) =>
      players.some((player) => player.id === type) &&
      !('targetRef' in step && step.targetRef === `input.${name}`) &&
      !('parentRef' in step && step.parentRef === `input.${name}`) &&
      !('entitlementRef' in step && step.entitlementRef === `input.${name}`),
  );
  rows.push([
    '角色扮演',
    `${players.map((player) => player.label).join('、') || '未绑定主体'} → ${op.actor}`,
  ]);
  if ('actorSlot' in step && step.actorSlot)
    rows.push(['主体槽位', step.actorSlot]);
  if (query)
    rows.push([
      '主体输入',
      actors.length === 1 &&
      actors[0] &&
      !('actorSlot' in step && step.actorSlot === 'foreign')
        ? `input.${actors[0][0]}`
        : '无唯一绑定，以回放身份为准',
    ]);
  if ('targetRef' in step && step.targetRef)
    rows.push(['目标实例', reference(occurrence(op, step.targetRef))]);
  if ('parentRef' in step && step.parentRef)
    rows.push(['上级实例', reference(occurrence(op, step.parentRef))]);
  const right = query && step.entitlementRef;
  if (right) rows.push(['依据权益', reference(occurrence(op, right))]);
  if (step.asOf)
    rows.push(['业务时点', <time dateTime={step.asOf}>{step.asOf}</time>]);
  if (entity?.category === 'participant' && step.operation !== 'issue') {
    const grant = resolveParticipantAccess(
      entity,
      step.operation,
      step.actorRef,
      right ? story.inputs[right.slice(6)] : undefined,
    );
    rows.push([
      '操作授权',
      !grant || (query && step.scope !== grant.scope) ? (
        '未匹配此操作、角色与范围的授权'
      ) : (
        <>
          {grant.operation} · {grant.scope}
          {'condition' in grant && grant.condition && (
            <code className="block">{grant.condition}</code>
          )}
        </>
      ),
    ]);
  }
  if ('deniedActorRefs' in step && step.deniedActorRefs?.length)
    rows.push(['拒绝反例', step.deniedActorRefs.map(label).join('、')]);
  const expected = expectedStoryRejectionStatus(step);
  if (expected) rows.push(['故事预期', `预期拒绝 ${expected}`]);
  for (const [name, ref] of Object.entries(('uses' in step && step.uses) || {}))
    rows.push([`事实 · ${name}`, reference(occurrence(op, ref))]);
  if (step.operation === 'issue')
    for (const ref of op.resolvedBasis ?? step.basedOn ?? [])
      rows.push([
        '凭证依据',
        reference(op.resolvedBasis ? ref : occurrence(op, ref)),
      ]);
  function outputs(source: Operation) {
    if (source.step.operation !== 'issue') return;
    for (const field of graph.getEntity(source.entityId)?.attributes ?? []) {
      const binding = field.source;
      if (binding?.kind !== 'capability-output') continue;
      const value = source.step.values?.[field.name];
      rows.push([
        '能力输出',
        <>
          {label(binding.roleRef)} ·{' '}
          <code>
            {binding.operation}.{binding.output}
          </code>{' '}
          → {field.label || field.name}
          {value !== undefined && ` · 样例 ${JSON.stringify(value)}`}
        </>,
      ]);
    }
  }
  outputs(op);
  if (
    entity?.category === 'evidence' &&
    entity.delivery &&
    step.operation === 'issue'
  ) {
    const d = entity.delivery;
    rows.push([
      '交付约束',
      `${label(d.requestRef)} → ${label(d.resourceRef)} · 写入 uses.${d.requestUse} · 确认 uses.${d.resultUse}`,
    ]);
    if (d.sharedUses?.length) rows.push(['共享事实', d.sharedUses.join('、')]);
    if (d.invariantRefs?.length)
      rows.push([
        '交付校验',
        d.invariantRefs
          .map(
            (id) => graph.rules().find((rule) => rule.id === id)?.label ?? id,
          )
          .join('、'),
      ]);
  }
  const links = deliveryLinks(graph, byRef, op);
  for (const { request, write, receipt } of links) {
    rows.push(['履约请求', reference(request.ref)]);
    if (op !== request) outputs(request);
    rows.push(
      ['资源写入', reference(write.ref)],
      ['履约确认', reference(receipt.ref)],
    );
  }
  if (right && !links.length)
    rows.push(['履约来源', '此前未找到与本次权益写入对应的请求和确认']);
  return (
    <section
      aria-label="操作依据"
      className="grid gap-2 rounded-md border border-border bg-surface p-3 text-xs leading-5"
    >
      <dl className="grid grid-cols-[fit-content(35%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 wrap-anywhere">
        {rows.map(([name, value], index) => (
          <div key={index} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {(query || links.length > 0) && (
        <p className="border-t border-border pt-2 text-muted-foreground">
          模型声明与样例，不代表实际{query ? '授权' : '交付'}
          。下方验证结果来自模型模拟。
        </p>
      )}
    </section>
  );
}
