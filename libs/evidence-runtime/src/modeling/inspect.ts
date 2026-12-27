import { randomUUID } from 'node:crypto';
import { readPublishedOpenApi } from '@evidence/api';
import { queryWorkspaceImplementation } from '@evidence/delivery-pipeline';
import {
  buildFmCheckReport,
  createStoryIndex,
  pendingAssumptionsOf,
} from '@evidence/model-core';
import type { PlanScope } from '@evidence/model-core/change-plan';
import type {
  ModelingBase,
  ModelingRef as Ref,
  ModelingRequest,
} from '@evidence/protocol/modeling';
import {
  digestCanonicalJson,
  type DomainModelDocument as Document,
} from '@evidence/schema';

type Query = Exclude<
  Extract<ModelingRequest, { name: 'inspect' }>['arguments'],
  { view: 'operation' }
>;
type Item = {
  kind: Ref['kind'];
  key: string;
  title: string;
  value: object;
  parent?: string;
};
export class References {
  private keys = new Map<string, Ref>();
  private issued = new Map<string, { kind: Ref['kind']; key: string }>();
  private cursors = new Map<string, { query: string; offset: number }>();
  issue(kind: Ref['kind'], key: string): Ref {
    const index = `${kind}:${key}`;
    let ref = this.keys.get(index);
    if (!ref) {
      ref = { kind, id: randomUUID() };
      this.keys.set(index, ref);
      this.issued.set(ref.id, { kind, key });
    }
    return ref;
  }
  resolve(ref: Ref) {
    const found = this.issued.get(ref.id);
    return found?.kind === ref.kind ? found.key : undefined;
  }
  handles(base: ModelingBase, modelId: string, subject: string) {
    const result = new Map<
      string,
      { base: ModelingBase; modelId: string; subject: string; entityId: string }
    >();
    for (const [id, { kind, key }] of this.issued)
      if (['entity', 'role', 'context'].includes(kind))
        result.set(id, { base, modelId, subject, entityId: key });
    return result;
  }
  page(args: Query, base: ModelingBase, items: unknown[]) {
    const { cursor, ...request } = args;
    const query = digestCanonicalJson(request);
    const position = cursor ? this.cursors.get(cursor) : { query, offset: 0 };
    if (position?.query !== query)
      return { status: 'stale', base, reason: 'cursor.expired' };
    const offset = position.offset + args.limit;
    let nextCursor: string | undefined;
    if (items.length > offset) {
      nextCursor = randomUUID();
      if (this.cursors.size >= 256)
        this.cursors.delete(this.cursors.keys().next().value!);
      this.cursors.set(nextCursor, { query, offset });
    }
    return {
      status: 'ok',
      base,
      data: {
        view: args.view,
        items: items.slice(position.offset, offset),
        nextCursor,
      },
    };
  }
}
export function entityKind(category: string) {
  return category === 'context'
    ? 'context'
    : category === 'role'
      ? 'role'
      : 'entity';
}
function catalog(doc: Document, scope: PlanScope) {
  const all = scope.contexts === 'all';
  const rows = new Map<string, Item>();
  const add = (item: Item) => rows.set(item.key, item);
  add({
    key: doc.manifest.id,
    kind: 'model',
    title: doc.manifest.name,
    value: all ? doc.manifest : { name: doc.manifest.name },
  });
  for (const e of doc.entities) {
    const parent = e.category === 'context' ? undefined : e.contextRef;
    if (!all && !scope.contexts.includes(parent ?? e.id)) continue;
    add({
      key: e.id,
      kind: entityKind(e.category),
      title: e.label,
      parent,
      value: all ? e : { label: e.label, category: e.category, kind: e.kind },
    });
  }
  for (const r of doc.relationships)
    if (
      rows.has(r.sourceRef) &&
      rows.has(r.targetRef) &&
      r.representativeRefs?.every((id) => rows.has(id)) !== false
    )
      add({
        key: r.id,
        kind: 'relationship',
        title: r.label || r.kind,
        value: all ? r : { kind: r.kind, label: r.label },
        parent: r.sourceRef,
      });
  if (all) {
    for (const r of doc.rules)
      add({
        key: r.id,
        kind: 'rule',
        title: r.label,
        value: r,
        parent: r.contextRef,
      });
    for (const s of doc.stories)
      add({ key: s.id, kind: 'story', title: s.title, value: s });
    for (const j of doc.journeys)
      add({ key: j.id, kind: 'journey', title: j.title, value: j });
    for (const a of doc.assumptions ?? [])
      add({ key: a.id, kind: 'assumption', title: a.summary, value: a });
  }
  return rows;
}
export function pending(doc: Document, refs: References, scope: PlanScope) {
  if (scope.contexts !== 'all') return [];
  return pendingAssumptionsOf(doc)
    .slice(0, 10)
    .map((a) => ({ ref: refs.issue('assumption', a.id), title: a.summary }));
}
export async function inspect(
  root: string,
  doc: Document,
  base: ModelingBase,
  scope: PlanScope,
  refs: References,
  args: Query,
  sourcePaths: ReadonlyMap<string, string>,
) {
  const rows = catalog(doc, scope);
  const key = args.ref ? refs.resolve(args.ref) : doc.manifest.id;
  const stale = { status: 'stale', base, reason: 'reference.expired' };
  const denied = { status: 'denied', reason: 'view.unavailable' };
  if (!key) return stale;
  const all = scope.contexts === 'all';
  if (
    all &&
    (args.ref?.kind === 'step' ||
      args.ref?.kind === 'example' ||
      args.ref?.kind === 'source')
  ) {
    for (const f of createStoryIndex(doc).flows)
      for (const step of f.steps) {
        if (
          key === `${f.flowId}:${step.ref}` ||
          (key === step.ref && f.flowId === step.storyId)
        )
          rows.set(key, {
            key,
            kind: args.ref.kind,
            title: step.ref,
            value: step,
            parent: f.flowId,
          });
      }
  }
  const focus = rows.get(key);
  if (!focus || (args.ref && args.ref.kind !== focus.kind)) return stale;
  const ref = (row: Item) => refs.issue(row.kind, row.key);
  const page = (items: unknown[]) => refs.page(args, base, items);
  const include = (name: string) => !args.fields || args.fields.includes(name);
  if (args.view === 'outline' || args.view === 'search') {
    const depth = args.depth ?? 2;
    if (all && (focus.kind === 'story' || focus.kind === 'journey')) {
      const flow = createStoryIndex(doc).flows.find((f) => f.flowId === key);
      for (const step of flow?.steps ?? []) {
        const id = `${key}:${step.ref}`;
        rows.set(id, {
          key: id,
          kind: 'step',
          title: step.ref,
          parent: key,
          value: step,
        });
      }
    }
    const children = new Set([...rows.values()].map((r) => r.parent));
    const items = [];
    for (const row of rows.values()) {
      const parent = row.parent && rows.get(row.parent);
      if (
        args.view === 'search' &&
        !row.title.toLowerCase().includes(args.query.toLowerCase())
      )
        continue;
      if (
        depth === 0
          ? row !== focus
          : focus.kind === 'model'
            ? row === focus || (depth === 1 && parent)
            : row.parent !== key &&
              !(depth === 2 && parent && parent.parent === key)
      )
        continue;
      items.push({
        ref: ref(row),
        title: row.title,
        hasChildren:
          children.has(row.key) || ['journey', 'story'].includes(row.kind),
        ...(parent && { parentRef: ref(parent) }),
      });
    }
    return page(items);
  }
  const fields = (value: object) =>
    Object.entries(value)
      .filter(([name, v]) => include(name) && v !== undefined)
      .map(([name, value]) => ({
        name,
        type: Array.isArray(value) ? 'array' : typeof value,
        value,
      }));
  if (args.view === 'detail' || args.view === 'sources') {
    const data = fields(focus.value).filter(
      ({ name, value }) =>
        !['steps', 'fixtures'].includes(name) &&
        JSON.stringify(value).length <= 4096,
    );
    if (args.fields?.some((name) => !data.some((d) => d.name === name)))
      return denied;
    return page(
      args.view === 'sources'
        ? data.map(({ name, value }) => ({
            ref: ref(focus),
            field: name,
            value,
          }))
        : data,
    );
  }
  if (!all) return denied;
  const rule = doc.rules.find((r) => r.id === key);
  if (args.view === 'rule_scope')
    return rule
      ? page(
          fields({
            contextRef: rule.contextRef,
            kind: rule.kind,
            bindings: rule.bindings,
          }),
        )
      : denied;
  if (args.view === 'bindings') {
    if (!rule) return denied;
    return page(
      Object.entries(rule.bindings).flatMap(([name, binding]) => {
        const target = 'ref' in binding && rows.get(binding.ref);
        return target && include(name)
          ? [{ name, target: ref(target), sourceRefs: [ref(focus)] }]
          : [];
      }),
    );
  }
  if (args.view === 'impact') {
    const dependents = [...rows.values()].filter(
      (r) =>
        r !== focus &&
        (r.parent === key ||
          JSON.stringify(r.value).includes(JSON.stringify(key))),
    );
    return page(dependents.map((r) => ({ ref: ref(r), summary: r.title })));
  }
  if (args.view === 'implementation') {
    if (focus.kind !== 'step' || !focus.parent) return denied;
    const view = await queryWorkspaceImplementation(
      root,
      doc,
      { target: { flowId: focus.parent, occurrenceId: focus.title } },
      sourcePaths,
    );
    return page(
      fields(view).filter(({ value }) => JSON.stringify(value).length <= 4096),
    );
  }
  if (focus.kind !== 'model') return denied;
  if (args.view === 'report') {
    const { report } = buildFmCheckReport({ model: doc });
    return page(
      fields({
        valid: report.valid,
        errors: report.errors.length,
        gaps: report.gaps.length,
      }),
    );
  }
  if (args.view === 'openapi') {
    const published = readPublishedOpenApi(root, doc.manifest.id);
    return published
      ? page(
          fields({
            digest: published.digest,
            openapi: published.document.openapi,
            paths: Object.keys(published.document.paths ?? {}).length,
          }),
        )
      : denied;
  }
  return denied;
}
