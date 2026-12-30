import { formatBusinessQuantity, storySources } from '@evidence/model-core';
import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import type {
  ModelingRef,
  ModelingRequest,
  ModelingResponse,
} from '@evidence/protocol/modeling';
import {
  entityKindLabel,
  isRecord,
  RELATIONSHIP_FLOW_LABELS,
  type DomainModelDocument as Document,
} from '@evidence/schema';
import type { References } from './inspect.js';
import { findOccurrence } from './inspectEvidence.js';
import type { BusinessActivity } from './workbenchActivity.js';

type Result = Extract<ModelingResponse, { status: 'ok' }>;
type Item = NonNullable<BusinessActivity['items']>[number];
const storyLabels = {
  business_story: '业务故事',
  domain_story: '领域故事',
  fulfillment_story: '履约故事',
};

const fieldNames: Record<string, string> = {
  sourceType: '故事类型',
  scene: '故事场景',
  asOf: '业务时点',
  label: '名称',
  kind: '类型',
  category: '类别',
  title: '标题',
  id: '标识',
  key: '业务键',
  name: '名称',
  contextRef: '所属业务范围',
  rootRefs: '领域成员',
  roleRefs: '合同角色',
  attributes: '字段定义',
  sourceRef: '关系起点',
  targetRef: '关系终点',
  representativeRefs: '经办人',
  expression: '规则表达式',
  bindings: '规则绑定',
  trigger: '触发条件',
  target: '作用对象',
  primaryContextRef: '所属合同',
  basedOn: '前置依据',
  actorRef: '发起方',
  targetActorRef: '接收方',
  workObjectRef: '业务凭证',
  activity: '业务动作',
  sequence: '步骤顺序',
  values: '原件字段',
  valid: '模型有效',
  errors: '错误',
  gaps: '缺口',
  paths: '接口路径',
  openapi: '契约版本',
  digest: '契约摘要',
  entrypoint: '业务入口',
  route: '业务路径',
  link: '关联路径',
  action: '可执行操作',
  context: '业务上下文',
  operation: '业务操作',
  limitation: '限制条件',
};
const fieldTitle = (name: string) =>
  name.startsWith('values.') || name.startsWith('input.')
    ? name.slice(name.indexOf('.') + 1)
    : Object.hasOwn(fieldNames, name)
      ? (fieldNames[name] ?? name)
      : name;
const relation = { plays_role: '担任', references: '引用', signs: '签约创建' };
const clean = (text: string) =>
  text
    .replace(
      /\b(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|[a-f\d]{64}|(?:src|call|toolu|msg|fc)_[\w-]+)\b/giu,
      '关联对象',
    )
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 240);
function row(
  label: string,
  detail?: string,
  category: Item['category'] = 'read',
): Item {
  return {
    label: clean(label) || '业务对象',
    detail: detail ? clean(detail) || undefined : undefined,
    category,
  };
}
function scalar(value: unknown) {
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string' && !/[{}[\]`]|^\s*<|^\s*\w+\(/u.test(value))
    return clean(value);
  if (Array.isArray(value)) return `${value.length} 项`;
  return undefined;
}

/** Only the authorized response page is projected. Opaque references resolve
 * against its own snapshot, never a later revision or the model's prose. */
export function describeRead(
  request: ModelingRequest,
  result: Result,
  doc: Document,
  refs: References,
  validating: boolean,
): BusinessActivity {
  const data = result.data;
  const ref = 'ref' in request.arguments ? request.arguments.ref : undefined;
  const sources = () => refs.sourceStories(doc, result.base);
  function storyLabel(r: ModelingRef) {
    const key = refs.resolve(r);
    const story = key && sources().stories.get(key);
    return story ? storyLabels[story.type] : '故事';
  }
  const occurrence = (r: ModelingRef) => {
    if (!['step', 'source', 'example'].includes(r.kind)) return;
    const key = refs.resolve(r);
    return key
      ? findOccurrence(refs.storyIndex(doc, result.base).flows, key)
      : undefined;
  };
  function title(r: ModelingRef) {
    const key = refs.resolve(r);
    if (!key) return;
    if (r.kind === 'model') return doc.manifest.name;
    if (r.kind === 'story' || r.kind === 'journey')
      return sources().stories.get(key)?.title;
    if (r.kind === 'step' || r.kind === 'source' || r.kind === 'example') {
      const source = sources().occurrence(key);
      if (source) return source.item.step.activity;
    }
    if (r.kind === 'rule')
      return doc.rules.find((rule) => rule.id === key)?.label;
    if (r.kind === 'relationship')
      return doc.relationships.find((edge) => edge.id === key)?.label;
    return (
      occurrence(r)?.fact.entityLabel ??
      doc.entities.find((e) => e.id === key)?.label
    );
  }
  const target = ref && title(ref);
  const suffix = target ? `《${clean(target)}》` : '';
  const batch = (
    label: string,
    items: Item[],
    unit: string,
    category: Item['category'] = 'read',
  ): BusinessActivity => ({
    label,
    category,
    items,
    detail: items.length
      ? `${items.length} ${unit}${'nextCursor' in data && data.nextCursor ? '（还有更多）' : ''}`
      : '未找到匹配项',
  });
  if ('mode' in result)
    return {
      label: `${result.mode === 'replay' ? '正式回放' : '假设推演（不写入）'}${suffix}`,
      category: 'check',
      items: result.data.steps
        .slice(0, 512)
        .map(({ ref, passed }, i) =>
          row(
            title(ref) ?? `第 ${i + 1} 步`,
            passed ? '通过' : '未通过',
            'check',
          ),
        ),
    };
  if ('model' in data)
    return {
      label: validating ? '复核模型版本与权限' : '核对工作区状态',
      category: validating ? 'check' : 'read',
      detail: `${clean(doc.manifest.name)} · 版本 ${result.base.revision} · ${data.mode === 'R' ? '仅讨论' : '编辑模型'}`,
    };
  if ('path' in data && 'text' in data)
    return { label: `查阅${clean(data.title)}`, category: 'read' };
  if (!('view' in data)) return { label: '核对业务来源' };
  switch (data.view) {
    case 'sources': {
      const category = validating ? 'check' : 'read';
      const attribute = (r: ModelingRef, field: string) => {
        const fact = occurrence(r)?.fact;
        if (fact && field.startsWith('values.'))
          return refs
            .storyIndex(doc, result.base)
            .graph.attribute(fact.entityId, field.slice(7));
        return undefined;
      };
      const originField = (r: ModelingRef, field: string) =>
        `${title(r) ?? '原件'} · ${attribute(r, field)?.label ?? fieldTitle(field)}`;
      const items: Item[] = [];
      const locations = new Map<string, string>();
      const names = new Set<string>();
      for (const item of data.items) {
        const name = title(item.ref) ?? target ?? '原件';
        const attr = attribute(item.ref, item.field);
        const value =
          (attr && formatBusinessQuantity(attr, item.value, 'symbol')) ??
          scalar(item.value);
        const source = item.origin?.valueSource;
        let via = '';
        if (source?.kind === 'reference')
          via = `，引用${originField(source.ref, source.field)}`;
        if (source?.kind === 'derivation') {
          const inputs = source.inputs
            .filter((i) => i.included !== false)
            .map((i) => originField(i.ref, i.field));
          via = `，按「${title(source.rule) ?? '派生规则'}」计算${inputs.length ? `，依据${inputs.join('、')}` : ''}`;
        }
        if (source?.kind === 'instance') via = '（本次实例）';
        if (source?.kind === 'clock') via = '（业务时钟）';
        if (source?.kind === 'capability') via = '（角色能力）';
        let location = locations.get(item.ref.id);
        if (!location) {
          const fact = occurrence(item.ref)?.fact;
          const story =
            fact && 'stepId' in fact
              ? doc.stories.find((s) => s.id === fact.storyId)
              : undefined;
          const step =
            fact && 'stepId' in fact
              ? story?.steps.find((s) => s.id === fact.stepId)
              : undefined;
          location =
            story && step
              ? `${story.title} · 第 ${step.sequence} 步《${name}》`
              : `《${name}》`;
          locations.set(item.ref.id, location);
        }
        const field = item.fieldLabel ?? attr?.label ?? fieldTitle(item.field);
        names.add(field);
        items.push(
          row(location, `${field}${value ? `：${value}` : ''}${via}`, category),
        );
      }
      const action = validating
        ? '核验回答依据'
        : ref?.kind === 'source'
          ? '复查原件'
          : locations.size > 1
            ? '追溯凭证依据'
            : '读取原件';
      const focus = data.focus;
      const subject =
        focus?.actor && focus.target
          ? `${focus.actor}向${focus.target}${focus.activity}`
          : undefined;
      const summary = batch(`${action}${suffix}`, items, '个字段', category);
      if (names.size)
        summary.detail = clean(
          [
            subject,
            [...names].slice(0, 3).join('、') +
              (names.size > 3 || data.nextCursor ? '等' : ''),
            focus?.previous.length
              ? `依据${focus.previous.map((s) => `《${s.evidence}》`).join('、')}`
              : undefined,
          ]
            .filter(Boolean)
            .join(' · '),
        );
      return summary;
    }
    case 'outline':
    case 'search':
    case 'pending': {
      const subject =
        data.view === 'pending'
          ? '查阅待处理事项'
          : data.view === 'outline'
            ? ref?.kind === 'story' || ref?.kind === 'journey'
              ? `查阅${storyLabel(ref)}`
              : '查阅业务目录'
            : data.items.length &&
                data.items.every((i) =>
                  ['story', 'journey'].includes(i.ref.kind),
                )
              ? '检索故事'
              : '检索业务概念';
      const summary = batch(
        subject + suffix,
        data.items.map((item) => {
          const r = item.ref;
          const e = doc.entities.find((e) => e.id === refs.resolve(r));
          const kind = e
            ? entityKindLabel(e)
            : r.kind === 'step'
              ? '步骤'
              : r.kind === 'story' || r.kind === 'journey'
                ? storyLabel(r)
                : r.kind === 'rule'
                  ? '规则'
                  : r.kind === 'relationship'
                    ? '业务关系'
                    : '业务事项';
          return row(
            `${kind} · ${title(r) ?? (r.kind === 'step' ? '故事步骤' : item.title)}`,
            item.parentRef ? title(item.parentRef) : undefined,
          );
        }),
        '项',
      );
      if (summary.items?.length)
        summary.detail = `${summary.detail} · ${summary.items
          .slice(0, 2)
          .map((i) => i.label)
          .join('、')}`;
      return summary;
    }
    case 'relationships':
      return batch(
        `梳理业务关系${suffix}`,
        data.items.map((edge) =>
          row(`${edge.source.title} ${edge.title} ${edge.target.title}`),
        ),
        '条关系',
      );
    case 'bindings':
      return batch(
        `追溯规则绑定${suffix}`,
        data.items.map((i) => row(i.name, title(i.target))),
        '个绑定',
      );
    case 'impact':
      return batch(
        `核对变更影响${suffix}`,
        data.items.map((i) =>
          row(
            i.summary,
            'fields' in i && Array.isArray(i.fields)
              ? i.fields.map(fieldTitle).join('、')
              : undefined,
          ),
        ),
        '项',
      );
    case 'operation':
      return {
        label: '查证原操作',
        detail:
          data.receipt.status === 'committed'
            ? '已保存'
            : data.receipt.status === 'unknown'
              ? '结果仍待查证'
              : '未提交',
      };
    case 'decision':
      return {
        label: '查阅审批决定',
        detail: data.decision === 'approved' ? '已批准' : '已拒绝',
      };
    default: {
      const titles = {
        detail: '查阅对象字段',
        rule_scope: '核对规则适用范围',
        topology: '梳理接口交付拓扑',
        next_hops: '查询角色业务入口',
        implementation: '核对步骤实现情况',
        report: '业务一致性检查',
        openapi: '核对已发布接口契约',
      };
      const category =
        data.view === 'report'
          ? 'check'
          : data.view === 'detail' || data.view === 'rule_scope'
            ? 'read'
            : 'delivery';
      const items = data.items.map((i) => {
        const related = i.sourceRefs?.map(title).filter(Boolean).join('、');
        const value = i.value;
        const valueLabel = isRecord(value)
          ? (scalar(value.label) ??
            scalar(value.title) ??
            scalar(value.activity))
          : [
                'label',
                'title',
                'valid',
                'gaps',
                'errors',
                'paths',
                'openapi',
                'activity',
                'asOf',
                'sequence',
              ].includes(i.name)
            ? scalar(value)
            : undefined;
        const fields =
          isRecord(value) && Array.isArray(value.fields)
            ? value.fields
                .map((f) =>
                  isRecord(f) ? (scalar(f.label) ?? scalar(f.name)) : undefined,
                )
                .filter(Boolean)
                .join('、')
            : undefined;
        return row(
          fieldTitle(i.name),
          [
            related,
            i.name === 'sourceType' && ref ? storyLabel(ref) : valueLabel,
            fields,
          ]
            .filter(Boolean)
            .join(' · '),
          category,
        );
      });
      return batch(titles[data.view] + suffix, items, '项', category);
    }
  }
}

/** A checked command list describes one candidate transaction, not N saves. */
export function describePlan(
  plan: AuthoringPlan,
  before: Document,
  after: Document,
): BusinessActivity {
  const names = new Map<string, string>();
  for (const doc of [before, after]) {
    for (const e of doc.entities) {
      names.set(e.id, e.label);
      names.set(e.key, e.label);
    }
    for (const r of [...doc.rules, ...doc.relationships])
      names.set(r.id, r.label);
  }
  let hasStoryNames = false;
  function name(key: string) {
    if (!hasStoryNames && !names.has(key)) {
      for (const doc of [before, after])
        for (const group of Object.values(storySources(doc)))
          for (const story of group) names.set(story.id, story.title);
      hasStoryNames = true;
    }
    return names.get(key) ?? '关联对象';
  }
  const items = plan.reads
    .slice(0, 512)
    .map((key) => row('查阅建模依据', name(key)));
  const readCount = items.length;
  for (const { command: c } of plan.commands) {
    const write = (label: string, detail: string): Item => ({
      ...row(label, detail, 'write'),
      operator: c.op,
    });
    switch (c.op) {
      case 'create': {
        const e = after.entities.find((e) => e.key === c.entity.key);
        items.push(
          write(`新增${e ? entityKindLabel(e) : '业务对象'}`, c.entity.label),
        );
        break;
      }
      case 'link':
        items.push(
          write(
            c.outcome
              ? RELATIONSHIP_FLOW_LABELS[c.outcome.flowKind]
              : '建立业务关系',
            c.outcome
              ? `${name(c.targetRef)} · ${c.outcome.breachRule} → ${name(c.sourceRef)}：${c.outcome.notes}`
              : `${name(c.sourceRef)} ${relation[c.kind]} ${name(c.targetRef)}`,
          ),
        );
        break;
      case 'represent':
      case 'revoke_representation':
        items.push(
          write(
            c.op === 'represent' ? '登记经办授权' : '撤销经办授权',
            `${name(c.representativeRef)} 代表 ${name(c.principalRef)} · ${name(c.roleRef)}`,
          ),
        );
        break;
      case 'declare_fields':
        items.push(
          write(
            `补充《${name(c.ref)}》字段`,
            c.fields.map((f) => f.label ?? f.name).join('、'),
          ),
        );
        break;
      case 'change_access':
        items.push(
          write(
            `修改《${name(c.ref)}》操作授权`,
            c.access
              ?.map((grant) => `${grant.operation} · ${grant.scope}`)
              .join('、') ?? '移除全部授权',
          ),
        );
        break;
      case 'change_delivery':
        items.push(
          write(
            `修改《${name(c.ref)}》交付关联`,
            c.delivery
              ? `${name(c.delivery.requestRef)} → ${name(c.delivery.resourceRef)}`
              : '移除交付关联',
          ),
        );
        break;
      case 'rename':
        items.push(
          write(
            '同步业务名称',
            `${before.entities.find((e) => e.id === c.ref)?.label ?? '业务对象'} → ${c.label}`,
          ),
        );
        break;
      case 'author_sources':
        for (const source of c.sources)
          items.push(write(`编排${storyLabels[source.type]}`, source.title));
        break;
      case 'story':
        items.push(write('编排履约故事', c.story.title));
        break;
      case 'journey':
        items.push(write('编排业务故事', c.journey.title));
        break;
      case 'spawn_variation':
        items.push(
          write(
            '登记第二例子',
            `《${name(c.sourceStoryId)}》与《${name(c.storyId)}》${c.journeyId ? ` · 《${name(c.journeyId)}》` : ''}`,
          ),
        );
        break;
      case 'invert_dependency':
        items.push(
          write(
            '通过凭证角色接收确认',
            `《${name(c.targetConfirmationRef)}》接收《${name(c.providerConfirmationRef)}》${c.socket.mode === 'auto' ? '' : ` · ${c.socket.mode === 'reuse' ? name(c.socket.ref) : c.socket.label}`}`,
          ),
        );
        break;
      case 'rule':
        items.push(write('建立业务规则', c.rule.label));
        break;
      case 'change_rule':
        items.push(write('调整业务规则', name(c.ref)));
        break;
      case 'assumption':
        items.push(write('登记业务假设', c.assumption.summary));
        break;
      case 'dispute':
        items.push(write('登记争议举证', c.dispute.title));
        break;
      case 'remove':
        items.push(write('移除业务对象', name(c.ref)));
        break;
    }
  }
  return {
    label: `核对 ${items.length - readCount} 项建模调整${plan.reads.length > 512 ? `（${plan.reads.length} 项依据，列出前 512 项）` : ''}`,
    items,
  };
}
