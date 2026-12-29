import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ContextKind, DomainStoryAST } from '@evidence/schema';
import type {
  FlattenedBreachStory,
  StoryFlowGroup,
  FlowPrefixProgress,
} from '@evidence/model-core';
import { hotkeysCoreFeature, syncDataLoaderFeature } from '@headless-tree/core';
import { useTree } from '@headless-tree/react';
import {
  BookOpen,
  ChevronRight,
  Folder,
  GitBranch,
  ListTree,
} from 'lucide-react';
import {
  Badge,
  cn,
  DisclosureContent,
  FLOW_SECTION_LABELS,
  STORY_ROLE_BADGES,
  storyRoleOf,
} from '@evidence/desktop-ui-kit';
import {
  rowClass,
  chevronClass,
  selectionClass,
  headingClass,
} from './flowNavigatorRailStyles';

type FlowNavigatorSelection = {
  selectedStoryId: string | null;
  onSelectFlow: (storyId: string | null) => void;
};
export type FlowNavigatorCoverage = { bound: number; total: number };
export type FlowNavigatorDisclosure = { expanded: boolean };
export type FlowNavigatorTreeRow = {
  story: DomainStoryAST;
  branch?: FlattenedBreachStory;
  draft?: StoryFlowGroup['lineageStatus'];
};

type TreeRow = FlowNavigatorTreeRow;
type Disclosure = FlowNavigatorDisclosure;
type Coverage = FlowNavigatorCoverage;

function branchSummary(
  { branch, draft, story }: TreeRow,
  engineering: boolean,
) {
  if (!branch) {
    return draft && engineering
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
  if (!engineering)
    return [anchor, branch.forkReason].filter(Boolean).join(' · ');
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
  engineering,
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
  engineering: boolean;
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
  const { selectedStoryId } = controls;
  const [keyboardChange, setKeyboardChange] = useState(false);
  const previousDisclosure = useRef(disclosure);
  const [stepsReopened, setStepsReopened] = useState<Disclosure>();
  const groupId = useId();
  const rootId = selectedStoryId
    ? byId.get(selectedStoryId)?.branch?.rootStoryId
    : undefined;
  const selectedRootId = rootId && byId.has(rootId) ? rootId : undefined;
  const tree = useTree<TreeRow>({
    rootItemId: '',
    initialState: {
      expandedItems:
        disclosure?.expanded === false
          ? []
          : [...children.keys()].filter(Boolean),
    },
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
  }, [tree, followSelection, selectedRootId, selectedStoryId]);
  useLayoutEffect(() => {
    if (!disclosure || previousDisclosure.current === disclosure) return;
    previousDisclosure.current = disclosure;
    tree.applySubStateUpdate(
      'expandedItems',
      disclosure.expanded ? [...children.keys()].filter(Boolean) : [],
    );
  }, [tree, disclosure, children]);
  const visible = new Map(tree.getItems().map((item) => [item.getId(), item]));
  const immediate = instant || keyboardChange;
  const renderSteps = (id: string) =>
    id === selectedStoryId &&
    (disclosure?.expanded !== false || stepsReopened === disclosure)
      ? selectedSteps
      : null;
  return (
    <div
      {...tree.getContainerProps(
        engineering ? `${FLOW_SECTION_LABELS.stories}列表` : '业务故事列表',
      )}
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
          const summary = branchSummary(row, engineering);
          const counts = engineering ? coverage.get(id) : undefined;
          const progress = engineering ? flowProgress?.get(id) : undefined;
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
          const badge = engineering
            ? STORY_ROLE_BADGES[
                storyRoleOf(story, contextKind, terminalWorkObjectRefs)
              ]
            : undefined;
          return (
            <button
              {...item?.getProps()}
              key={id}
              type="button"
              aria-label={
                badge
                  ? `${badge.label} · ${story.title} · ${deliveryLabel}`
                  : story.title
              }
              aria-selected={isSelected}
              aria-owns={isFolder && expanded ? branchGroupId : undefined}
              title={[story.title, summary].filter(Boolean).join(' · ')}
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
                id !== root && 'ms-1.5',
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
              <span className="min-w-0 flex-1">
                <span className="block truncate">{story.title}</span>
                {engineering && (
                  <span className="block text-[10px] leading-tight font-normal wrap-anywhere text-muted-foreground tabular-nums">
                    {deliveryLabel}
                  </span>
                )}
              </span>
              {!isFolder && badge && (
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
  byContext,
  engineering,
  heading,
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
  engineering: boolean;
  heading?: string;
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
  const sectionName =
    heading ?? (engineering ? FLOW_SECTION_LABELS.stories : '故事章节');
  return (
    <section
      data-no-motion={filtered || undefined}
      aria-label={engineering ? `${sectionName}导航` : sectionName}
    >
      {(engineering || heading) && (
        <h3 className={cn(headingClass, 'flex items-center gap-2')}>
          <ListTree aria-hidden="true" className="size-3" />
          <span className="flex-1">{sectionName}</span>
          {engineering && (
            <span className="tabular-nums">
              {[...byContext.values()].reduce(
                (sum, rows) => sum + rows.length,
                0,
              )}
            </span>
          )}
        </h3>
      )}
      {[...byContext].map(([id, rows], index) => {
        const label = contextLabels?.get(id) ?? id;
        const selected = rows.some(({ story }) => story.id === selectedStoryId);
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
              {engineering && (
                <span className="shrink-0 tabular-nums">{rows.length}</span>
              )}
            </button>
            <DisclosureContent
              id={contentId}
              open={expanded}
              instant={filtered}
              className="ms-6 border-s border-border ps-1.5"
            >
              <StoryTree
                engineering={engineering}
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
    </section>
  );
}
