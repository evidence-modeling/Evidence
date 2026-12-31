import { randomUUID } from 'node:crypto';
import {
  buildDelivery,
  projectDeliveryTopologySummary,
  queryApiNetwork,
  readPublishedOpenApi,
} from '@evidence/api';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';
import type { CompileHandle } from '@evidence/compiler';
import { queryWorkspaceImplementation } from '@evidence/delivery-pipeline';
import {
  storyExecutionIndex,
  buildFmCheckReport,
  createStoryIndex,
  indexStoryReview,
  pendingAssumptionsOf,
  storyCompositions,
  type StoryIndex,
} from '@evidence/model-core';
import type { PlanScope } from '@evidence/model-core/change-plan';
import type {
  ModelingBase,
  ModelingRef as Ref,
  ModelingRequest,
} from '@evidence/protocol/modeling';
import {
  digestCanonicalJson,
  storyOperation,
  type DomainModelDocument as Document,
  type StoryProvenance,
} from '@evidence/schema';
import {
  findOccurrence,
  inspectDeclarations,
  inspectFlowImpact,
  inspectRelatedDeclarations,
  inspectRuleScope,
  inspectSourceFocus,
  inspectStorySources,
  inspectSources,
  occurrenceKey,
} from './inspectEvidence.js';
import { SourceStories } from './sourceStories.js';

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
  provenance?: StoryProvenance;
};
export class References {
  private keys = new Map<string, Ref>();
  private issued = new Map<string, { kind: Ref['kind']; key: string }>();
  private cursors = new Map<string, { query: string; offset: number }>();
  private traces?: { digest: string; index: StoryIndex };
  private sources?: { digest: string; index: SourceStories };
  sourceStories(doc: Document, base: ModelingBase) {
    if (this.sources?.digest !== base.digest)
      this.sources = { digest: base.digest, index: new SourceStories(doc) };
    return this.sources.index;
  }
  storyIndex(doc: Document, base: ModelingBase): StoryIndex {
    if (this.traces?.digest !== base.digest)
      this.traces = { digest: base.digest, index: createStoryIndex(doc) };
    return this.traces.index;
  }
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
    const result = new Map<string, CompileHandle>();
    for (const [id, { kind, key }] of this.issued) {
      if (kind === 'story' || kind === 'journey')
        result.set(id, { base, modelId, subject, kind: 'story', key });
      else if (kind === 'entity' || kind === 'role' || kind === 'context')
        result.set(id, { base, modelId, subject, kind: 'entity', key });
    }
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
function catalog(doc: Document, scope: PlanScope, sources?: SourceStories) {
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
  if (sources) {
    for (const r of doc.rules)
      add({
        key: r.id,
        kind: 'rule',
        title: r.label,
        value: r,
        parent: r.contextRef,
      });
    for (const s of storyExecutionIndex(doc).issueStories) {
      if (!sources.root(s.id)) continue;
      add({
        key: s.id,
        kind: 'story',
        title: s.title,
        value: s,
        provenance: s.provenance,
      });
    }
    for (const { source: story, authored } of sources.plans) {
      if (
        !authored ||
        rows.has(story.id) ||
        (story.type === 'business_story' && story.assembly)
      )
        continue;
      add({
        key: story.id,
        kind: 'story',
        title: story.title,
        value: story,
        provenance:
          'provenance' in story && story.provenance === 'simulation'
            ? 'simulation'
            : undefined,
      });
    }
    for (const j of storyCompositions(doc))
      if (sources.root(j.id))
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
  const sources =
    scope.contexts === 'all' ? refs.sourceStories(doc, base) : undefined;
  const rows = catalog(doc, scope, sources);
  const key = args.ref ? refs.resolve(args.ref) : doc.manifest.id;
  const stale = { status: 'stale', base, reason: 'reference.expired' };
  const denied = { status: 'denied', reason: 'view.unavailable' };
  if (!key) return stale;
  const all = scope.contexts === 'all';
  const storyIndex = () => refs.storyIndex(doc, base);
  const isFact =
    all && args.ref && ['step', 'example', 'source'].includes(args.ref.kind);
  const source = isFact ? sources?.occurrence(key) : undefined;
  const occurrence =
    isFact && !source ? findOccurrence(storyIndex().flows, key) : undefined;
  if (source && args.ref)
    rows.set(key, {
      key,
      kind: args.ref.kind,
      title: source.item.ref,
      value: {
        ...source.item.step,
        operation: storyOperation(source.item.step.operation),
      },
      parent: source.path.flow.id,
      provenance: source.item.provenance,
    });
  if (occurrence && args.ref)
    rows.set(key, {
      key,
      kind: args.ref.kind,
      title: occurrence.fact.ref,
      value: occurrence.fact,
      parent: occurrence.flow.flowId,
      provenance: occurrence.fact.provenance,
    });
  const focus = rows.get(key);
  if (!focus || (args.ref && args.ref.kind !== focus.kind)) return stale;
  const path =
    source?.path ??
    (focus.kind === 'story' || focus.kind === 'journey'
      ? sources?.path(key)
      : undefined);
  const ref = (row: Item) => refs.issue(row.kind, row.key);
  const page = (items: unknown[]) => refs.page(args, base, items);
  if (args.view === 'relationships') {
    const matches = (row: Item) =>
      row.key === key || (focus.kind === 'context' && row.parent === key);
    const endpoint = (row: Item) => ({ ref: ref(row), title: row.title });
    return page(
      doc.relationships.flatMap((edge) => {
        // catalog also checks visibility of the representatives on the edge.
        const row = rows.get(edge.id);
        const source = rows.get(edge.sourceRef);
        const target = rows.get(edge.targetRef);
        if (!row || !source || !target || !(matches(source) || matches(target)))
          return [];
        return [
          {
            ref: ref(row),
            title: row.title,
            kind: edge.kind,
            source: endpoint(source),
            target: endpoint(target),
          },
        ];
      }),
    );
  }
  if (args.view === 'topology' || args.view === 'next_hops') {
    if (
      !all ||
      (args.view === 'topology' &&
        focus.kind !== 'model' &&
        focus.kind !== 'context')
    )
      return denied;
    const { delivery } = resolveWorkspaceConfig(readWorkspaceConfig(root));
    const candidate = buildDelivery(doc, delivery, () => false);
    const item = (name: string, value: unknown) => ({
      name,
      type: typeof value,
      value,
    });
    if (args.view === 'next_hops') {
      const result = queryApiNetwork(candidate.network, {
        roleRef: key,
        routeId: args.routeId,
      });
      if ('status' in result) return denied;
      if ('entrypoints' in result)
        return page(
          result.entrypoints.map((entry) => item('entrypoint', entry)),
        );
      return page([
        item('route', result.route),
        ...result.links.map((link) => item('link', link)),
        ...result.affordances.map((action) => item('action', action)),
      ]);
    }
    const summary = projectDeliveryTopologySummary(candidate);
    const addresses = new Map(
      candidate.routes.map(({ id, method, path }) => [id, { method, path }]),
    );
    const whole = focus.kind === 'model';
    return page(
      [
        ...summary.contexts.flatMap(({ routes, ...context }) =>
          whole || context.id === key
            ? [
                item('context', context),
                ...routes.map((routeId) =>
                  item('operation', {
                    context: context.id,
                    routeId,
                    ...addresses.get(routeId),
                  }),
                ),
              ]
            : [],
        ),
        ...summary.links
          .filter((link) => whole || link.from === key || link.to === key)
          .map((link) => item('link', link)),
        ...summary.limitations.map((note) => item('limitation', note)),
      ].filter(({ name }) => !args.fields || args.fields.includes(name)),
    );
  }
  const include = (name: string) => !args.fields || args.fields.includes(name);
  if (args.view === 'outline' || args.view === 'search') {
    const depth = args.depth ?? 2;
    if (all && (focus.kind === 'story' || focus.kind === 'journey')) {
      const flow =
        !path &&
        storyIndex().flows.find(
          (f) => f.flowId === key && f.source === 'authored',
        );
      const system = path ?? sources?.path(key, true);
      if (system)
        for (const item of system.steps.values()) {
          rows.set(item.key, {
            key: item.key,
            kind: 'step',
            title: item.ref,
            parent: key,
            value: item.step,
            provenance: item.provenance,
          });
        }
      if (flow)
        for (const step of flow.steps) {
          const id = occurrenceKey(flow, step.ref);
          rows.set(id, {
            key: id,
            kind: 'step',
            title: step.ref,
            parent: key,
            value: step,
            provenance: step.provenance,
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
        ...(row.provenance && { provenance: row.provenance }),
        hasChildren:
          children.has(row.key) || ['journey', 'story'].includes(row.kind),
        ...(parent && { parentRef: ref(parent) }),
      });
    }
    return page(items);
  }
  type Field = {
    name: string;
    type: string;
    value: unknown;
    label?: string;
    valueType?: string;
    sourceRefs?: Ref[];
    declaration?: { title: string; rule: Ref };
  };
  const fields = (value: object): Field[] =>
    Object.entries(value)
      .filter(([name, v]) => include(name) && v !== undefined)
      .map(([name, value]) => ({
        name,
        type: Array.isArray(value) ? 'array' : typeof value,
        value,
      }));
  if (path && args.view === 'sources') {
    if (
      path.flow.type === 'business_story' &&
      path.flow.assembly?.status === 'NEEDS_REBIND'
    )
      return stale;
    const evidence = inspectStorySources(
      storyIndex().graph,
      path,
      source?.item,
      focus.kind !== 'source' && args.depth !== 0,
      refs,
      include,
    );
    const result = page(evidence.items);
    return result.data &&
      focus.kind === 'step' &&
      !args.cursor &&
      evidence.focus
      ? { ...result, data: { ...result.data, focus: evidence.focus } }
      : result;
  }
  if (
    args.view === 'sources' &&
    (occurrence || focus.kind === 'story' || focus.kind === 'journey')
  ) {
    const { flows, graph } = storyIndex();
    const flow =
      occurrence?.flow ??
      flows.find((f) => f.flowId === key && f.source === 'authored');
    if (
      !flow ||
      (flow.journey &&
        storyExecutionIndex(doc).businessStories.find(
          (s) => s.id === flow.flowId,
        )?.assembly?.status === 'NEEDS_REBIND')
    )
      return stale;
    const items = inspectSources(
      graph,
      flow,
      occurrence?.fact,
      focus.kind !== 'source' && args.depth !== 0,
      refs,
      include,
    );
    const declarations =
      !args.fields && focus.kind !== 'source'
        ? inspectRelatedDeclarations(graph, flow, occurrence?.fact, refs)
        : undefined;
    // Reserve space for both kinds in the initial slice; the regular cursor
    // enumerates all remaining transaction fields and model declarations.
    const result = page(
      declarations?.length
        ? [...declarations.slice(0, 4), ...items, ...declarations.slice(4)]
        : items,
    );
    if (!result.data || focus.kind !== 'step' || !occurrence || args.cursor)
      return result;
    const step = inspectSourceFocus(graph, occurrence, refs);
    return step ? { ...result, data: { ...result.data, focus: step } } : result;
  }
  if (args.view === 'detail' || args.view === 'sources') {
    const story =
      args.view === 'detail' &&
      (focus.kind === 'story' || focus.kind === 'journey')
        ? sources?.authored(key)
        : undefined;
    const data = fields(story ?? focus.value).filter(
      ({ name, value }) =>
        !['steps', 'scenes', 'fixtures'].includes(name) &&
        JSON.stringify(value).length <= 4096,
    );
    if (story) {
      for (const scene of story.scenes) {
        for (const entry of scene.steps) {
          const name = entry.kind === 'operation' ? 'operation' : 'scene';
          if (!include(name)) continue;
          const section = { sectionId: scene.id, title: scene.title };
          const value =
            entry.kind === 'operation'
              ? {
                  ...section,
                  id: entry.id,
                  operation: entry.operation,
                  activity: entry.activity,
                  actor: refs.issue('role', entry.actorRef),
                  object: refs.issue(
                    rows.get(entry.objectRef)?.kind === 'role'
                      ? 'role'
                      : 'entity',
                    entry.objectRef,
                  ),
                  ...('scope' in entry && { scope: entry.scope }),
                  ...('targetRef' in entry &&
                    entry.targetRef && { target: entry.targetRef }),
                  ...('targetActorRef' in entry &&
                    entry.targetActorRef && {
                      target: refs.issue('role', entry.targetActorRef),
                    }),
                  ...('parentRef' in entry &&
                    entry.parentRef && { parent: entry.parentRef }),
                  ...('entitlementRef' in entry &&
                    entry.entitlementRef && {
                      entitlement: entry.entitlementRef,
                    }),
                  ...('uses' in entry && entry.uses && { uses: entry.uses }),
                  ...('basedOn' in entry &&
                    entry.basedOn && { basedOn: entry.basedOn }),
                }
              : entry.kind === 'narrative'
                ? { ...section, ...entry }
                : {
                    ...section,
                    id: entry.id,
                    kind: entry.kind,
                    bindings: entry.bindings,
                    story: refs.issue(
                      rows.get(entry.storyRef)?.kind === 'journey'
                        ? 'journey'
                        : 'story',
                      entry.storyRef,
                    ),
                  };
          data.push({ name, type: 'object', value });
        }
      }
    }
    const entity =
      all && focus.kind === 'entity'
        ? doc.entities.find(({ id }) => id === key)
        : undefined;
    if (entity) {
      for (const {
        field,
        fieldLabel,
        value,
        valueType,
        declaration,
      } of inspectDeclarations(doc, entity, doc.rules, refs, include))
        data.push({
          name: field,
          type: valueType ?? typeof value,
          label: fieldLabel,
          value,
          valueType,
          declaration,
          sourceRefs: [declaration.rule],
        });
    }
    if (focus.kind === 'assumption') {
      const assumption = doc.assumptions?.find(({ id }) => id === key);
      for (const alternative of assumption?.alternatives ?? []) {
        for (const property of ['label', 'businessEffect'] as const) {
          const name = `alternatives.${alternative.id}.${property}`;
          const value = alternative[property];
          if (include(name) && JSON.stringify(value).length <= 4096)
            data.push({ name, type: 'string', value });
        }
      }
    }
    if (args.fields?.some((name) => !data.some((d) => d.name === name)))
      return denied;
    return page(
      args.view === 'sources'
        ? data.map(({ name, value, label, valueType, declaration }) => ({
            ref: ref(focus),
            field: name,
            value,
            ...(label && { fieldLabel: label }),
            ...(valueType && { valueType }),
            ...(declaration && { declaration }),
          }))
        : data.map(
            ({
              label: _label,
              valueType: _valueType,
              declaration: _declaration,
              ...field
            }) => field,
          ),
    );
  }
  if (!all) return denied;
  const rule = doc.rules.find((r) => r.id === key);
  if (args.view === 'rule_scope')
    return rule
      ? page(inspectRuleScope(storyIndex().graph, rule, refs, include))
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
    const { flows, graph } = storyIndex();
    const dependents = new Set([
      ...doc.relationships
        .filter(
          (r) =>
            r.sourceRef === key ||
            r.targetRef === key ||
            r.representativeRefs?.includes(key),
        )
        .map(({ id }) => id),
      ...doc.rules
        .filter(
          (r) =>
            r.contextRef === key ||
            r.target?.entityRef === key ||
            r.trigger?.subjectRef === key ||
            r.trigger?.requestRef === key ||
            Object.values(r.bindings).some(
              (binding) => 'ref' in binding && binding.ref === key,
            ),
        )
        .map(({ id }) => id),
      ...doc.entities
        .filter((e) =>
          e.attributes?.some(
            (a) =>
              a.derivedByRuleRef === key ||
              (a.source?.kind === 'reference' && a.source.entityRef === key),
          ),
        )
        .map(({ id }) => id),
    ]);
    if (doc.assumptions?.length) {
      const fact = occurrence?.fact;
      const steps = source
        ? [source.item]
        : path
          ? path.steps.values()
          : fact
            ? 'stepId' in fact
              ? [fact]
              : undefined
            : focus.kind === 'story' || focus.kind === 'journey'
              ? flows.find(
                  (flow) => flow.flowId === key && flow.source === 'authored',
                )?.steps
              : undefined;
      if (steps) {
        const review = indexStoryReview(doc, graph);
        const root = path?.flow.id ?? occurrence?.flow.flowId ?? key;
        for (const step of steps)
          for (const { id } of review.ownAssumptions(root, step.ref))
            dependents.add(id);
      }
    }
    return page([
      ...[...dependents].flatMap((id) => {
        const row = rows.get(id);
        return row && row !== focus
          ? [{ ref: ref(row), summary: row.title }]
          : [];
      }),
      ...inspectFlowImpact(
        graph,
        flows,
        { key, kind: focus.kind, occurrence },
        refs,
        include,
      ),
    ]);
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
