import {
  storyActKeyOf,
  storyLocationKey,
  type FlowPrefixProgress,
  type WorkspaceSearchRecords,
} from '@evidence/model-core';
import {
  indexDeliveryOccurrences,
  type DeliveryOccurrenceIndex,
} from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DomainModelDocument, StorySet } from '@evidence/schema';
import {
  appendSourceStories,
  searchableAmount,
  type SourceSearchIndex,
} from './storySearchSources';
import type { StoryLocation } from './storyLocation';
import type { TriageItem } from './triageItems';
import type { SupportingService } from './supportingStorySources';

export type StorySearchFilter = 'all' | 'breach';

export interface StorySearchResult {
  id: string;
  group: string;
  groupId: string;
  label: string;
  detail?: string;
  breach?: boolean;
  unready?: boolean;
  terms: readonly string[];
  fieldTerms?: readonly string[];
  sourceField?: '字段' | '金额';
  step?: {
    key: string;
    sequence: number;
    label: string;
    entityLabel?: string;
    detail?: string;
  };
  destination:
    | { kind: 'flow'; location: Omit<StoryLocation, 'source'> }
    | {
        kind: 'source';
        id: string;
        sectionId?: string;
        stepRef?: string;
        fieldName?: string;
      }
    | { kind: 'route'; id: string; routeId: string; stepRef: string }
    | { kind: 'support'; serviceId: string; credentialId: string }
    | { kind: 'domain'; id: string; storyId?: string };
}

type SearchOptions = {
  sources?: StorySet;
  document?: DomainModelDocument;
  generated?: ReadonlySet<string>;
  engineering?: boolean;
  records: WorkspaceSearchRecords;
  progress: ReadonlyMap<string, FlowPrefixProgress>;
  analysis?: LiveDeliveryPreview | null;
  diagnostics: ReadonlyMap<
    string,
    ReadonlyMap<
      number,
      readonly {
        label: string;
        detail?: string;
        blocking: boolean;
        ruleId?: string;
      }[]
    >
  >;
  inbox: readonly TriageItem[];
  contexts: ReadonlyMap<string, string>;
  supporting?: readonly { id: string; contextRef: string; title: string }[];
  supportingServices?: readonly SupportingService[];
};

export function buildStorySearchIndex(options: SearchOptions) {
  const { sources, records, engineering = true, analysis } = options;
  const rows: StorySearchResult[] = [];
  const delivery =
    engineering && analysis ? indexDeliveryOccurrences(analysis) : undefined;
  const sourceIndex =
    sources &&
    appendSourceStories(
      rows,
      sources,
      records,
      options.generated,
      delivery,
      engineering ? options.document : undefined,
    );
  appendDetails(rows, options, sourceIndex, delivery);
  for (const row of rows) {
    row.terms = row.terms.map((term) => term.toLowerCase());
    row.fieldTerms = row.fieldTerms?.map((term) => term.toLowerCase());
  }
  return rows;
}

function appendDetails(
  rows: StorySearchResult[],
  {
    records,
    engineering = true,
    generated,
    progress,
    diagnostics,
    inbox,
    contexts,
    supporting,
    supportingServices = [],
  }: SearchOptions,
  sourceIndex?: SourceSearchIndex,
  delivery?: DeliveryOccurrenceIndex,
) {
  const stepsByLocation = new Map<string, StorySearchResult>();
  for (const flow of records.flows) {
    const { flowId, flowTitle } = flow;
    if (generated?.has(flowId)) continue;
    const root = sourceIndex?.roots.get(flowId);
    if (root && !engineering) continue;
    const structure = flow.source === 'structural';
    const breach = flow.kind === 'breach_branch' || !!flow.exception;
    const group = flowTitle;
    const context = flow.primaryContextRef ?? '';
    const terms = [
      flowTitle,
      flowId,
      context,
      contexts.get(context) ?? '',
      flow.forkedFrom?.reason ?? '',
      flow.forkedFrom?.triggerRuleRef ?? '',
    ];
    const prefix = progress.get(flowId) ?? flow.prefixProgress;
    if (root) {
      root.terms = [...root.terms, ...terms];
      root.breach ||= breach;
    } else
      rows.push({
        id: JSON.stringify([flowId]),
        breach,
        group,
        groupId: flowId,
        label: flowTitle,
        detail: structure ? '自动推导 · 仅预览' : undefined,
        terms,
        destination: { kind: 'flow', location: { flowId } },
      });
    const acts = new Map<string, number>();
    for (const { step, ordinal } of records.occurrencesOf(flow)) {
      const act = storyActKeyOf(step);
      if (!acts.has(act)) acts.set(act, acts.size + 1);
      const actLabel = flow.journey ? `幕 ${acts.get(act)}` : '';
      const actor = [
        step.actorRef,
        step.targetActorRef,
        step.responsibleRoleRef,
      ].flatMap((ref) => (ref ? [ref, records.entity(ref)?.label ?? ''] : []));
      const findings = diagnostics.get(flowId)?.get(step.sequence) ?? [];
      const failedRule = findings.find(
        ({ blocking, ruleId }) => blocking && ruleId,
      );
      const binding = delivery?.storyCall(flowId, step.ref)?.step;
      const route = binding?.routeId
        ? delivery?.routes.get(binding.routeId)
        : undefined;
      const waiting =
        step.acceptanceStatus === 'waiting_upstream' ||
        (prefix?.frontierStepSequence !== undefined &&
          step.sequence > prefix.frontierStepSequence);
      const missing =
        binding?.routeId === null &&
        !binding.slot &&
        !(
          waiting &&
          binding.bindingError?.startsWith('requires preceding step ')
        );
      const frontier = prefix?.frontierStepSequence === step.sequence;
      const reason =
        failedRule?.label ??
        (frontier ? (step.gaps[0] ?? '验收前沿缺口') : undefined) ??
        (missing ? (binding.bindingError ?? '缺少验收路由') : undefined);
      const readiness =
        reason ??
        (waiting
          ? '等待上游'
          : step.acceptanceStatus === 'compiled' ||
              (prefix && ordinal <= prefix.compiledCount)
            ? '已编译'
            : '编译状态未知');
      const detail = [
        actLabel,
        step.instanceLabel,
        step.prerequisiteAlias,
        structure ? '仅预览' : readiness,
      ]
        .filter(Boolean)
        .join(' · ');
      const label = `${ordinal}. ${step.entityLabel} · ${step.activity}`;
      const stepInfo = {
        key: step.ref,
        sequence: step.sequence,
        label,
        entityLabel: step.entityLabel,
        detail,
      };
      const location = { flowId, stepKey: step.ref };
      const id = [flowId, step.ref];
      const key = storyLocationKey(flowId, step.ref);
      const source = sourceIndex?.steps.get(key);
      const stepResult: StorySearchResult = {
        id: key,
        breach,
        group,
        groupId: flowId,
        label,
        detail,
        step: stepInfo,
        unready: !structure && !!reason,
        terms: [
          label,
          step.storyId !== flowId && !generated?.has(step.storyId)
            ? (records.storyTitle(step.storyId) ?? '')
            : '',
          [actLabel, step.prerequisiteAlias].filter(Boolean).join(' '),
          step.stepId,
          step.ref,
          step.entityId,
          actLabel,
          step.instanceLabel ?? '',
          step.prerequisiteAlias ?? '',
          step.narration ?? '',
          contexts.get(step.contextRef ?? '') ?? '',
          ...actor,
          ...records.ruleTermsOf(step.entityId),
          ...step.gaps,
          ...findings.flatMap(({ label, detail, ruleId }) => [
            label,
            detail ?? '',
            ruleId ?? '',
          ]),
        ],
        destination: { kind: 'flow', location },
      };
      // Enrich the authored occurrence, instead of creating a second graph
      // destination for the same title, operation or field.
      if (source) {
        source.terms = [...source.terms, ...stepResult.terms];
        source.unready = stepResult.unready;
        source.breach ||= breach;
        source.detail = [source.detail, detail].filter(Boolean).join(' · ');
      } else if (!root) rows.push(stepResult);
      stepsByLocation.set(key, source ?? stepResult);
      if (route) {
        const label = `${route.method.toUpperCase()} ${route.path}`;
        rows.push({
          ...(source ?? stepResult),
          id: JSON.stringify([...id, 'route']),
          unready: false,
          label,
          detail: [stepInfo.label, detail].filter(Boolean).join(' · '),
          terms: [label, route.id, route.operationId, route.summary],
          destination: source
            ? {
                kind: 'route',
                id: flowId,
                routeId: route.id,
                stepRef: step.ref,
              }
            : { kind: 'flow', location: { ...location, engineering: true } },
        });
      }
      if (root && !source) continue;
      for (const name of Object.keys(step.values)) {
        if (
          name === 'id' ||
          name === 'ref' ||
          sourceIndex?.fields.has(JSON.stringify([...id, name]))
        )
          continue;
        const attribute = records.field(step.entityId, name);
        const label = attribute?.label ?? name;
        const amount = searchableAmount(attribute, step.values[name]);
        rows.push({
          ...(source ?? stepResult),
          id: JSON.stringify([...id, 'field', name]),
          unready: false,
          label,
          detail: [
            label === name ? undefined : name,
            amount,
            stepInfo.label,
            detail,
          ]
            .filter(Boolean)
            .join(' · '),
          terms: amount
            ? [label, name, amount, amount.replaceAll(',', '')]
            : [label, name],
          fieldTerms: [label, name],
          destination:
            source?.destination.kind === 'source'
              ? { ...source.destination, fieldName: name }
              : { kind: 'flow', location: { ...location, fieldName: name } },
        });
      }
    }
  }
  if (!engineering) return;
  for (const { flowId, stepKey, title, kind, id } of inbox) {
    const step = stepsByLocation.get(storyLocationKey(flowId, stepKey));
    if (!step) continue;
    rows.push({
      ...step,
      id: JSON.stringify([kind, id]),
      label: title,
      terms: [title, id, kind === 'assumption' ? '口径' : '争议'],
      unready: false,
      destination: {
        kind: 'flow',
        location: { flowId, stepKey, item: { kind, id } },
      },
    });
  }
  for (const [id, label] of contexts) {
    const stories = supporting?.filter(({ contextRef }) => contextRef === id);
    if (!stories?.length) continue;
    rows.push({
      id: JSON.stringify(['domain', id]),
      group: '支撑域',
      groupId: 'domain',
      label,
      terms: [id, label],
      destination: { kind: 'domain', id },
    });
    for (const story of stories) {
      if (sourceIndex?.roots.has(story.id) || generated?.has(story.id))
        continue;
      rows.push({
        id: JSON.stringify(['domain', id, story.id]),
        group: label,
        groupId: id,
        label: story.title,
        terms: [story.id, story.title, label],
        destination: { kind: 'domain', id, storyId: story.id },
      });
    }
  }
  for (const service of supportingServices) {
    for (const credential of service.credentials) {
      const viaLabel = service.label + ' · ' + credential.label;
      const terms = [
        '支撑域',
        '凭证来源',
        viaLabel,
        service.label,
        credential.label,
        ...service.terms,
        ...credential.terms,
      ];
      const id = ['support', service.id, credential.id];
      const group = {
        group: '支撑域 · ' + service.label,
        groupId: JSON.stringify(['support', service.id]),
      };
      rows.push({
        ...group,
        id: JSON.stringify(id),
        label: viaLabel,
        detail: '凭证来源 · 只读',
        terms,
        destination: {
          kind: 'support',
          serviceId: service.id,
          credentialId: credential.id,
        },
      });
      for (const target of credential.targets) {
        const { flowId, stepRef, fieldName, fieldLabel, label, candidate } =
          target;
        const step = stepsByLocation.get(storyLocationKey(flowId, stepRef));
        if (!step) continue;
        rows.push({
          ...group,
          id: JSON.stringify([...id, flowId, stepRef, fieldName]),
          breach: step.breach,
          label,
          detail: viaLabel + (candidate ? ' · 候选字段' : ''),
          terms: [label, fieldLabel, fieldName, ...terms],
          fieldTerms: [fieldLabel, fieldName],
          destination: {
            kind: 'flow',
            location: { flowId, stepKey: stepRef, fieldName, viaLabel },
          },
        });
      }
    }
  }
}

export function searchStories(
  index: readonly StorySearchResult[],
  query: string,
  filter: StorySearchFilter = 'all',
  onlyUnready = false,
) {
  const text = query.trim().toLowerCase();
  if (!text && !onlyUnready) return [];
  const fields: StorySearchResult[] = [];
  const sourceFields: StorySearchResult[] = [];
  const other: StorySearchResult[] = [];
  for (const row of index) {
    if (filter === 'breach' && !row.breach) continue;
    if (onlyUnready && !row.unready) continue;
    if (text) {
      if (!row.terms.some((term) => term.includes(text))) continue;
    }
    if (!row.fieldTerms?.includes(text)) other.push(row);
    else if (row.destination.kind === 'source') sourceFields.push(row);
    else fields.push(row);
  }
  // Exact graph field matches open the field itself rather than just its source step.
  return fields.length || sourceFields.length
    ? fields.concat(sourceFields, other)
    : other;
}
