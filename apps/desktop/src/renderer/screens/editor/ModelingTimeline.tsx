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
import type { ModelingConversationState } from './useModelingConversation';

type Rows = NonNullable<ModelingConversationState['active']>['activities'];
type Activity = Rows[number];
type Item = NonNullable<Activity['items']>[number];

const activityOutcomes: Record<string, [string, ToolCardStatus]> = {
  ok: ['已核对', 'ok'],
  answered: ['已核验', 'ok'],
  passed: ['检查通过', 'ok'],
  previewed: ['预检通过，未保存', 'ok'],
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

function activityTitle(activity: Activity, running: boolean) {
  if (activity.status === 'started')
    return running
      ? `正在${activity.label}…`
      : `${activity.label} · 未返回结果`;
  const detail =
    activity.detail ??
    outcomeFor(activity.outcome)?.[0] ??
    (activity.status === 'failed' ? '执行未成功' : '已完成');
  return `${activity.label} · ${detail}`;
}

type Sources = NonNullable<ModelingConversationState['active']>['sources'];

function groupTitle(
  rows: Rows,
  sources: Sources,
  running: boolean,
  attention: number,
) {
  const counts = { read: 0, write: 0, check: 0, delivery: 0 };
  for (const row of rows) {
    if (row.toolName === 'execute') {
      let writes = 0;
      for (const item of row.items ?? []) {
        if (item.category === 'read') counts.read++;
        else if (item.category === 'write') writes++;
      }
      if (row.outcome === 'committed') counts.write += writes || 1;
      else if (row.outcome === 'previewed') counts.check++;
    } else if (toolStatus(row, running) === 'ok' || row.outcome === 'gaps')
      counts[row.category ?? 'read']++;
  }
  if (
    !attention &&
    !counts.write &&
    !counts.delivery &&
    rows.every((row) => row.toolName === 'inspect')
  ) {
    const titles = new Set<string>();
    for (const { source, citation } of sources) {
      if (!citation || !source.title) continue;
      titles.add(source.title);
      if (titles.size > 2) break;
    }
    if (titles.size) {
      const [first, second] = titles;
      return `查了《${first}》${second ? `、《${second}》` : ''}${titles.size > 2 ? '等' : ''}`;
    }
  }
  return (
    [
      counts.write && `已保存 ${counts.write} 项修改`,
      counts.read && `查阅 ${counts.read} 次`,
      counts.check && `检查 ${counts.check} 次`,
      counts.delivery && `交付检查 ${counts.delivery} 次`,
      attention && `${attention} 项需关注`,
    ]
      .filter(Boolean)
      .join(' · ') || '查看记录'
  );
}

const TimelineContext = createContext<{
  currentId: string | undefined;
  systemList: HTMLOListElement | null;
} | null>(null);

function isSystemActivity({ toolName }: Activity) {
  // Sources remain business evidence even when the host re-reads them to verify an answer.
  return toolName === 'get_state' || toolName === 'read_guide';
}

function useActivityDisclosure(active: boolean, attention: string[]) {
  // A manual collapse acknowledges the current issues, not subsequent ones.
  const [dismissed, dismiss] = useState<Set<string> | null>();
  const open =
    dismissed === null ||
    (dismissed === undefined
      ? active || attention.length > 0
      : attention.some((key) => !dismissed.has(key)));
  return {
    open,
    onOpenChange: (open: boolean) => dismiss(open ? null : new Set(attention)),
  };
}

export function ModelingTimeline({
  rows,
  sources,
  running,
  cancelled,
  children,
}: {
  rows: Rows;
  sources: Sources;
  running: boolean;
  cancelled: boolean;
  children: ReactNode;
}) {
  const business: Rows = [];
  let systemCount = 0;
  let current: Activity | undefined;
  let currentSystem: Activity | undefined;
  const attention: string[] = [];
  const systemAttention: string[] = [];
  for (const row of rows) {
    const system = isSystemActivity(row);
    if (system) systemCount++;
    else business.push(row);
    if (running && row.status === 'started') {
      if (system) currentSystem = row;
      else current = row;
    }
    const status = toolStatus(row, running);
    if (status === 'warn' || status === 'error') {
      const key = `${row.activityId}:${status}:${row.outcome ?? ''}`;
      attention.push(key);
      if (system) systemAttention.push(key);
    }
  }
  const currentActivity = current ?? currentSystem;
  const active = !!currentActivity;
  const disclosure = useActivityDisclosure(active, attention);
  const systemDisclosure = useActivityDisclosure(false, systemAttention);
  const [systemList, setSystemList] = useState<HTMLOListElement | null>(null);
  const currentId = currentActivity?.activityId;
  const context = useMemo(
    () => ({ currentId, systemList }),
    [currentId, systemList],
  );
  if (!rows.length) return null;

  const [only] = business;
  let label: string;
  if (cancelled) label = '建模过程 · 已停止';
  else if (currentActivity) label = activityTitle(currentActivity, true);
  else if (
    only &&
    business.length === 1 &&
    !systemAttention.length &&
    !only.items?.some((item) => item.category === 'write')
  )
    label = activityTitle(only, running);
  else label = groupTitle(business, sources, running, attention.length);
  return (
    <ToolGroupRoot variant="ghost" data-modeling-timeline="" {...disclosure}>
      <ToolGroupTrigger
        className="min-h-6 max-w-full rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
        label={label}
        active={active}
      />
      <ToolGroupContent>
        <ol role="list" aria-label="建模活动" className={timelineList}>
          <TimelineContext.Provider value={context}>
            {children}
          </TimelineContext.Provider>
          {systemCount > 0 && (
            <li>
              <Collapsible {...systemDisclosure}>
                <CollapsibleTrigger
                  className={cn(
                    'group text-muted-foreground',
                    headingClass,
                    triggerClass,
                  )}
                >
                  <span>
                    系统核对 · {systemCount} 项
                    {systemAttention.length > 0 &&
                      ` · ${systemAttention.length} 项需关注`}
                  </span>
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
  rename: '业务字段与名称',
  story: '故事与旅程',
  journey: '故事与旅程',
  spawn_variation: '故事与旅程',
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
  if (timeline?.currentId === activity.activityId) return null;
  const system = timeline !== null && isSystemActivity(activity);
  if (system && !timeline.systemList) return null;

  const status = toolStatus(activity, running);
  const title = activityTitle(activity, running);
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
    <li data-slot="modeling-activity" data-status={status} className="min-w-0">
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
          committed={activity.outcome === 'committed'}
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
