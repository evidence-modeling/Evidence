import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  EvidenceProjectSummary,
  ProjectTemplateId,
  ProjectTemplateMeta,
} from '@evidence/desktop-contracts/projects';
import type {
  AppPreferences,
  AppPreferencesSnapshot,
} from '@evidence/desktop-contracts/settings';
import {
  activeCommandLayer,
  Button,
  useCommandHotkeys,
  WorkbenchDialog,
} from '@evidence/desktop-ui-kit';
import { commandDefinitions } from '../state/commandRegistry';
import { CreateProjectModal } from '../components/dashboard/CreateProjectModal';
import {
  DashboardAiComposer,
  type ComposerHandle,
} from '../components/dashboard/DashboardAiComposer';
import { DashboardDropOverlay } from '../components/dashboard/DashboardDropOverlay';
import { DashboardFooter } from '../components/dashboard/DashboardFooter';
import { DashboardNavbar } from '../components/dashboard/DashboardNavbar';
import {
  RecentProjectsSection,
  type RecentProjectsHandle,
} from '../components/dashboard/RecentProjectsSection';
import { BusinessStarters } from '../components/dashboard/BusinessStarters';
import { businessStarters } from '../components/dashboard/starterCatalog';
import { loadAppPreferences } from '../state/appPreferences';

const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

export function DashboardScreen() {
  const isMac = window.evidenceAPI.system.platform === 'darwin';
  const shortcut = isMac ? '⌘' : 'Ctrl+';
  const composer = useRef<ComposerHandle>(null);
  const recentList = useRef<RecentProjectsHandle>(null);
  const opening = useRef(false);
  const [openingPath, setOpeningPath] = useState<string>();
  const [projects, setProjects] = useState<readonly EvidenceProjectSummary[]>(
    [],
  );
  const [recentsAttempt, setRecentsAttempt] = useState(0);
  const [recentsLoading, setRecentsLoading] = useState(true);
  const [recentsError, setRecentsError] = useState<string>();
  const retryRecent = useRef<HTMLButtonElement>(null);
  const focusAfterUpdate = useRef(false);
  const [templates, setTemplates] = useState<readonly ProjectTemplateMeta[]>();
  const [templatesError, setTemplatesError] = useState<string>();
  const [error, setError] = useState<string>();
  const [local, setLocal] = useState<AppPreferencesSnapshot>();
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [createRequest, setCreateRequest] = useState<{
    template: ProjectTemplateId;
    open: boolean;
    hasUnsentSource: boolean;
  }>();
  const [openRequest, setOpenRequest] = useState<{
    rootPath: string;
    open: boolean;
    returnToSource?: boolean;
  }>();
  const modalOpen = createRequest?.open || openRequest?.open;
  const setCreateTemplate = (template: ProjectTemplateId) =>
    setCreateRequest({
      template,
      open: true,
      hasUnsentSource: composer.current?.hasSource() === true,
    });
  const [composerBusy, setComposerBusy] = useState(false);
  const returning = projects.length > 0;
  const busy = openingPath !== undefined || composerBusy;
  const catalog = useMemo(() => businessStarters(templates ?? []), [templates]);
  const { suggested } = catalog;
  const defaultProjectsDir = local?.preferences.defaultProjectsDir;
  const closesOnOpen = local?.preferences.closeDashboardOnOpen !== false;

  useEffect(() => {
    let active = true;
    void window.evidenceAPI.projects
      .listRecent()
      .then((result) => {
        if (!active) return;
        if (!result.success) throw new Error(result.error);
        focusAfterUpdate.current =
          document.activeElement === retryRecent.current;
        setProjects((current) => [
          ...current,
          ...result.projects.filter(
            ({ rootPath }) =>
              !current.some((item) => item.rootPath === rootPath),
          ),
        ]);
        setRecentsLoading(false);
      })
      .catch((cause) => {
        if (!active) return;
        setRecentsError(messageOf(cause, '') || '无法读取最近项目。');
        setRecentsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [recentsAttempt]);

  useLayoutEffect(() => {
    if (!focusAfterUpdate.current) return;
    focusAfterUpdate.current = false;
    // Only recover focus when the control disappeared, not if the user moved on.
    if (document.activeElement !== document.body) return;
    if (recentList.current) recentList.current.focusSearch();
    else composer.current?.focus();
  }, [projects]);

  useEffect(() => {
    let active = true;
    const { projects: api, settings } = window.evidenceAPI;
    void api
      .listTemplates()
      .then((result) => {
        if (!active) return;
        if (result.success) setTemplates(result.templates);
        else setTemplatesError(result.error);
      })
      .catch(() => {
        if (active) setTemplatesError('无法读取业务模板。');
      });
    let changed = false;
    const unsubscribe = settings.onAppPreferencesChanged((next) => {
      changed = true;
      if (active) setLocal(next);
    });
    void loadAppPreferences(settings)
      .then((result) => {
        if (result.success && active && !changed) setLocal(result.data);
        else if (!result.success && active && !changed) setError(result.error);
      })
      .catch(() => {
        if (active && !changed) setError('无法读取本机偏好。');
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const rememberProject = useCallback((project: EvidenceProjectSummary) => {
    setProjects((current) =>
      [
        project,
        ...current.filter(({ rootPath }) => rootPath !== project.rootPath),
      ].slice(0, 20),
    );
  }, []);

  const openProject = useCallback(
    async (rootPath?: string, confirmed = false) => {
      if (opening.current) return;
      opening.current = true;
      setError(undefined);
      setOpeningPath(rootPath ?? '');
      const api = window.evidenceAPI.projects;
      try {
        if (rootPath === undefined) {
          const picked = await api.showOpenDialog();
          if (!picked.success) {
            if (!picked.canceled) setError(picked.error);
            return;
          }
          rootPath = picked.rootPath;
          setOpeningPath(rootPath);
        }
        if (!confirmed && closesOnOpen && composer.current?.hasSource()) {
          setOpenRequest({ rootPath, open: true });
          return;
        }
        const result = await api.open(rootPath);
        if (!result.success) throw new Error(result.error);
        await api.openEditorWindow(result.project.rootPath);
        rememberProject(result.project);
      } catch (cause) {
        setError(messageOf(cause, '无法打开项目。'));
      } finally {
        opening.current = false;
        setOpeningPath(undefined);
      }
    },
    [closesOnOpen, rememberProject],
  );

  const removeProject = async (rootPath: string) => {
    setError(undefined);
    try {
      const result = await window.evidenceAPI.projects.removeRecent(rootPath);
      if (!result.success) throw new Error(result.error);
      focusAfterUpdate.current = true;
      setProjects((current) =>
        current.filter((project) => project.rootPath !== rootPath),
      );
    } catch (cause) {
      setError(messageOf(cause, '无法移除最近项目。'));
    }
  };
  const revealProject = async (rootPath: string) => {
    setError(undefined);
    try {
      await window.evidenceAPI.projects.revealInFinder(rootPath);
    } catch (cause) {
      setError(messageOf(cause, '无法在文件管理器中显示项目。'));
    }
  };
  const updatePreferences = async (patch: Partial<AppPreferences>) => {
    if (savingPreferences) return;
    setSavingPreferences(true);
    setError(undefined);
    try {
      const result =
        await window.evidenceAPI.settings.updateAppPreferences(patch);
      if (!result.success) throw new Error(result.error);
      setLocal(result.data);
    } catch (cause) {
      setError(messageOf(cause, '无法保存本机偏好。'));
    } finally {
      setSavingPreferences(false);
    }
  };

  const dashboardCommands = [
    ['dashboard.open', openProject],
    [
      'dashboard.create',
      suggested ? () => setCreateTemplate(suggested.id) : undefined,
    ],
    ['dashboard.composer', () => composer.current?.focus()],
    [
      'dashboard.recent-search',
      returning ? () => recentList.current?.focusSearch() : undefined,
    ],
  ] as const;
  const recentCommands = [
    ['dashboard.recent-previous', -1],
    ['dashboard.recent-next', 1],
    ['dashboard.recent-open', 0],
  ] as const;
  const available = (event: KeyboardEvent) =>
    !modalOpen &&
    !activeCommandLayer(event.target instanceof Element ? event.target : null);
  useCommandHotkeys([
    ...dashboardCommands.flatMap(([id, action]) =>
      action
        ? [
            {
              keys: commandDefinitions[id].keys,
              run: (event: KeyboardEvent) => {
                if (!available(event) || busy) return;
                event.preventDefault();
                void action();
              },
            },
          ]
        : [],
    ),
    ...recentCommands.map(([id, direction]) => ({
      keys: commandDefinitions[id].keys,
      repeat: direction !== 0,
      run: (event: KeyboardEvent) => {
        if (!busy && available(event))
          recentList.current?.navigate(event, direction);
      },
    })),
  ]);

  const dropFolder = useCallback(
    (rootPath: string) => {
      void openProject(rootPath);
    },
    [openProject],
  );
  const dropFiles = useCallback((files: readonly File[]) => {
    setError(undefined);
    composer.current?.loadFiles(files);
  }, []);

  return (
    <>
      <div
        className="flex h-full flex-col bg-background"
        data-dashboard
        inert={modalOpen || undefined}
      >
        <DashboardNavbar
          isMac={isMac}
          openDisabled={busy}
          onOpen={() => void openProject()}
        />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[840px] flex-col gap-3 px-6 pt-5 pb-5 md:px-9 [@media(min-height:760px)]:gap-4 [@media(min-height:760px)]:pt-8">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-3xl font-semibold tracking-tight">
                讲讲你的业务
              </h1>
              <p className="text-sm text-muted-foreground">
                写下谁做了什么、留下了什么凭证，再到工作台整理成业务故事。
              </p>
            </div>
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-destructive-border bg-destructive-subtle px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere text-destructive"
              >
                {error}
              </p>
            )}
            <DashboardAiComposer
              ref={composer}
              disabled={openingPath !== undefined}
              shortcut={shortcut}
              onCreated={rememberProject}
              onBusyChange={setComposerBusy}
            />
            <details>
              <summary
                id="business-starters-title"
                className="cursor-pointer rounded-sm text-sm font-medium text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                业务模板
              </summary>
              <div className="pt-2">
                {templates && catalog.unavailable.length > 0 && (
                  <p
                    role="status"
                    className="mb-2 text-xs wrap-anywhere text-warning"
                  >
                    以下模板未通过校验，暂不能新建项目：
                    {catalog.unavailable.join('、')}
                    。仍可填入原文，不会创建项目。
                  </p>
                )}
                <BusinessStarters
                  catalog={catalog}
                  disabled={busy}
                  shortcut={shortcut}
                  onSelect={setCreateTemplate}
                  onDraft={(brief) => composer.current?.suggest(brief)}
                />
                {templatesError && (
                  <p
                    role="alert"
                    className="mt-2 text-xs wrap-anywhere text-destructive"
                  >
                    {templatesError}
                  </p>
                )}
                {!templates && !templatesError && (
                  <p
                    role="status"
                    className="mt-2 text-xs text-muted-foreground"
                  >
                    正在读取业务模板…
                  </p>
                )}
              </div>
            </details>
            {(recentsError || recentsLoading) && (
              <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3 text-xs">
                {recentsLoading ? (
                  <p role="status" className="text-muted-foreground">
                    正在读取最近项目…
                  </p>
                ) : (
                  <p role="alert" className="wrap-anywhere text-destructive">
                    无法读取最近项目。
                    {recentsError !== '无法读取最近项目。' && recentsError}
                  </p>
                )}
                {(recentsError || recentsAttempt > 0) && (
                  <Button
                    ref={retryRecent}
                    variant="outline"
                    size="sm"
                    type="button"
                    className="ml-auto"
                    aria-label="重试读取最近项目"
                    aria-disabled={recentsLoading}
                    onClick={() => {
                      if (recentsLoading) return;
                      setRecentsError(undefined);
                      setRecentsLoading(true);
                      setRecentsAttempt((n) => n + 1);
                    }}
                  >
                    重试
                  </Button>
                )}
              </div>
            )}
            {returning && (
              <RecentProjectsSection
                ref={recentList}
                projects={projects}
                openingPath={openingPath}
                disabled={busy}
                homeDirectory={local?.homeDirectory}
                shortcut={shortcut}
                onOpen={(rootPath) => void openProject(rootPath)}
                onRemove={(rootPath) => void removeProject(rootPath)}
                onReveal={(rootPath) => void revealProject(rootPath)}
              />
            )}
          </div>
        </main>
        <DashboardFooter
          preferences={local?.preferences}
          disabled={savingPreferences || busy}
          onChange={(patch) => void updatePreferences(patch)}
        />
      </div>
      <DashboardDropOverlay
        disabled={busy || Boolean(modalOpen)}
        onFolder={dropFolder}
        onFiles={dropFiles}
        onError={setError}
      />
      {createRequest && templates && (
        <CreateProjectModal
          key={createRequest.template}
          initialTemplateId={createRequest.template}
          open={createRequest.open}
          templates={templates}
          baseDirectory={defaultProjectsDir}
          homeDirectory={local?.homeDirectory}
          warnUnsentSource={closesOnOpen && createRequest.hasUnsentSource}
          onCreated={rememberProject}
          onClose={() =>
            setCreateRequest(
              (request) => request && { ...request, open: false },
            )
          }
          onExited={() =>
            setCreateRequest((request) => (request?.open ? request : undefined))
          }
        />
      )}
      {openRequest && (
        <WorkbenchDialog
          size="md"
          open={openRequest.open}
          busy={false}
          title="尚有未发送的原文"
          description="打开工作台后首页将关闭。首页原文不会带入项目或发送给 AI。若原文未同步，请先返回并复制原文。"
          onClose={() => setOpenRequest({ ...openRequest, open: false })}
          onExited={() => {
            if (openRequest.returnToSource) composer.current?.focus();
            setOpenRequest((request) => (request?.open ? request : undefined));
          }}
        >
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              data-dialog-autofocus=""
              onClick={() =>
                setOpenRequest({
                  ...openRequest,
                  open: false,
                  returnToSource: true,
                })
              }
            >
              返回原文
            </Button>
            <Button
              type="button"
              onClick={() => {
                setOpenRequest({ ...openRequest, open: false });
                void openProject(openRequest.rootPath, true);
              }}
            >
              继续打开
            </Button>
          </div>
        </WorkbenchDialog>
      )}
    </>
  );
}
