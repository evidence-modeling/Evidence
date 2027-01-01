import { useStore, ViewportPortal } from '@xyflow/react';
import type { Rect } from '@evidence/canvas-interaction';
import type { EntityAST } from '@evidence/schema';
import type { DomainGraph } from '@evidence/model-core';
import type { CardSummary } from '../../cardSummary';
import { useCanvasTabStop } from '../../canvasTabOrder';
import { CATEGORY_TOKENS, entityKindLabel } from '../../colors';

const RULE_LIMIT = 4;

export function NodeXRayPopover({
  graph,
  entity,
  summary,
  box,
  selected,
  companion,
}: {
  entity: EntityAST;
  graph: DomainGraph;
  summary: CardSummary;
  box: Rect;
  selected: boolean;
  companion?: boolean;
}) {
  const above = useStore(
    ({ height, transform: [, y, zoom] }) =>
      companion && y + (box.y + box.height / 2) * zoom > height / 2,
  );
  const tabStop = useCanvasTabStop<HTMLElement>(selected);
  const preview = (
    <section
      data-node-xray={entity.id}
      data-evidence-capture-hide=""
      aria-label={`${entity.label}的 Schema 预览`}
      ref={selected ? tabStop.ref : undefined}
      tabIndex={selected ? tabStop.tabIndex : undefined}
      className={`nodrag nopan nowheel absolute z-30 w-64 max-h-72 overflow-auto overscroll-contain rounded-lg border border-border bg-surface p-3 text-[11px] leading-snug text-foreground shadow-lg ${selected ? 'pointer-events-auto select-text focus-visible:outline-2 focus-visible:outline-primary' : 'pointer-events-none'}`}
      style={
        companion
          ? {
              left: 12,
              right: 12,
              width: 'auto',
              maxHeight: '38%',
              ...(above ? { top: 56 } : { bottom: 60 }),
            }
          : { left: box.x, top: box.y + box.height + 6 }
      }
    >
      <header className="space-y-1">
        <p className="font-semibold">
          {companion && `${entity.label} · `}
          {CATEGORY_TOKENS[entity.category].label} · {entityKindLabel(entity)}
        </p>
        <p className="font-mono wrap-anywhere text-muted-foreground">
          {entity.id}
        </p>
      </header>
      <NodeRelations graph={graph} entity={entity} />
      {summary.attributes.length > 0 && (
        <>
          <p className="mt-2 font-semibold">属性契约</p>
          <ul className="divide-y divide-border font-mono tabular-nums">
            {summary.attributes.map((attribute) => (
              <li
                key={attribute.name}
                className="flex items-baseline gap-1 py-1"
              >
                <span
                  className="min-w-0 flex-1 wrap-anywhere"
                  title={attribute.label}
                >
                  {attribute.name}
                </span>
                <span className="text-muted-foreground">
                  {attribute.valueType ?? '未声明'}
                </span>
                {attribute.key && (
                  <span role="img" aria-label="核心要素" title="核心要素">
                    ◆
                  </span>
                )}
                {attribute.derived && (
                  <span role="img" aria-label="派生字段" title="按公式计算">
                    🔒
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {summary.rules.length > 0 && (
        <>
          <p className="mt-2 font-semibold">关联业务规则</p>
          <ul className="list-inside list-disc wrap-anywhere text-muted-foreground">
            {summary.rules.slice(0, RULE_LIMIT).map((rule, i) => (
              <li key={i}>{rule}</li>
            ))}
          </ul>
          {summary.rules.length > RULE_LIMIT && (
            <p className="text-muted-foreground">
              另有 {summary.rules.length - RULE_LIMIT} 条规则
            </p>
          )}
        </>
      )}
    </section>
  );
  return companion ? preview : <ViewportPortal>{preview}</ViewportPortal>;
}

function NodeRelations({
  graph,
  entity,
}: {
  graph: DomainGraph;
  entity: EntityAST;
}) {
  const label = (id: string) => graph.getEntity(id)?.label ?? id;
  const rows: string[] = [];
  for (const edge of graph.outgoing(entity.id)) {
    const target = graph.getEntity(edge.targetRef);
    if (!target) continue;
    if (edge.kind === 'plays_role') rows.push(`角色扮演 · ${target.label}`);
    if (edge.kind === 'references')
      rows.push(
        `${target.category === 'role' && (target.kind === 'domain' || target.kind === 'third_party') ? '能力依赖' : '业务引用'} · ${target.label}`,
      );
  }
  for (const edge of graph.incoming(entity.id))
    if (edge.kind === 'plays_role')
      rows.push(`扮演者 · ${label(edge.sourceRef)}`);
  for (const { source, label: field, name } of entity.attributes ?? [])
    if (source?.kind === 'capability-output')
      rows.push(
        `能力输出 · ${label(source.roleRef)}.${source.operation}.${source.output} → ${field || name}`,
      );
  if (entity.category === 'participant')
    for (const grant of entity.access ?? []) {
      const roles =
        'roleRefs' in grant ? ` · ${grant.roleRefs.map(label).join('、')}` : '';
      const right =
        'entitlementTypeRef' in grant
          ? ` · 凭${label(grant.entitlementTypeRef)}`
          : '';
      rows.push(
        `操作授权 · ${grant.operation} / ${grant.scope}${roles}${right}`,
      );
      if ('condition' in grant && grant.condition) rows.push(grant.condition);
    }
  if (
    entity.category === 'participant' ||
    entity.kind === 'fulfillment_request' ||
    entity.kind === 'fulfillment_confirmation'
  )
    for (const receipt of graph.entities()) {
      if (receipt.category !== 'evidence' || !receipt.delivery) continue;
      const { requestRef, resourceRef } = receipt.delivery;
      if (
        entity.id === receipt.id ||
        entity.id === resourceRef ||
        entity.id === requestRef
      )
        rows.push(
          `交付关联 · ${label(requestRef)} → ${label(resourceRef)} → ${receipt.label}`,
        );
    }
  if (!rows.length) return null;
  return (
    <ul
      aria-label="模型关联"
      className="mt-2 space-y-1 border-t border-border pt-2 wrap-anywhere"
    >
      {rows.map((row, index) => (
        <li key={index}>{row}</li>
      ))}
    </ul>
  );
}
