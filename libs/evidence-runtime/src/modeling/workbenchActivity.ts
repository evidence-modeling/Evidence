import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ModelingRequest,
  ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';

type Activity = Omit<
  Extract<ModelingWorkbenchEvent, { kind: 'task.activity' }>,
  'version' | 'taskId' | 'turnId' | 'sequence' | 'base'
>;
export type ActivitySink = (activity: Activity) => void;
export type BusinessActivity = Pick<
  Activity,
  'label' | 'detail' | 'category' | 'items' | 'operationId'
>;
// A Pi invocation encloses its validated port call. Host-initiated reads have
// no parent. Keep parallel calls isolated without changing tool arguments.
const invocation = new AsyncLocalStorage<{ business?: BusinessActivity }>();
export function recordActivity(describe: () => BusinessActivity) {
  const current = invocation.getStore();
  if (!current) return;
  // Narration must never abort a transaction or replace its authoritative receipt.
  try {
    current.business = describe();
  } catch {
    current.business = undefined;
  }
}
const views = {
  outline: '查看业务目录',
  search: '查找业务对象',
  detail: '查看对象字段',
  sources: '核对原件字段',
  bindings: '追溯凭证依据',
  rule_scope: '检查规则适用范围',
  impact: '检查变更影响',
  relationships: '梳理业务上下文关系',
  topology: '梳理接口交付拓扑',
  report: '业务一致性检查',
  openapi: '核对已发布接口契约',
  implementation: '核对步骤实现情况',
  next_hops: '查询角色业务入口',
  operation: '查证原操作',
  pending: '查看待处理事项',
  decision: '核对决策记录',
  replay: '正式回放业务流程',
  what_if: '推演假设（不写入）',
  preview: '预检模型修改',
  apply: '提交模型修改',
  repair: '修正工作稿',
};
const tools: Record<ModelingRequest['name'], string> = {
  get_state: '核对工作区状态',
  inspect: '核对业务来源',
  read_guide: '查阅建模规则',
  execute: '检查模型修改',
  review: '核对待处理事项',
  rehearse: '回放业务流程',
};
const topics = {
  concepts: '核心概念',
  methods: '建模方法',
  patterns: '业务案例',
  diagnostics: '演练诊断',
  language: '建模语法',
  roles: '业务角色',
  fulfillment: '履约条件',
  money: '金额规则',
  time: '业务时点',
  journey: '业务旅程',
  breach: '违约处理',
  review: '审核流程',
  repair: '工作稿修正',
};
const descriptions = {
  previewed: '预检通过，未保存',
  committed: '已保存',
  unchanged: '没有需要保存的变更',
  needs_facts: '等待补充事实',
  needs_approval: '等待批准',
  invalid: '工作稿未通过检查',
  denied: '未获授权',
  stale: '模型版本已变化',
  unknown: '写入结果待查证',
  invalid_arguments: '系统请求格式不符',
  guide_cursor_expired: '建模指南的翻页位置已失效',
  duplicate_read: '已有相同结果，没有新增依据',
  duplicate_write: '已有相同的检查结果',
  draft_required: '需继续修正原工作稿',
  stopped: '未执行',
  cancelled: '已停止',
  failed: '执行未成功',
};
function allowed<T extends object>(map: T, key: unknown) {
  return typeof key === 'string' && Object.hasOwn(map, key)
    ? (key as keyof T)
    : undefined;
}
function field(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? Reflect.get(obj, key) : undefined;
}
function summary(result: object, outcome: string) {
  const reason = allowed(descriptions, outcome);
  if (reason) return descriptions[reason];
  const count = field(result, 'compiledCount'),
    total = field(result, 'totalCount');
  if (typeof count === 'number' && typeof total === 'number')
    return `${count} / ${total} 步 · ${field(result, 'passed') ? '通过' : '存在缺口'}`;
  const data = field(result, 'data');
  const items = field(data, 'items') ?? field(data, 'sections');
  if (Array.isArray(items)) {
    const titles = items
      .slice(0, 2)
      .map((item) => field(item, 'fieldLabel') ?? field(item, 'title'))
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.slice(0, 40));
    return items.length
      ? `${items.length} 项${titles.length ? ' · ' + titles.join('、') : ''}${field(data, 'nextCursor') ? '（还有更多）' : ''}`
      : '本次未找到匹配项';
  }
  return undefined;
}

/** Only project known business metadata, never a program, search query or provider error. */
export async function withToolActivity<T extends object>(
  emit: ActivitySink,
  name: string,
  args: unknown,
  callId: string | undefined,
  signal: AbortSignal | undefined,
  call: () => Promise<T>,
): Promise<T> {
  if (invocation.getStore()) return call();
  const tool = allowed(tools, name);
  if (!tool) return call();
  const view = allowed(
    views,
    tool === 'execute'
      ? field(args, 'editId')
        ? 'repair'
        : field(args, 'intent')
      : (field(args, 'view') ?? field(args, 'mode')),
  );
  const requested = field(args, 'topics');
  const sections =
    tool === 'read_guide' && Array.isArray(requested)
      ? requested
          .flatMap((k) => {
            const topic = allowed(topics, k);
            return topic ? [topics[topic]] : [];
          })
          .slice(0, 3)
      : [];
  const label = view
    ? views[view]
    : sections.length
      ? `查阅${sections.join('、')}`
      : tools[tool];
  const category =
    tool === 'execute' && view !== 'preview'
      ? 'write'
      : tool === 'rehearse' || view === 'report' || view === 'preview'
        ? 'check'
        : view &&
            ['topology', 'next_hops', 'implementation', 'openapi'].includes(
              view,
            )
          ? 'delivery'
          : 'read';
  const common = {
    kind: 'task.activity',
    category,
    activityId: randomUUID(),
    phase: 'tool',
    toolName: tool,
    callId,
    view,
    label,
  } as const;
  const start = performance.now();
  if (callId || tool === 'execute' || tool === 'rehearse')
    emit({ ...common, status: 'started' });
  const context: { business?: BusinessActivity } = {};
  let result: T | undefined;
  try {
    result = await invocation.run(context, call);
    return result;
  } finally {
    const value = field(result, 'status');
    const expiredGuidePage =
      tool === 'read_guide' &&
      value === 'invalid_arguments' &&
      field(result, 'reason') === 'cursor.expired';
    const outcome = expiredGuidePage
      ? 'guide_cursor_expired'
      : value === 'ok'
        ? field(result, 'passed') === false
          ? 'gaps'
          : 'ok'
        : (allowed(descriptions, value) ??
          (signal?.aborted ? 'cancelled' : 'failed'));
    const success = [
      'ok',
      'previewed',
      'committed',
      'unchanged',
      'needs_facts',
      'needs_approval',
    ].includes(outcome);
    const business =
      success || outcome === 'gaps' || outcome === 'unknown'
        ? context.business
        : undefined;
    emit({
      ...common,
      ...(outcome === 'cancelled' &&
        context.business?.operationId && {
          operationId: context.business.operationId,
        }),
      ...business,
      status: success || outcome === 'duplicate_write' ? 'completed' : 'failed',
      outcome,
      durationMs: Math.round(performance.now() - start),
      detail: business?.detail ?? summary(result ?? {}, outcome),
    });
  }
}
