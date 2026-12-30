import {
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type {
  ContextKind,
  DomainStoryAST,
  FulfillmentStory,
} from '@evidence/schema';
import { SourceRow, type SourceControls } from './FlowNavigatorSourceRows';
import type {
  FlattenedBreachStory,
  StoryFlowGroup,
  FlowPrefixProgress,
} from '@evidence/model-core';
import { hotkeysCoreFeature, syncDataLoaderFeature } from '@headless-tree/core';
import { useTree } from '@headless-tree/react';
import { BookOpen, ChevronRight, Folder, GitBranch } from 'lucide-react';
import {
  Badge,
  cn,
  DisclosureContent,
  STORY_ROLE_BADGES,
  storyRoleOf,
} from '@evidence/desktop-ui-kit';
import {
  rowClass,
  chevronClass,
  selectionClass,
} from './flowNavigatorRailStyles';

type FlowNavigatorSelection = {
  selectedStoryId: string | null;
  sourceControls?: SourceControls;
  revealedId?: string;
  onSelectFlow: (storyId: string | null) => void;
};
export type FlowNavigatorCoverage = { bound: number; total: number };
export type FlowNavigatorDisclosure = { expanded: boolean };
export type FlowNavigatorTreeRow = {
  story: DomainStoryAST;
  source?: FulfillmentStory;
  branch?: FlattenedBreachStory;
  draft?: StoryFlowGroup['lineageStatus'];
};

type TreeRow = FlowNavigatorTreeRow;
type Disclosure = FlowNavigatorDisclosure;
type Coverage = FlowNavigatorCoverage;

function branchSummary({ branch, draft, story }: TreeRow) {
  if (!branch) {
    return draft
      ? [
          '异常草稿',
          draft,
          story.forkedFrom?.triggerRuleRef,
          story.forkedFrom?.reason,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
  }
  const anchor =
    branch.depth === 1 && branch.forkSequence !== undefined
      ? `自第 ${branch.forkSequence} 步转入`
      : `接续《${branch.parentStoryTitle}》${branch.forkSequence === undefined ? '' : `第 ${branch.forkSequence} 步`}`;
  return [
    anchor,
    `L${branch.depth}`,
    branch.crossContextFromParent && '跨合同',
    branch.triggerRuleRef,
    branch.forkReason,
  ]
    .filter(Boolean)
    .join(' · ');
}

function FlowStatusDot({ progress }: { progress?: FlowPrefixProgress }) {
  const ready =
    progress && progress.totalCount > 0
      ? progress.compiledCount >= progress.totalCount
      : undefined;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        ready === undefined
          ? 'bg-neutral-dot'
          : ready
            ? 'bg-success'
            : 'bg-warning',
      )}
    />
  );
}

function StoryTree({
  rows,
  expandedBranches,
  onExpandBranches,
  coverage,
  flowProgress,
  contextKind,
  terminalWorkObjectRefs,
  disclosure,
  followSelection,
  instant,
  selectedSteps,
  ...controls
}: FlowNavigatorSelection & {
  rows: readonly TreeRow[];
  expandedBranches?: string[];
  onExpandBranches: (ids: string[]) => void;
  flowProgress?: ReadonlyMap<string, FlowPrefixProgress>;
  coverage: ReadonlyMap<string, Coverage>;
  contextKind?: ContextKind;
  terminalWorkObjectRefs?: ReadonlySet<string>;
  disclosure?: Disclosure;
  followSelection: boolean;
  instant: boolean;
  selectedSteps: ReactNode;
}) {
  const { byId, children } = useMemo(() => {
    const byId = new Map(rows.map((row) => [row.story.id, row]));
    const children = new Map<string, string[]>();
    for (const { story, branch } of rows) {
      const root =
        branch && byId.has(branch.rootStoryId) ? branch.rootStoryId : '';
      const items = children.get(root) ?? [];
      items.push(story.id);
      children.set(root, items);
    }
    return { byId, children };
  }, [rows]);
  const { selectedStoryId, sourceControls } = controls;
  const activeId = sourceControls?.sources.current?.id ?? selectedStoryId;
  const [keyboardChange, setKeyboardChange] = useState(false);
  const expandedItems = useMemo(
    () =>
      expandedBranches ??
      (disclosure?.expanded === false
        ? []
        : [...children.keys()].filter(Boolean)),
    [expandedBranches, children, disclosure],
  );
  const [stepsReopened, setStepsReopened] = useState<Disclosure>();
  const groupId = useId();
  const rootId = activeId ? byId.get(activeId)?.branch?.rootStoryId : undefined;
  const selectedRootId = rootId && byId.has(rootId) ? rootId : undefined;
  const tree = useTree<TreeRow>({
    rootItemId: '',
    state: { expandedItems },
    setExpandedItems: (update) =>
      onExpandBranches(
        typeof update === 'function' ? update(expandedItems) : update,
      ),
    getItemName: (item) => item.getItemData().story.title,
    isItemFolder: (item) => Boolean(children.get(item.getId())?.length),
    dataLoader: {
      getItem: (id) => byId.get(id)!,
      getChildren: (id) => children.get(id) ?? [],
    },
    features: [syncDataLoaderFeature, hotkeysCoreFeature],
    onPrimaryAction: (item) => {
      setStepsReopened(disclosure);
      controls.onSelectFlow(item.getId());
    },
    hotkeys: {
      expandOrDown: {
        hotkey: 'ArrowRight',
        canRepeat: true,
        preventDefault: true,
        handler: (_, tree) => {
          const item = tree.getFocusedItem();
          if (!item.isFolder()) return;
          if (!item.isExpanded()) item.expand();
          else {
            item.getChildren()[0]?.setFocused();
            tree.updateDomFocus();
          }
        },
      },
      collapseOrUp: { hotkey: 'ArrowLeft', preventDefault: true },
    },
  });
  useLayoutEffect(() => {
    tree.rebuildTree();
    const focused = tree.getState().focusedItem;
    if (focused && !tree.getItems().some((item) => item.getId() === focused))
      tree.applySubStateUpdate('focusedItem', null);
  }, [tree, byId]);
  useLayoutEffect(() => {
    if (!followSelection || !selectedRootId) return;
    const root = tree.getItemInstance(selectedRootId);
    if (!root.isExpanded()) root.expand();
  }, [tree, followSelection, selectedRootId, activeId]);
  const visible = new Map(tree.getItems().map((item) => [item.getId(), item]));
  const immediate = instant || keyboardChange;
  const renderSteps = (id: string) =>
    id === selectedStoryId &&
    (disclosure?.expanded !== false ||
      stepsReopened === disclosure ||
      controls.revealedId === id)
      ? selectedSteps
      : null;
  return (
    <div
      {...tree.getContainerProps('履约详情列表')}
      onKeyDownCapture={(event) => {
        if (event.key.startsWith('Arrow')) setKeyboardChange(true);
      }}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5"
      data-no-motion={immediate || undefined}
    >
      {(children.get('') ?? []).map((root, index) => {
        const expanded = visible.get(root)?.isExpanded() ?? false;
        const branchIds = children.get(root) ?? [];
        const branchGroupId = `${groupId}-${index}`;
        const renderRow = (id: string) => {
          const item = visible.get(id);
          const row = byId.get(id)!;
          const isFolder = Boolean(children.get(id)?.length);
          const isSelected = id === selectedStoryId;
          const { story } = row;
          const summary = branchSummary(row);
          const counts = coverage.get(id);
          const progress = flowProgress?.get(id);
          const compiled =
            progress?.modelingReadyPrefixLength === undefined
              ? undefined
              : progress;
          const compilationLabel = compiled
            ? `已编译 ${compiled.compiledCount}/${compiled.totalCount}`
            : '编译未核对';
          const deliveryLabel = counts
            ? `HTTP 绑定 ${counts.bound}/${counts.total} · ${compilationLabel}`
            : compilationLabel;
          const badge =
            STORY_ROLE_BADGES[
              storyRoleOf(story, contextKind, terminalWorkObjectRefs)
            ];
          const projection = (
            <button
              {...item?.getProps()}
              key={id}
              type="button"
              aria-label={`${badge.label} · ${story.title} · ${deliveryLabel}`}
              aria-selected={isSelected}
              aria-owns={isFolder && expanded ? branchGroupId : undefined}
              title={[
                row.source && '履约投影',
                story.title,
                summary,
                deliveryLabel,
              ]
                .filter(Boolean)
                .join(' · ')}
              onFocus={() => item?.setFocused()}
              onClick={(event) => {
                if (!item) return;
                setKeyboardChange(false);
                item.setFocused();
                if (
                  isFolder &&
                  event.target instanceof Element &&
                  event.target.closest('[data-branch-toggle]')
                ) {
                  if (item.isExpanded()) item.collapse();
                  else item.expand();
                } else item.primaryAction();
              }}
              className={cn(
                rowClass,
                'group flex min-h-9 w-auto min-w-0 items-center gap-2 border border-transparent text-[13px]',
                row.source && 'shrink-0 gap-1 px-1',
                !row.source && id !== root && 'ms-1.5',
                isSelected && selectionClass,
              )}
            >
              <span
                aria-hidden="true"
                className="relative shrink-0 text-muted-foreground"
              >
                {row.branch || row.draft ? (
                  <GitBranch className="size-3.5" />
                ) : (
                  <BookOpen className="size-3.5" />
                )}
                {compiled && (
                  <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full bg-surface">
                    <FlowStatusDot progress={compiled} />
                  </span>
                )}
              </span>
              {!row.source && (
                <span className="min-w-0 flex-1 truncate">{story.title}</span>
              )}
              {(!isFolder || row.source) && (
                <Badge
                  variant={badge.variant}
                  className="shrink-0 rounded bg-muted px-1 text-[10px] group-aria-selected:bg-surface"
                >
                  {badge.label}
                </Badge>
              )}
              {isFolder && (
                <span
                  data-branch-toggle=""
                  aria-hidden="true"
                  className="-my-1 -me-1.5 self-stretch px-1 py-1.5 text-muted-foreground"
                >
                  <ChevronRight
                    className={cn(chevronClass, expanded && 'rotate-90')}
                  />
                </span>
              )}
            </button>
          );
          return row.source && sourceControls ? (
            <SourceRow
              controls={sourceControls}
              story={row.source}
              projection={projection}
              projectionSelected={isSelected}
            />
          ) : (
            projection
          );
        };
        return (
          <div key={root} className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
            {renderRow(root)}
            {renderSteps(root)}
            {branchIds.length > 0 && (
              <DisclosureContent
                id={branchGroupId}
                role="group"
                open={expanded}
                instant={immediate}
              >
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 pt-0.5">
                  {branchIds.map((id) => (
                    <div
                      key={id}
                      className="grid min-w-0 grid-cols-[minmax(0,1fr)]"
                    >
                      {renderRow(id)}
                      {renderSteps(id)}
                    </div>
                  ))}
                </div>
              </DisclosureContent>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function FlowNavigatorStoryTree({
  expandedBranches,
  onExpandBranches,
  sourceControls,
  revealedId,
  byContext,
  contextLabels,
  contextKinds,
  contextOverrides,
  onContextToggle,
  disclosure,
  selectedStoryId,
  onSelectFlow,
  selectedSteps,
  coverage,
  flowProgress,
  terminalWorkObjectRefs,
  followSelection,
  filterActive,
  filtered,
}: FlowNavigatorSelection & {
  byContext: ReadonlyMap<string, readonly TreeRow[]>;
  expandedBranches: ReadonlyMap<string, string[]>;
  onExpandBranches: (context: string, ids: string[]) => void;
  contextLabels?: ReadonlyMap<string, string>;
  contextKinds?: ReadonlyMap<string, ContextKind>;
  contextOverrides: ReadonlyMap<string, boolean>;
  onContextToggle: (id: string, expanded: boolean) => void;
  disclosure?: Disclosure;
  selectedSteps: ReactNode;
  coverage: ReadonlyMap<string, Coverage>;
  flowProgress?: ReadonlyMap<string, FlowPrefixProgress>;
  terminalWorkObjectRefs?: ReadonlySet<string>;
  followSelection: boolean;
  filterActive: boolean;
  filtered: boolean;
}) {
  const contextId = useId();
  if (!byContext.size) return null;
  return (
    <div data-no-motion={filtered || undefined}>
      {[...byContext].map(([id, rows], index) => {
        const label = contextLabels?.get(id) ?? id;
        const activeId = sourceControls?.sources.current?.id ?? selectedStoryId;
        const selected = rows.some(({ story }) => story.id === activeId);
        const expanded =
          contextOverrides.get(id) ??
          disclosure?.expanded ??
          (index === 0 || filterActive || (followSelection && selected));
        const contentId = `${contextId}-${index}`;
        return (
          <div key={id} className="mb-1">
            <button
              type="button"
              title={label}
              aria-expanded={expanded}
              aria-controls={contentId}
              className={cn(
                rowClass,
                'flex min-h-9 items-center gap-2 ps-4 text-[13px] font-semibold',
              )}
              onClick={() => onContextToggle(id, !expanded)}
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(chevronClass, expanded && 'rotate-90')}
              />
              <Folder
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="shrink-0 tabular-nums">{rows.length}</span>
            </button>
            <DisclosureContent
              id={contentId}
              open={expanded}
              instant={filtered}
              className="ms-6 border-s border-border ps-1.5"
            >
              <StoryTree
                expandedBranches={expandedBranches.get(id)}
                onExpandBranches={(ids) => onExpandBranches(id, ids)}
                sourceControls={sourceControls}
                revealedId={revealedId}
                selectedStoryId={selectedStoryId}
                onSelectFlow={onSelectFlow}
                rows={rows}
                selectedSteps={selectedSteps}
                coverage={coverage}
                flowProgress={flowProgress}
                contextKind={contextKinds?.get(id)}
                terminalWorkObjectRefs={terminalWorkObjectRefs}
                disclosure={disclosure}
                followSelection={followSelection}
                instant={filtered}
              />
            </DisclosureContent>
          </div>
        );
      })}
    </div>
  );
}
