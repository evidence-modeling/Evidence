import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
  type ToolCardStatus,
} from '@evidence/desktop-ui-chat';
import {
  Collapsible,
  CollapsibleDisclosure,
  CollapsibleTrigger,
  cn,
} from '@evidence/desktop-ui-kit';
import type {
  ModelingActivityResult,
  ProjectedModelingTurn,
} from './modelingParts';

type Rows = ProjectedModelingTurn['activities'];
type Activity = Rows[number];
type Item = NonNullable<Activity['items']>[number];

const activityOutcomes: Record<string, [string, ToolCardStatus]> = {
  ok: ['已核对', 'ok'],
  answered: ['已核验', 'ok'],
  passed: ['检查通过', 'ok'],
  previewed: ['预检完成，未保存', 'ok'],
  narrative_only: ['仅叙述', 'warn'],
  committed: ['已保存', 'ok'],
  unchanged: ['没有需要保存的变更', 'ok'],
  needs_facts: ['缺少业务事实', 'warn'],
  needs_approval: ['等待批准', 'warn'],
  gaps: ['存在缺口', 'warn'],
  invalid: ['未通过检查', 'error'],
  invalid_arguments: ['调用参数不符合要求', 'error'],
  duplicate_read: ['没有新增依据', 'ok'],
  duplicate_write: ['已有相同的检查结果', 'ok'],
  denied: ['未获授权', 'warn'],
  stale: ['版本已变化', 'warn'],
  unknown: ['写入结果待查证', 'warn'],
  failed: ['执行未成功', 'error'],
  stopped: ['未执行', 'cancelled'],
  cancelled: ['已停止', 'cancelled'],
};

const statusDot: Record<ToolCardStatus, string> = {
  running: 'border border-primary bg-background',
  ok: 'bg-success',
  warn: 'bg-warning',
  error: 'bg-destructive',
  cancelled: 'bg-muted-foreground',
};
const timelineList = 'ml-2.5 space-y-0.5 border-l border-border pl-3';
const headingClass =
  'relative flex min-h-6 min-w-0 items-start gap-2 py-1 text-start text-xs leading-4 wrap-anywhere';
const triggerClass =
  'w-full rounded-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring';
const chevronClass =
  'mt-0.5 size-3 shrink-0 -rotate-90 text-muted-foreground group-aria-expanded:rotate-0';

function outcomeFor(code: string | undefined) {
  return code && Object.hasOwn(activityOutcomes, code)
    ? activityOutcomes[code]
    : undefined;
}

function toolStatus(activity: Activity, running: boolean): ToolCardStatus {
  if (activity.status === 'started') return running ? 'running' : 'cancelled';
  const status = outcomeFor(activity.outcome)?.[1];
  // Older receipts can mark a duplicate result as failed.
  if (status && (status !== 'ok' || activity.outcome === 'duplicate_write'))
    return status;
  return activity.status === 'failed' ? 'error' : 'ok';
}

function activityDetail(
  activity: Activity,
  result: ModelingActivityResult | undefined,
  receiptBacked: boolean,
) {
  if (result?.check === 'repaired') return '已自动修正';
  if (result?.write === 'unknown') return '保存结果待查证';
  if (activity.outcome === 'previewed') {
    if (result?.write === 'pending') return '预检完成 · 尚未保存';
    if (result?.write === 'cancelled') return '预检完成 · 已停止';
    return '预检完成';
  }
  if (
    activity.outcome === 'committed' &&
    receiptBacked &&
    result?.write !== 'saved'
  )
    return '写入调用已结束';
  if (activity.outcome === 'needs_approval' || activity.outcome === 'unknown') {
    if (result?.write === 'saved') return '已确认保存';
    if (result?.write === 'denied') return '未获批准';
    if (result?.write === 'cancelled') return '已停止';
  }
  return (
    activity.detail ??
    outcomeFor(activity.outcome)?.[0] ??
    (activity.status === 'failed' ? '执行未成功' : '已完成')
  );
}

const TimelineContext = createContext<{
  results: ReadonlyMap<string, ModelingActivityResult>;
  systemList: HTMLOListElement | null;
} | null>(null);

function isSystemActivity({ toolName }: Activity) {
  // Sources remain business evidence even when the host re-reads them to verify an answer.
  return toolName === 'get_state' || toolName === 'read_guide';
}

export function ModelingTimeline({
  rows,
  presentation,
  children,
}: {
  rows: Rows;
  presentation: ProjectedModelingTurn['presentation'];
  children: ReactNode;
}) {
  const [systemList, setSystemList] = useState<HTMLOListElement | null>(null);
  const results = presentation.activityResults;
  const context = useMemo(
    () => ({ results, systemList }),
    [results, systemList],
  );
  if (!rows.length) return null;

  const systemCount = rows.filter(isSystemActivity).length;
  return (
    <ToolGroupRoot variant="ghost" data-modeling-timeline="">
      <ToolGroupTrigger
        className="min-h-6 max-w-full rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
        label={
          presentation.process === 'modeling' ? '查看建模过程' : '查看核对过程'
        }
      />
      <ToolGroupContent>
        <ol role="list" aria-label="建模活动" className={timelineList}>
          <TimelineContext.Provider value={context}>
            {children}
          </TimelineContext.Provider>
          {systemCount > 0 && (
            <li>
              <Collapsible>
                <CollapsibleTrigger
                  className={cn(
                    'group text-muted-foreground',
                    headingClass,
                    triggerClass,
                  )}
                >
                  <span>系统核对 · {systemCount} 项</span>
                  <ChevronDown aria-hidden className={chevronClass} />
                </CollapsibleTrigger>
                <CollapsibleDisclosure>
                  <ol
                    role="list"
                    aria-label="系统核对"
                    ref={setSystemList}
                    className={timelineList}
                  />
                </CollapsibleDisclosure>
              </Collapsible>
            </li>
          )}
        </ol>
      </ToolGroupContent>
    </ToolGroupRoot>
  );
}

const operatorGroups: Record<NonNullable<Item['operator']>, string> = {
  create: '新增业务对象',
  link: '业务关系与授权',
  represent: '业务关系与授权',
  revoke_representation: '业务关系与授权',
  declare_fields: '业务字段与名称',
  change_access: '业务关系与授权',
  change_delivery: '业务关系与授权',
  rename: '业务字段与名称',
  author_sources: '故事编排',
  story: '故事编排',
  journey: '故事编排',
  spawn_variation: '故事编排',
  invert_dependency: '业务关系与授权',
  rule: '业务规则',
  change_rule: '业务规则',
  assumption: '假设与争议',
  dispute: '假设与争议',
  remove: '移除业务对象',
};

function PlanCommands({
  items,
  committed,
  status,
  engineering,
}: {
  items: Item[];
  committed: boolean;
  status: ToolCardStatus;
  engineering: boolean;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const operator = item.operator;
    const group =
      item.category === 'read'
        ? '建模依据'
        : item.category === 'write'
          ? operator && Object.hasOwn(operatorGroups, operator)
            ? operatorGroups[operator]!
            : '建模调整'
          : item.category === 'check'
            ? '业务检查'
            : '交付核验';
    const entries = groups.get(group);
    if (entries) entries.push(item);
    else groups.set(group, [item]);
  }
  return (
    <div className="space-y-2 pb-2 pl-2 text-xs">
      {[...groups].map(([group, entries]) => (
        <div key={group}>
          <p className="font-medium text-muted-foreground">{group}</p>
          <ul role="list" aria-label={group} className="space-y-1 pl-2">
            {entries.map((item, index) => (
              <li
                key={index}
                data-status={item.category === 'read' ? 'ok' : status}
              >
                <span data-slot="modeling-command">
                  {item.category === 'write' && !committed ? '拟' : ''}
                  {item.label}
                  {item.detail ? ` · ${item.detail}` : ''}
                </span>
                {engineering &&
                  item.operator &&
                  Object.hasOwn(operatorGroups, item.operator) && (
                    <code className="ml-2 text-muted-foreground">
                      {item.operator}
                    </code>
                  )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function ModelingActivity({
  activity,
  running,
  engineering,
}: {
  activity: Activity;
  running: boolean;
  engineering: boolean;
}) {
  const timeline = useContext(TimelineContext);
  const system = timeline !== null && isSystemActivity(activity);
  if (system && !timeline.systemList) return null;

  const result = timeline?.results.get(activity.activityId);
  const status =
    result?.check === 'repaired' || result?.write === 'saved'
      ? 'ok'
      : result?.write === 'unknown'
        ? 'warn'
        : result?.write === 'cancelled'
          ? 'cancelled'
          : toolStatus(activity, running);
  const detail = activityDetail(activity, result, timeline !== null);
  const title =
    activity.status === 'started' && running
      ? `正在${activity.label}…`
      : `${activity.label} · ${activity.status === 'started' ? '未返回结果' : detail}`;
  const { items } = activity;
  const commands = activity.toolName === 'execute' ? items : undefined;
  const facts = commands ? undefined : items;
  const location = activity.view === 'sources' ? facts?.[0]?.label : undefined;
  const shared =
    location && facts?.every((item) => item.label === location && item.detail);
  const details =
    engineering &&
    [
      activity.toolName,
      activity.view,
      activity.outcome,
      activity.detail !== detail ? activity.detail : undefined,
      activity.durationMs === undefined
        ? undefined
        : `${activity.durationMs} ms`,
    ]
      .filter(Boolean)
      .join(' · ');
  const header = (
    <>
      <span
        aria-hidden
        className={cn(
          'absolute top-3 -left-[13px] size-1.5 -translate-1/2 rounded-full ring-2 ring-background',
          statusDot[status],
        )}
      />
      <span className="min-w-0 flex-1 font-medium">{title}</span>
    </>
  );
  const row = (
    <li
      data-slot="modeling-activity"
      data-status={status}
      data-write-result={result?.write}
      className="min-w-0"
    >
      <Collapsible>
        {facts?.length || details ? (
          <>
            <CollapsibleTrigger
              className={cn('group', headingClass, triggerClass)}
            >
              {header}
              <ChevronDown aria-hidden className={chevronClass} />
            </CollapsibleTrigger>
            <CollapsibleDisclosure unmount>
              <div className="space-y-1 pt-0.5 pb-2 pl-2 text-xs text-secondary-foreground">
                {shared && <p className="font-medium">{location}</p>}
                {!!facts?.length && (
                  <ul role="list" className="space-y-1">
                    {facts.map((item, index) => (
                      <li key={index}>
                        {shared
                          ? item.detail
                          : [item.label, item.detail]
                              .filter(Boolean)
                              .join(' · ')}
                      </li>
                    ))}
                  </ul>
                )}
                {details && <p className="font-mono tabular-nums">{details}</p>}
              </div>
            </CollapsibleDisclosure>
          </>
        ) : (
          <div className={headingClass}>{header}</div>
        )}
      </Collapsible>
      {!!commands?.length && (
        <PlanCommands
          items={commands}
          committed={
            timeline
              ? result?.write === 'saved'
              : activity.outcome === 'committed'
          }
          status={status}
          engineering={engineering}
        />
      )}
    </li>
  );
  // Keep the real assistant-ui part mounted once, in the correct DOM reading order.
  return system && timeline.systemList
    ? createPortal(row, timeline.systemList)
    : row;
}
