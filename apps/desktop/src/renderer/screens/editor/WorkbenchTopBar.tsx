import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  CircleHelp,
  Ellipsis,
  FolderOpen,
  Network,
  PanelLeft,
  Presentation,
  Search,
  Settings2,
} from 'lucide-react';
import {
  ariaShortcuts,
  Button,
  cn,
  commandKeys,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  ToggleGroup,
  ToggleGroupItem,
  toast,
} from '@evidence/desktop-ui-kit';
import type { CommandItem } from '../../state/commandRegistry';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';

export const WorkbenchTopBar = ({
  state,
  surfaces,
  healthBlocks,
  deliveryReady,
  saveStatus,
  deliveryProgress,
  pendingAssumptionCount,
  onNextAssumption,
  checking,
  modelActionsBlocked,
  commands,
}: {
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  healthBlocks: number;
  deliveryReady: boolean;
  saveStatus: ReactNode;
  deliveryProgress?: string;
  pendingAssumptionCount: number;
  onNextAssumption?: () => void;
  checking: boolean;
  modelActionsBlocked: boolean;
  commands: readonly CommandItem[];
}) => {
  const save = commands.find(({ id }) => id === 'model.flush');
  const palette = commands.find(({ id }) => id === 'view.palette');
  const help = commands.find(({ id }) => id === 'view.shortcuts');
  const lens = commands.find(({ id }) => id === 'view.canvas-lens');
  const recheck = commands.find(({ id }) => id === 'diagnostics.rerun');
  const delivery = commands.find(({ id }) => id === 'delivery.contract');
  const settings = commands.find(({ id }) => id === 'view.settings');
  const modelChecksPassed = deliveryReady && !checking && healthBlocks === 0;
  const deliveryStatus = healthBlocks
    ? `${healthBlocks} 项阻断`
    : modelChecksPassed
      ? '模型检查通过'
      : undefined;
  const deliveryLabel = deliveryStatus ? `交付 · ${deliveryStatus}` : '交付';
  const [saving, setSaving] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const lenses = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (lenses.current?.contains(document.activeElement)) {
      lenses.current
        .querySelector<HTMLButtonElement>('[aria-checked="true"]')
        ?.focus({ preventScroll: true });
    }
  }, [surfaces.canvasLens]);
  const menuAction = useRef<() => void>(undefined);

  // Start the action after the menu has relinquished focus. Dialogs and
  // temporary panes can then capture the persistent button as their origin.
  const afterMenuClose = (action: (() => void) | undefined) => () => {
    menuAction.current = action;
  };
  const saveDraft = async () => {
    if (!state.persistenceId || saving || state.session.isDocumentLocked())
      return;
    setSaving(true);
    let unlock: (() => void) | undefined;
    try {
      unlock = await state.pauseEdits();
      const result = await window.evidenceAPI.projects.saveDraft({
        rootPath: state.rootPath,
        persistenceId: state.persistenceId,
      });
      if (!result.success && !result.canceled) toast.error(result.error);
      if (result.success && result.openError)
        toast.error(`已保存到 ${result.rootPath}。${result.openError}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法保存草稿。');
    } finally {
      unlock?.();
      setSaving(false);
    }
  };
  const { layout } = surfaces;
  const isMac = window.evidenceAPI.system.platform === 'darwin';
  return (
    <header
      data-workbench-chrome=""
      aria-label="工作台顶栏"
      onDoubleClick={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest(
            'button, a, input, textarea, select, [role="button"], [role="menuitem"]',
          )
        )
          return;
        void window.evidenceAPI.system.toggleWindowMaximize();
      }}
      className="evidence-drag-region flex min-h-topbar-height shrink-0 items-center justify-between gap-x-1 border-b border-border bg-surface px-2 @max-[620px]/workspace:flex-wrap @max-[620px]/workspace:gap-y-1 @max-[620px]/workspace:py-1 @min-[760px]/workspace:gap-x-3 @min-[760px]/workspace:px-[18px]"
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 @max-[620px]/workspace:basis-full',
          isMac &&
            'pl-[calc(var(--evidence-traffic-light-space)-8px)] @min-[760px]/workspace:pl-[calc(var(--evidence-traffic-light-space)-18px)]',
        )}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`项目文件：${state.project.name}`}
              title={state.project.name}
              data-workbench-trigger="project"
              className="evidence-no-drag min-w-0 shrink gap-1.5 px-2 font-semibold data-[state=open]:bg-muted"
            >
              <FolderOpen
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="truncate">{state.project.name}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground"
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {state.project.draft ? (
              <DropdownMenuItem
                disabled={modelActionsBlocked || !state.persistenceId || saving}
                onSelect={() => void saveDraft()}
              >
                保存到本地项目…
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                onSelect={() =>
                  void window.evidenceAPI.projects
                    .revealInFinder(state.rootPath)
                    .catch(() => toast.error('无法显示项目目录。'))
                }
              >
                显示项目目录
              </DropdownMenuItem>
            )}
            {save && (
              <DropdownMenuItem
                disabled={save.disabled}
                aria-keyshortcuts={save.keys && ariaShortcuts(save.keys)}
                onSelect={() => void save.perform?.()}
              >
                {save.title}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() =>
                void window.evidenceAPI.projects
                  .openSecondEditor(state.rootPath)
                  .catch(() => toast.error('无法打开第二个编辑窗口。'))
              }
            >
              在新窗口打开当前项目
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {saveStatus}
      </div>
      <ToggleGroup
        ref={lenses}
        type="single"
        role="radiogroup"
        data-workbench-trigger="lens"
        segmented
        className="evidence-no-drag"
        onKeyDownCapture={(event) => {
          if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
            return;
          if (
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(
              event.key,
            )
          ) {
            event.preventDefault();
            event.stopPropagation();
            surfaces.toggleCanvasLens();
          }
        }}
        aria-label="工作台视角"
        value={surfaces.canvasLens}
        onValueChange={(value) => {
          if (value && value !== surfaces.canvasLens)
            surfaces.toggleCanvasLens();
        }}
      >
        <ToggleGroupItem
          value="business"
          aria-label="业务视角"
          aria-keyshortcuts={lens?.keys && ariaShortcuts(lens.keys)}
        >
          <span>
            业务
            <span className="hidden @min-[760px]/workspace:inline">视角</span>
          </span>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="engineering"
          aria-label="工程视角"
          aria-keyshortcuts={lens?.keys && ariaShortcuts(lens.keys)}
        >
          <span>
            工程
            <span className="hidden @min-[760px]/workspace:inline">视角</span>
          </span>
          <Kbd
            aria-hidden="true"
            className="hidden @min-[1000px]/workspace:inline-flex"
          >
            ⇧D
          </Kbd>
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="evidence-no-drag flex shrink-0 items-center justify-end gap-1 @min-[1000px]/workspace:flex-1">
        {pendingAssumptionCount > 0 && onNextAssumption && (
          <Button size="xs" variant="outline" onClick={onNextAssumption}>
            待核实假设 {pendingAssumptionCount}
          </Button>
        )}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={palette?.perform}
          aria-label="打开快速命令"
          aria-keyshortcuts={palette?.keys && ariaShortcuts(palette.keys)}
          data-workbench-trigger="commands"
          title="打开快速命令"
        >
          <Search size={16} aria-hidden="true" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={moreTrigger}
              variant="ghost"
              size="icon"
              aria-label="更多工作台操作"
              title="更多工作台操作"
              data-workbench-trigger="more"
              className="evidence-no-drag data-[state=open]:bg-muted"
            >
              <Ellipsis size={16} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              const action = menuAction.current;
              if (!action) return;
              menuAction.current = undefined;
              event.preventDefault();
              moreTrigger.current?.focus({ preventScroll: true });
              action();
            }}
          >
            <DropdownMenuItem
              data-workbench-trigger="companion"
              aria-controls="workbench-canvas"
              aria-keyshortcuts={ariaShortcuts(commandKeys.companion)}
              onSelect={afterMenuClose(layout.toggleCompanionGraph)}
            >
              <Network aria-hidden="true" />
              {layout.companionGraphOpen ? '收起伴随图' : '展开伴随图'}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-workbench-trigger="navigator"
              aria-controls="flow-navigator"
              aria-keyshortcuts={ariaShortcuts(commandKeys.sidebar)}
              onSelect={afterMenuClose(layout.toggleSidebar)}
            >
              <PanelLeft aria-hidden="true" />
              {layout.sidebarOpen ? '收起流程导航' : '展开流程导航'}
            </DropdownMenuItem>
            {(surfaces.selectedFlowId || layout.focusedReading) && (
              <DropdownMenuItem
                onSelect={afterMenuClose(layout.toggleFocusedReading)}
              >
                <Presentation aria-hidden="true" />
                {layout.focusedReading ? '退出专注演练' : '专注演练'}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {recheck && (
              <DropdownMenuItem
                disabled={recheck.disabled}
                aria-keyshortcuts={recheck.keys && ariaShortcuts(recheck.keys)}
                onSelect={afterMenuClose(recheck.perform)}
              >
                {recheck.title}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!settings || settings.disabled}
              aria-haspopup="dialog"
              aria-keyshortcuts={settings?.keys && ariaShortcuts(settings.keys)}
              onSelect={afterMenuClose(settings?.perform)}
            >
              <Settings2 aria-hidden="true" />
              打开设置
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!help || help.disabled}
              aria-haspopup="dialog"
              onSelect={afterMenuClose(help?.perform)}
            >
              <CircleHelp aria-hidden="true" />
              工作台快捷键
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="delivery"
          disabled={!delivery || delivery.disabled}
          aria-haspopup="dialog"
          data-workbench-trigger="delivery"
          aria-keyshortcuts={delivery?.keys && ariaShortcuts(delivery.keys)}
          aria-label={deliveryLabel}
          title={
            deliveryProgress
              ? `${deliveryLabel} · 当前流程示例数据齐备 ${deliveryProgress} 步`
              : deliveryLabel
          }
          onClick={delivery?.perform}
        >
          交付
          {deliveryStatus && (
            <span className="hidden @min-[1000px]/workspace:inline">
              · {deliveryStatus}
            </span>
          )}
        </Button>
      </div>
    </header>
  );
};
