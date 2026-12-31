import {
  businessPresets,
  participantAccessRefs,
  isDeniedBusinessMention,
  matchBusinessPatterns,
} from '@evidence/model-core';
import type { PlanScope } from '@evidence/model-core/change-plan';
import type { ModelingBase, ModelingRef } from '@evidence/protocol/modeling';
import type { DomainModelDocument, EntityAST } from '@evidence/schema';
import { guideIndex } from './guide-content.js';
import { entityKind, type References } from './inspect.js';

const briefLimit = 8_000;
const entriesPerGroup = 6;
const starterBriefs = new Set(businessPresets.map(({ content }) => content));
const draftRequest =
  /^(?:(?:请|麻烦|能否|可以)\s*)?(?:(?:帮我|给我|为我)\s*)?(?:起草|建模|落图|(?:(?:把|将|根据|按|用)[^。！？?!]{1,80})?(?:整理成|起草|生成)(?:一份|一个|可审阅的)?(?:首稿|初稿|第一版|业务故事)|(?:创建|生成|制作|保存|写|做)(?:一份|一个)?(?:首稿|初稿|第一版|草稿|模型|(?:可审阅的)?业务故事)|把[^。！？?!]{1,48}(?:落图|建模)|(?:please\s+|(?:can|could) you\s+)?(?:draft|model)\s+\S)/iu;
const readOpening =
  /^(?:(?:请|麻烦)?\s*(?:帮我|给我)?\s*(?:查(?:看|询|一下|查)?|看(?:看|一下)|核对|解释|介绍|告诉我|提取|总结|追溯|体检|回放|复盘)|(?:please\s+)?(?:explain|show|summari[sz]e|review|inspect|list)\b)/iu;
const noWrite =
  /(?:只(?:读|讨论|提取|总结|回答|问|看(?:差异|效果|预览)|分析)|仅(?:讨论|查询|提取|整理|说明|分析|回答)|(?:别|不(?:要|用|能|得)|先不|暂不)\s*(?:改图|落图|改(?:动|写|模型)|动模型|建模|(?:写入|修改|保存|提交|创建)(?:\s*(?:模型|画布|改动|首稿|草稿|EML)|(?=\s*(?:[。！？!?；;，,\n]|$))))|先看(?:差异|效果|预览)|只(?:做)?预览|without\s+(?:writing|saving|changes)|read[ -]only|(?:do not|don't|never)\s+(?:write|save|edit|model|change)|(?:only|just)\s+(?:explain|summari[sz]e|discuss|review|show|preview))/iu;
const factualOpening =
  /(?:是什么|什么是|怎么(?:算|来的)|是多少|发生了?吗|有没有|有无|为何|为什么|谁(?:签发|付款|已|是)|何时|哪一|哪类|哪(?:个|家|方|笔|张|天|日|年)|多少钱|如何(?:计算|得出|建模)|what(?:'s| is| was| did)|what[- ]if|^(?:who|when|where|how much|has|did|is)\s+\S)/iu;
const historical =
  /(?:补(?:录|记)(?:一笔|原有|过去|历史|此前|实际|已|到|付款|收款|交易|履约)|历史(?:业务|记录|交易|事实)|真实(?:发生|交易|记录)|实际发生(?:的|了)|last (?:week|month|year)|historical (?:record|transaction)|backfill|already (?:happened|paid|signed))/iu;
const localEdit =
  /(?:修改|改成|改为|只改|仅改|改一下|删除|移除|重命名|改名|仅新增|只新增|只保存|只登记|原样保留|继续完善|\b(?:rename|remove|delete|replace|update)\b)/iu;
const initiation =
  /(?:想(?:做|开|把|要)|打算|准备|计划|拟开展|要做|要开|做个|做一个|做一套|创建|构建|设计一套|我们要|we (?:want|plan|intend) to|(?:start|launch|build) (?:a|an|our)\b)/iu;
// Explicit discussion narrows a writable task. Never infer a grant from text,
// and keep requests for a preview distinct: those still need execute(preview).
export function discussionRequest(text: string) {
  return /(?:^|[。！？!?；;，,：:\n])\s*(?:请|麻烦)?(?:先|暂时|这次|本次|本轮|我们|我)?(?:只(?:读(?!权限|账号)|想?讨论|分析|解释|回答)|仅(?:讨论|分析|解释|回答)|先讨论|(?:only|just) (?:discuss|explain|review)\b|read[ -]only\b)/iu.test(
    text,
  );
}

export function firstDraftBrief(
  text: string,
  materials: readonly string[] | undefined,
  focused: boolean,
  continuing: boolean | undefined,
): string | undefined {
  const request = text.trim().slice(0, briefLimit);
  const opening = request.split(/\r?\n/, 1)[0]!.slice(0, 360);
  // This only gates optional context collection. The host still owns actions
  // and the model must follow the user's actual intent when hints are absent.
  if (
    !opening ||
    readOpening.test(opening) ||
    discussionRequest(request) ||
    noWrite.test(request) ||
    historical.test(opening) ||
    localEdit.test(opening)
  )
    return;
  if (!draftRequest.test(opening) && !starterBriefs.has(request)) {
    // An introductory statement can precede the actual question. Later
    // business descriptions alone (e.g. who checks payment) are not requests.
    const first = opening.match(/^[^。！？!?]*[。！？!?]?/u)?.[0] ?? opening;
    if (continuing || factualOpening.test(first) || /[?？]/u.test(request))
      return;
    // The homepage sends the original brief, not a command or an attachment.
    // Do not require a known industry or matching catalog entry for that turn.
    if (focused && !initiation.test(first)) return;
  }

  let brief = request;
  for (const part of materials ?? []) {
    const available = briefLimit - brief.length - 1;
    if (available <= 0) break;
    const excerpt = part.slice(0, available).trim();
    if (excerpt) brief += `\n${excerpt}`;
  }
  return brief;
}

type IndexedGuide = (typeof guideIndex)[number];

// Only directly matched IDs route to knowledge. Never expand a spine's
// patternIds, related questions or sample names into implicit matches.
export const guidesByBusinessId: Readonly<
  Record<string, readonly IndexedGuide['path'][]>
> = {
  'goods-procurement': ['patterns/procurement', 'patterns/pricing'],
  'freight-transport': ['methods/fulfillment', 'concepts/obligations'],
  'insurance-settlement': ['concepts/evidence', 'concepts/rules'],
  'iterative-delivery': ['patterns/delivery'],
  'video-entitlement': ['patterns/subscription', 'concepts/roles'],
  'content-subscription': ['patterns/subscription'],
  'goal-assessment': ['patterns/performance'],
  'retail-order': ['patterns/sales', 'patterns/pricing'],
  'venue-reservation': ['patterns/refund', 'eml/time'],
  'metered-billing': ['patterns/settlement'],
  'renovation-project': ['patterns/delivery'],
  'laboratory-service': ['methods/fulfillment', 'concepts/evidence'],
  'request-quote': ['patterns/negotiation', 'patterns/pricing'],
  'proactive-quote': ['patterns/pricing', 'eml/fulfillment'],
  'price-version': ['patterns/pricing', 'eml/time'],
  'price-lock': ['patterns/pricing', 'eml/money'],
  'direct-contract': ['patterns/direct-contract'],
  'validity-window': ['patterns/pricing', 'eml/time'],
  'itemized-delivery': ['patterns/delivery'],
  'staged-delivery': ['patterns/delivery'],
  'async-fulfillment': ['methods/fulfillment', 'eml/fulfillment'],
  'entitlement-grant': ['patterns/subscription', 'eml/scenes'],
  'internal-performance': ['patterns/performance'],
  'revenue-share': ['patterns/settlement', 'eml/money'],
  'periodic-billing': ['patterns/settlement'],
  'conditional-refund': ['patterns/refund'],
  'third-party-verification': ['patterns/third-party'],
  'cross-contract-reference': ['patterns/cross-contract'],
};

export function draftPatternHints(brief: string) {
  const { matchVersion, catalogVersion, matches, patterns, questions } =
    matchBusinessPatterns(brief);
  const sources = new Map<IndexedGuide['path'], string[]>();
  for (const candidate of [...patterns, ...matches]) {
    const id =
      'patternId' in candidate ? candidate.patternId : candidate.archetypeId;
    for (const path of guidesByBusinessId[id]!) {
      const ids = sources.get(path);
      if (ids) ids.push(id);
      else sources.set(path, [id]);
    }
  }
  const guides = guideIndex.flatMap(({ path, when }) => {
    const matchedBy = sources.get(path);
    return matchedBy ? [{ path, when, matchedBy }] : [];
  });
  return { matchVersion, catalogVersion, matches, patterns, questions, guides };
}

type ReuseEntry = {
  ref: ModelingRef;
  title: string;
  kind: string;
  contextRef?: ModelingRef;
  matchedBy: 'mention' | 'related';
};
type DraftReuse = {
  subjects: ReuseEntry[];
  evidence: ReuseEntry[];
  rules: ReuseEntry[];
  stories: ReuseEntry[];
};
type Group = keyof DraftReuse;
type Candidate = {
  id: string;
  label: string;
  kind: string;
  refKind: ModelingRef['kind'];
  context?: string;
};
export type DraftContextResult =
  | { status: 'ok'; reuse: DraftReuse }
  | { status: 'stale' | 'denied' };
export type DraftContextReader = (
  request: { base: ModelingBase; model: ModelingRef; brief: string },
  signal?: AbortSignal,
) => Promise<DraftContextResult>;

const word = /[\p{Script=Latin}\p{Number}_]/u;
const keySeparator = /[.:-]/u;
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

function mentions(
  brief: string,
  label: string,
  key = false,
): 'mention' | 'denied' | undefined {
  const term = normalize(label).trim();
  if (term.length < 2 || term.length > 160) return;
  let found = false;
  for (
    let index = brief.indexOf(term);
    index !== -1;
    index = brief.indexOf(term, index + term.length)
  ) {
    const end = index + term.length;
    if (
      (index > 0 && word.test(term[0]!) && word.test(brief[index - 1]!)) ||
      (end < brief.length &&
        word.test(term.at(-1)!) &&
        word.test(brief[end]!)) ||
      (key &&
        index > 1 &&
        keySeparator.test(brief[index - 1]!) &&
        word.test(brief[index - 2]!)) ||
      (key &&
        end + 1 < brief.length &&
        keySeparator.test(brief[end]!) &&
        word.test(brief[end + 1]!))
    )
      continue;
    if (isDeniedBusinessMention(brief, index, end)) return 'denied';
    found = true;
  }
  return found ? 'mention' : undefined;
}

/** Authoring handles only, at the port's current baseline. This does not inspect sample values. */
export function collectDraftReuse(
  doc: DomainModelDocument,
  contexts: PlanScope['contexts'],
  refs: Pick<References, 'issue'>,
  source: string,
): DraftReuse {
  const brief = normalize(source.slice(0, briefLimit));
  const allowed = contexts === 'all' ? undefined : new Set(contexts);
  const direct: Record<Group, Candidate[]> = {
    subjects: [],
    evidence: [],
    rules: [],
    stories: [],
  };
  const denied = new Set<string>();
  const seeds = new Set<string>();
  const related = new Set<string>();
  const contractContexts = new Set<string>();
  const entity = (e: EntityAST): Candidate => ({
    id: e.id,
    label: e.label,
    kind: `${e.category}.${e.kind}`,
    refKind: entityKind(e.category),
    ...(e.category !== 'context' && { context: e.contextRef }),
  });
  const visible = (e: EntityAST) =>
    !allowed || allowed.has(e.category === 'context' ? e.id : e.contextRef);
  function mentioned(id: string, label: string, key: string) {
    const byLabel = mentions(brief, label);
    const byKey = mentions(brief, key, true);
    if (byLabel === 'denied' || byKey === 'denied') {
      denied.add(id);
      return false;
    }
    return byLabel === 'mention' || byKey === 'mention';
  }
  function seed(category: Group, row: Candidate) {
    direct[category].push(row);
    seeds.add(row.id);
    if (row.context) related.add(row.context);
  }
  for (const e of doc.entities) {
    if (!visible(e) || !mentioned(e.id, e.label, e.key)) continue;
    const category = e.category === 'evidence' ? 'evidence' : 'subjects';
    if (direct[category].length === entriesPerGroup) continue;
    seed(category, entity(e));
    if (e.category === 'context' && e.kind !== 'domain')
      contractContexts.add(e.id);
    if (e.category === 'evidence' && e.kind === 'contract')
      contractContexts.add(e.contextRef);
    if ('roleRefs' in e) e.roleRefs?.forEach((id) => related.add(id));
    if (e.category === 'participant')
      participantAccessRefs(e).forEach((id) => related.add(id));
    if (e.category === 'evidence' && e.delivery) {
      related.add(e.delivery.requestRef);
      related.add(e.delivery.resourceRef);
    }
    if (e.category === 'evidence' && e.responsibleRoleRef)
      related.add(e.responsibleRoleRef);
  }
  // Like inspect and the flow compiler, narrower grants do not expose stored
  // rules or stories that may refer to inaccessible contexts and evidence.
  const rule = (row: DomainModelDocument['rules'][number]): Candidate => ({
    id: row.id,
    label: row.label,
    kind: row.kind,
    refKind: 'rule',
    context: row.contextRef,
  });
  function ruleUsesDeniedEvidence(row: DomainModelDocument['rules'][number]) {
    if (!denied.size) return false;
    const target = row.target?.entityRef;
    const trigger = row.trigger;
    return (
      (target !== undefined && denied.has(target)) ||
      (trigger !== undefined &&
        (denied.has(trigger.subjectRef) ||
          (trigger.requestRef !== undefined &&
            denied.has(trigger.requestRef)))) ||
      Object.values(row.bindings).some(
        (binding) => 'ref' in binding && denied.has(binding.ref),
      )
    );
  }
  const story = (row: DomainModelDocument['stories'][number]): Candidate => ({
    id: row.id,
    label: row.title,
    kind: row.kind,
    refKind: 'story',
    context: row.primaryContextRef,
  });
  if (!allowed) {
    for (const r of doc.rules) {
      if (
        !mentioned(r.id, r.label, r.id) ||
        direct.rules.length === entriesPerGroup
      )
        continue;
      if (ruleUsesDeniedEvidence(r)) continue;
      const subject = r.target?.entityRef ?? r.trigger?.subjectRef;
      seed('rules', rule(r));
      if (subject) related.add(subject);
    }
    for (const group of [
      doc.businessStories,
      doc.domainStories,
      doc.readStories,
    ]) {
      for (const s of group ?? []) {
        if (direct.stories.length === entriesPerGroup) break;
        if (s.type === 'read_story' && s.fulfillmentStoryRef) continue;
        if (!mentioned(s.id, s.title, s.id)) continue;
        if (
          s.type !== 'business_story' &&
          s.steps.some((step) =>
            denied.has(
              'entityRef' in step ? step.entityRef : step.targetEntityRef,
            ),
          )
        )
          continue;
        seed('stories', {
          id: s.id,
          label: s.title,
          refKind:
            s.type === 'business_story' && s.assembly ? 'journey' : 'story',
          kind:
            s.type === 'read_story'
              ? s.rootEntityRef
                ? 'domain_story'
                : 'fulfillment_story'
              : s.type,
          ...(s.type !== 'business_story' && {
            context:
              s.type === 'domain_story' ? s.contextRef : s.primaryContextRef,
          }),
        });
      }
    }
    for (const s of doc.stories) {
      if (
        !mentioned(s.id, s.title, s.id) ||
        direct.stories.length === entriesPerGroup
      )
        continue;
      if (s.steps.some(({ workObjectRef }) => denied.has(workObjectRef)))
        continue;
      seed('stories', story(s));
      for (const { workObjectRef } of s.steps) related.add(workObjectRef);
    }
  }

  if (seeds.size) {
    for (const { sourceRef, targetRef } of doc.relationships) {
      if (seeds.has(sourceRef)) related.add(targetRef);
      if (seeds.has(targetRef)) related.add(sourceRef);
    }
  }
  const result: DraftReuse = {
    subjects: [],
    evidence: [],
    rules: [],
    stories: [],
  };
  function add(
    category: Group,
    row: Candidate,
    matchedBy: ReuseEntry['matchedBy'],
  ) {
    if (result[category].length === entriesPerGroup || denied.has(row.id))
      return;
    result[category].push({
      ref: refs.issue(row.refKind, row.id),
      title: row.label.slice(0, 160),
      kind: row.kind,
      matchedBy,
      ...(row.context && { contextRef: refs.issue('context', row.context) }),
    });
  }
  for (const category of ['subjects', 'evidence', 'rules', 'stories'] as const)
    for (const row of direct[category]) add(category, row, 'mention');
  if (!seeds.size) return result;
  for (const e of doc.entities) {
    const category = e.category === 'evidence' ? 'evidence' : 'subjects';
    if (
      result[category].length === entriesPerGroup ||
      !visible(e) ||
      seeds.has(e.id)
    )
      continue;
    if (
      related.has(e.id) ||
      (e.category !== 'context' && contractContexts.has(e.contextRef))
    )
      add(category, entity(e), 'related');
  }
  if (!allowed) {
    const relevant = (id: string) =>
      !denied.has(id) && (seeds.has(id) || related.has(id));
    for (const r of doc.rules) {
      if (result.rules.length === entriesPerGroup) break;
      const subject = r.target?.entityRef ?? r.trigger?.subjectRef;
      if (
        !seeds.has(r.id) &&
        (contractContexts.has(r.contextRef) ||
          (subject && relevant(subject))) &&
        !ruleUsesDeniedEvidence(r)
      )
        add('rules', rule(r), 'related');
    }
    for (const s of doc.stories) {
      if (result.stories.length === entriesPerGroup) break;
      if (
        !seeds.has(s.id) &&
        !s.steps.some(({ workObjectRef }) => denied.has(workObjectRef)) &&
        (contractContexts.has(s.primaryContextRef) ||
          s.steps.some(({ workObjectRef }) => relevant(workObjectRef)))
      )
        add('stories', story(s), 'related');
    }
  }
  return result;
}
