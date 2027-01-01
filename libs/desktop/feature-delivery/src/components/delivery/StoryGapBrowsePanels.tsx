import type { ReactNode, Ref } from 'react';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import { groupDefinedBy } from '@evidence/schema';
import { Badge, SelectField, SelectItem } from '@evidence/desktop-ui-kit';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  ContractRow,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import { RouteNegativeChecks } from './RouteNegativeChecks';

const modeLabels = {
  stories: '按故事',
  routes: '按接口',
  negative: '异常校验',
} satisfies Record<ContractBrowseMode, string>;

function ContractListItem({
  row,
  compact,
  showStory,
  pressed,
  onSelect,
}: {
  row: ContractRow;
  compact: boolean;
  showStory: boolean;
  pressed: boolean;
  onSelect: () => void;
}) {
  const { call, operation, root, route } = row;
  const method = root ? 'GET' : route?.method;
  const path = root ? '/' : route?.path;
  const title = root ? '发现服务与可用操作' : route?.summary;
  return (
    <button
      type="button"
      aria-label={call || operation ? undefined : `${method} ${path}`}
      aria-pressed={pressed}
      title={call ? undefined : `${method} ${path}`}
      className="block w-full rounded px-2 py-1.5 text-left wrap-anywhere hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-accent"
      onClick={onSelect}
    >
      {compact && <span className="block font-medium">{title}</span>}
      {operation ? (
        <span className="grid gap-1 px-1 py-1">
          <span className={showStory ? 'text-muted-foreground' : 'sr-only'}>
            {operation.flowTitle}
          </span>
          {operation.scene && (
            <span className="font-medium">
              第 {operation.sceneNumber} 幕 · {operation.scene.title}
            </span>
          )}
          <span className="font-semibold">
            第 {operation.sequence} 步 · {operation.step.activity}
          </span>
          <code className="text-muted-foreground">
            {route ? `${method} ${path}` : '未绑定接口'}
          </code>
          <span className="sr-only">{operation.ref}</span>
        </span>
      ) : call ? (
        <span className="grid gap-1.5 px-1 py-1">
          <span className="text-[13px] font-semibold">
            <span className={showStory ? undefined : 'sr-only'}>
              {call.flow.title} ·{' '}
            </span>
            {method} · 第 {call.step.sequence} 步 · {call.step.workObjectLabel}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {path ?? '未绑定接口'}
          </span>
          <code className="sr-only">{call.step.ref}</code>
        </span>
      ) : !compact && method ? (
        <span className="flex items-baseline gap-2">
          <Badge variant={method === 'GET' ? 'secondary' : 'info'}>
            {method}
          </Badge>
          <code className="min-w-0 [overflow-wrap:anywhere]">{path}</code>
        </span>
      ) : !method ? (
        <span className="text-muted-foreground">未绑定接口</span>
      ) : null}
      {!operation && !call && !compact && title && (
        <span className="mt-1 block text-muted-foreground">{title}</span>
      )}
    </button>
  );
}

export function StoryGapBrowseFilters({
  mode,
  onMode,
  contexts,
  names,
  view,
  filter,
  search,
  actions,
}: {
  mode: ContractBrowseMode;
  onMode: (mode: ContractBrowseMode) => void;
  contexts: LiveDeliveryPreview['preview']['contexts'];
  names: ReadonlyMap<string, string>;
  view: Pick<ContractBrowseView, 'context' | 'storyId'>;
  filter: (patch: Partial<ContractBrowseView>) => void;
  search?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 py-2">
      <fieldset
        className="flex min-w-0 flex-wrap items-center gap-0.5"
        aria-label="契约浏览方式"
      >
        {Object.entries(modeLabels).map(([key, label]) => (
          <label
            key={key}
            className="inline-flex h-control cursor-pointer items-center rounded-control px-2 text-control text-muted-foreground hover:bg-muted has-checked:bg-accent has-checked:font-medium has-checked:text-accent-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              className="sr-only"
              name="delivery-contract-mode"
              value={key}
              checked={key === mode}
              onChange={() => onMode(key as ContractBrowseMode)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {contexts.length > 0 && (
        <SelectField
          aria-label="上下文边界"
          size="sm"
          className="w-36 max-w-full"
          value={view.context ? `context:${view.context}` : 'all'}
          onValueChange={(key) =>
            filter({
              context: key === 'all' ? undefined : key.slice('context:'.length),
            })
          }
        >
          <SelectItem value="all">全部上下文</SelectItem>
          {contexts.map(({ id, name }) => (
            <SelectItem key={id} value={`context:${id}`}>
              {name}
            </SelectItem>
          ))}
        </SelectField>
      )}
      {names.size > 0 && (
        <SelectField
          aria-label="筛选故事"
          size="sm"
          className="w-36 max-w-full"
          value={
            view.storyId && names.has(view.storyId)
              ? `story:${view.storyId}`
              : 'all'
          }
          onValueChange={(key) =>
            filter({
              storyId: key === 'all' ? undefined : key.slice('story:'.length),
            })
          }
        >
          <SelectItem value="all">全部故事</SelectItem>
          {[...names].map(([id, title]) => (
            <SelectItem key={id} value={`story:${id}`}>
              {title}
            </SelectItem>
          ))}
        </SelectField>
      )}
      {search}
      {actions && (
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          {actions}
        </div>
      )}
    </div>
  );
}

export function StoryGapContractList({
  mode,
  storyId,
  visible,
  current,
  select,
  listRef,
  onListScroll,
}: {
  mode: ContractBrowseMode;
  storyId?: string;
  visible: readonly ContractRow[];
  current?: ContractRow;
  select: (target: DeliveryOpenTarget) => void;
  listRef: Ref<HTMLDivElement>;
  onListScroll: (position: number) => void;
}) {
  if (!visible.length) return null;
  const routeMode = mode === 'routes';
  const negative = current?.negative;
  const negativeRoutes = groupDefinedBy(
    mode === 'negative' ? visible : [],
    (row) => row.target.routeId ?? undefined,
  );
  const routesBySummary = groupDefinedBy(
    routeMode ? visible : [],
    ({ route }) => route?.summary,
  );
  const byStory = mode === 'stories';
  return (
    <div
      ref={listRef}
      onScroll={(event) => onListScroll(event.currentTarget.scrollTop)}
      aria-label="契约列表"
      data-concept-scroll="contract-list"
      className={
        byStory
          ? 'max-h-[22rem] space-y-1 overflow-auto overscroll-contain @min-[44rem]/delivery-main:max-h-[min(60vh,38rem)]'
          : 'max-h-[22rem] space-y-0.5 overflow-auto overscroll-contain rounded-lg border border-border bg-surface p-2.5 @min-[44rem]/delivery-main:max-h-[min(60vh,38rem)]'
      }
    >
      <h3
        className={
          byStory ? 'sr-only' : 'px-2 pt-1 pb-1.5 text-sm font-semibold'
        }
      >
        {routeMode
          ? `${visible.length} 个接口`
          : `${modeLabels[mode]} · ${visible.length}`}
      </h3>
      {mode === 'negative'
        ? [...negativeRoutes.entries()].map(([routeId, entries]) => (
            <div key={routeId} className="space-y-2 border-t border-border p-2">
              <h4 className="min-w-0 font-medium [overflow-wrap:anywhere]">
                {entries[0]?.route
                  ? `${entries[0].route.method} ${entries[0].route.path}`
                  : routeId}
              </h4>
              <RouteNegativeChecks
                cases={entries.flatMap((row) =>
                  row.negative ? [row.negative] : [],
                )}
                selectedId={
                  current?.target.routeId === routeId ? negative?.id : undefined
                }
                onSelect={(id) => {
                  const row = entries.find(
                    ({ target }) => target.caseId === id,
                  );
                  if (row) select(row.target);
                }}
              />
            </div>
          ))
        : visible.map((row) => (
            <ContractListItem
              key={JSON.stringify(row.target)}
              row={row}
              showStory={!storyId}
              compact={
                routeMode &&
                (row.root ||
                  (routesBySummary.get(row.route?.summary ?? '')?.length ??
                    0) === 1)
              }
              pressed={current === row}
              onSelect={() => select(row.target)}
            />
          ))}
    </div>
  );
}
