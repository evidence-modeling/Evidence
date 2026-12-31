import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type OpenDialogOptions,
  type WebContents,
} from 'electron';

import {
  EVIDENCE_IPC_CHANNELS,
  getProjectExampleUrl,
  type LocalSource,
} from '@evidence/desktop-contracts/ipc';
import {
  listEditorWindows,
  openOrFocusDashboardWindow,
  type openEditorWindow,
} from './windows';
import type { WorkspaceWindows } from './workspaceWindows';
import type {
  CreateProjectDialogResult,
  CreateProjectInput,
  ProjectSourceHandoff,
  ReloadProjectInput,
  StartDraftInput,
  SaveDraftInput,
  SaveDraftResult,
} from '@evidence/desktop-contracts/projects';
import { type ProjectCatalog } from '@evidence/desktop-native/projects';

import type { createAppPreferences } from './appPreferences';
import { localSources } from './localSources';
import { discussionReceiptSchema, localDiscussions } from './localDiscussions';
import { sourceLimitError } from '../businessSource';
import { intakeClue } from '../businessIntake';

function resolveSuggestedPath(baseDir: string, name: string) {
  const slug =
    Array.from(
      name
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-|-$/g, ''),
    )
      .slice(0, 48)
      .join('')
      .replace(/-$/, '') || 'project';
  const safeName = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(slug)
    ? 'project-' + slug
    : slug;
  for (let suffix = 1; ; suffix++) {
    const rootPath = path.join(
      baseDir,
      safeName + (suffix === 1 ? '' : '-' + suffix),
    );
    try {
      lstatSync(rootPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { rootPath, baseDir };
      throw error;
    }
  }
}

function isAbsolutePath(value: unknown): value is string {
  return (
    typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0')
  );
}

export interface ProjectIpcOptions {
  userData: string;
  projectCatalog: ProjectCatalog;
  preferences: Pick<ReturnType<typeof createAppPreferences>, 'get'>;
  closeDashboardFor?: (sender: WebContents) => void;
  openEditorWindow: (...args: Parameters<typeof openEditorWindow>) => unknown;
  ownsProject?: (sender: WebContents, rootPath: string) => boolean;
  takeInitialPrompt?: (sender: WebContents) => ProjectSourceHandoff | undefined;
  projects: WorkspaceWindows;
  isDashboard: (sender: WebContents) => boolean;
  workspaceParent?: string;
}
export function registerProjectIpc({
  userData,
  projects,
  projectCatalog,
  preferences,
  closeDashboardFor,
  openEditorWindow,
  ownsProject = () => false,
  takeInitialPrompt,
  isDashboard,
  workspaceParent,
}: ProjectIpcOptions) {
  const sources = localSources(userData);
  const discussions = localDiscussions(userData);
  const opened = new WeakMap<
    WebContents,
    { rootPath: string; modelId: string }
  >();
  const draftsSaving = new Set<string>();
  const handedOff = new Set<string>();

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.discussion,
    async ({ sender, senderFrame }, root: string, input: unknown) => {
      const workspace = opened.get(sender);
      if (
        !senderFrame ||
        senderFrame !== sender.mainFrame ||
        !workspace ||
        root !== workspace.rootPath ||
        !ownsProject(sender, root)
      )
        throw Error('当前窗口不能访问这份讨论记录。');
      if (handedOff.has(root) || draftsSaving.has(root))
        throw Error('草稿正在移交或已保存，请在正式项目中继续。');
      if (
        input &&
        typeof input === 'object' &&
        'kind' in input &&
        input.kind === 'associate'
      ) {
        const receipt = discussionReceiptSchema.parse(
          'result' in input ? input.result : undefined,
        );
        if (
          !(await projects.verifyDiscussionReceipt(sender, root, receipt)) ||
          opened.get(sender) !== workspace ||
          handedOff.has(root) ||
          draftsSaving.has(root)
        )
          throw Error('当前保存版本与讨论关联回执不一致。');
      }
      const result = discussions.process(root, workspace.modelId, input);
      if (
        input &&
        typeof input === 'object' &&
        'kind' in input &&
        ((input.kind !== 'read' && input.kind !== 'export' && !result.stale) ||
          result.migrated)
      ) {
        for (const { webContents } of listEditorWindows())
          if (webContents !== sender && ownsProject(webContents, root))
            webContents.send(EVIDENCE_IPC_CHANNELS.discussionChanged);
      }
      return result;
    },
  );
  function checkSourceOwner(sender: WebContents, root: string | null) {
    if (
      sender.isDestroyed() ||
      !(root === null
        ? isDashboard(sender)
        : isAbsolutePath(root) && ownsProject(sender, root))
    )
      throw new Error('当前窗口不能访问这份原文。');
  }
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.readSource,
    ({ sender }, root: string | null) => {
      checkSourceOwner(sender, root);
      return sources.read(root);
    },
  );
  function notifyOtherEditors(
    sender: WebContents,
    root: string,
    source: LocalSource,
  ) {
    for (const { webContents } of listEditorWindows()) {
      if (webContents !== sender && ownsProject(webContents, root))
        webContents.send(EVIDENCE_IPC_CHANNELS.sourceChanged, source);
    }
  }
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.writeSource,
    ({ sender }, root: string | null, change) => {
      checkSourceOwner(sender, root);
      const result = sources.write(root, change);
      if (result === true && root !== null)
        notifyOtherEditors(sender, root, {
          text: change.text,
          version: change.version,
        });
      return result;
    },
  );
  const chosen = new WeakMap<WebContents, string>();
  const destination = new WeakMap<WebContents, string>();
  function granted(root: string) {
    if (!workspaceParent || !path.isAbsolute(workspaceParent)) return false;
    try {
      return path.dirname(realpathSync(root)) === realpathSync(workspaceParent);
    } catch {
      return false;
    }
  }
  async function authorized(sender: WebContents, root: string) {
    if (!isAbsolutePath(root) || sender.isDestroyed()) return false;
    if (ownsProject(sender, root)) return true;
    if (
      !isDashboard(sender) &&
      !listEditorWindows().some(
        (w) => w.webContents === sender && !w.isDestroyed(),
      )
    )
      return false;
    if (granted(root)) return true;
    if (!isDashboard(sender)) return false;
    return (
      chosen.get(sender) === root ||
      (await projectCatalog.listRecent()).some(
        (item) => item.rootPath === root && item.exists !== false,
      )
    );
  }
  ipcMain.on(
    EVIDENCE_IPC_CHANNELS.droppedDirectory,
    ({ sender }, root: unknown) => {
      if (isDashboard(sender) && isAbsolutePath(root)) chosen.set(sender, root);
    },
  );
  ipcMain.handle(EVIDENCE_IPC_CHANNELS.showOpenDialog, async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: '选择包含 .evidence/model 的项目目录',
      buttonLabel: '打开本地项目',
      properties: ['openDirectory'],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    const rootPath = result.filePaths[0];

    if (result.canceled || rootPath === undefined) {
      return { success: false, canceled: true } as const;
    }

    chosen.set(event.sender, rootPath);
    return { success: true, rootPath } as const;
  });

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.showCreateDialog,
    async (event): Promise<CreateProjectDialogResult> => {
      const parent = BrowserWindow.fromWebContents(event.sender);
      const options: OpenDialogOptions = {
        title: '选择新项目的保存位置',
        buttonLabel: '选择此目录',
        properties: ['openDirectory', 'createDirectory'],
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      const targetPath = result.filePaths[0];

      if (result.canceled || targetPath === undefined) {
        return { success: false, canceled: true };
      }

      destination.set(event.sender, targetPath);
      return { success: true, targetPath };
    },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.create,
    async ({ sender }, input: CreateProjectInput) =>
      isDashboard(sender) &&
      isAbsolutePath(input?.targetPath) &&
      typeof input.name === 'string' &&
      (granted(input.targetPath) ||
        destination.get(sender) === input.targetPath ||
        (input.createDirectory === true &&
          input.targetPath ===
            resolveSuggestedPath(
              (await preferences.get()).defaultProjectsDir,
              input.name,
            ).rootPath))
        ? projects.create(input)
        : { success: false, error: '项目路径无效。' },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.startDraft,
    async ({ sender }, input: StartDraftInput) => {
      if (
        !isDashboard(sender) ||
        !input ||
        typeof input.name !== 'string' ||
        !input.name.trim() ||
        typeof input.initialPrompt !== 'string' ||
        !input.initialPrompt.trim() ||
        !['bring', 'discuss', 'draft'].includes(input.intakeAction)
      )
        return { success: false, error: '缺少有效的业务原文。' } as const;
      const { name, initialPrompt, intakeAction } = input;
      const error = sourceLimitError(initialPrompt);
      if (error) return { success: false, error } as const;
      const result = await projects.create({ name });
      if (!result.success) return result;
      try {
        const { rootPath, modelId } = result.project;
        const origin = input.source?.origin;
        const name = input.source?.material?.name;
        const provenance =
          origin === 'example'
            ? { origin }
            : typeof name === 'string'
              ? { origin: 'material' as const, material: { name } }
              : undefined;
        sources.seed(rootPath, initialPrompt, provenance);
        if (intakeAction !== 'bring') {
          discussions.process(rootPath, modelId, {
            kind: 'retain',
            base: 0,
            clue: intakeClue(
              initialPrompt,
              provenance?.origin,
              provenance?.material,
            ),
          });
        }
        await openEditorWindow(result.project.rootPath, {
          handoff: { initialPrompt, intakeAction },
        });
        sources.clear(null, initialPrompt);
        if (
          (await preferences.get().catch(() => undefined))
            ?.closeDashboardOnOpen !== false
        )
          closeDashboardFor?.(sender);
        return result;
      } catch (error) {
        return {
          success: false,
          error:
            error instanceof Error ? error.message : '无法打开草稿工作区。',
        } as const;
      }
    },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.saveDraft,
    async ({ sender }, input: SaveDraftInput): Promise<SaveDraftResult> => {
      if (
        !input ||
        !isAbsolutePath(input.rootPath) ||
        !projectCatalog.isDraft(input.rootPath) ||
        handedOff.has(input.rootPath) ||
        !ownsProject(sender, input.rootPath)
      )
        return { success: false, error: '当前窗口没有可保存的草稿。' };
      const { rootPath, persistenceId } = input;
      if (draftsSaving.has(rootPath))
        return { success: false, error: '草稿正在保存。' };
      draftsSaving.add(rootPath);
      const parent = BrowserWindow.fromWebContents(sender);
      try {
        const options: OpenDialogOptions = {
          title: '保存草稿到本地项目',
          buttonLabel: '保存到此目录',
          properties: ['openDirectory', 'createDirectory'],
        };
        const destination = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options);
        const target = destination.filePaths[0];
        if (destination.canceled || !target)
          return { success: false, canceled: true };
        const flushed = await projects.flush(sender, persistenceId);
        if (!flushed.success) return flushed;
        const { project: saved } = await projects.saveDraft(
          sender,
          persistenceId,
          target,
        );

        try {
          const { text, provenance } = sources.read(rootPath);
          sources.seed(saved.rootPath, text, provenance);
          await openEditorWindow(saved.rootPath);
          discussions.transfer(rootPath, saved.rootPath, saved.modelId);
          handedOff.add(rootPath);

          for (const { webContents } of listEditorWindows())
            if (ownsProject(webContents, saved.rootPath))
              webContents.send(EVIDENCE_IPC_CHANNELS.discussionChanged);
          const cleared = sources.clear(rootPath, text);
          if (cleared) notifyOtherEditors(sender, rootPath, cleared);
          await projectCatalog.removeRecent(rootPath);
          if (parent && !parent.isDestroyed()) parent.close();
          return { success: true, rootPath: saved.rootPath };
        } catch (error) {
          return {
            success: true,
            rootPath: saved.rootPath,
            openError:
              (error instanceof Error ? error.message : '无法打开本地项目。') +
              (handedOff.has(rootPath)
                ? ''
                : ' 讨论仍在草稿中；请另选目录重试移交。'),
          };
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '无法保存草稿。',
        };
      } finally {
        draftsSaving.delete(rootPath);
      }
    },
  );

  ipcMain.handle(EVIDENCE_IPC_CHANNELS.templates, async () => {
    try {
      return {
        success: true,
        templates: projectCatalog.listTemplates(),
      } as const;
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '无法读取新建模板。',
      } as const;
    }
  });

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.openExample,
    async ({ sender, senderFrame }, archetypeId: unknown) => {
      if (
        sender.isDestroyed() ||
        !isDashboard(sender) ||
        !senderFrame ||
        senderFrame !== sender.mainFrame ||
        senderFrame.url !==
          new URL(
            '#/dashboard',
            MAIN_WINDOW_VITE_DEV_SERVER_URL || 'evidence://app/index.html',
          ).href
      ) {
        throw new Error('仅可从工作台打开参考案例。');
      }
      const url =
        typeof archetypeId === 'string'
          ? getProjectExampleUrl(archetypeId)
          : undefined;
      if (!url) throw new Error('没有可打开的参考案例。');
      await shell.openExternal(url);
    },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.open,
    async ({ sender }, root: string, reload?: ReloadProjectInput) => {
      if (!(await authorized(sender, root)))
        return { success: false, error: '项目路径无效。' };
      if (
        reload !== undefined &&
        (!ownsProject(sender, root) ||
          !reload ||
          typeof reload.persistenceId !== 'string' ||
          !reload.persistenceId ||
          typeof reload.sourceDigest !== 'string' ||
          !/^sha256:[0-9a-f]{64}$/.test(reload.sourceDigest))
      )
        return { success: false, error: '当前窗口无法重载此工作区。' };
      const result = await projects.open(sender, root, reload);
      if (result.success && ownsProject(sender, root))
        opened.set(sender, { rootPath: root, modelId: result.project.modelId });
      return !reload && result.success && 'persistenceId' in result
        ? { ...result, ...takeInitialPrompt?.(sender) }
        : result;
    },
  );
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.inspectDisk,
    async ({ sender }, root: string) => {
      if (
        !isAbsolutePath(root) ||
        sender.isDestroyed() ||
        !ownsProject(sender, root)
      )
        return { success: false, error: '当前窗口无法核对此工作区。' };
      return projects.inspectDisk(sender, root);
    },
  );
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.openDashboard,
    ({ sender, senderFrame }) => {
      if (
        !senderFrame ||
        senderFrame !== sender.mainFrame ||
        !listEditorWindows().some(
          (window) => !window.isDestroyed() && window.webContents === sender,
        )
      )
        throw Error('INVALID_WORKSPACE_HANDLE');
      openOrFocusDashboardWindow();
    },
  );
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.openSecondEditor,
    async ({ sender, senderFrame }, root: string) => {
      if (
        !isAbsolutePath(root) ||
        !senderFrame ||
        senderFrame !== sender.mainFrame ||
        !ownsProject(sender, root)
      )
        throw Error('INVALID_WORKSPACE_HANDLE');
      await openEditorWindow(root, { newWindow: true });
    },
  );
  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.openEditorWindow,
    async ({ sender }, rootPath: string) => {
      if (!(await authorized(sender, rootPath)))
        throw new Error('缺少项目路径。');
      await openEditorWindow(rootPath);
      if (
        closeDashboardFor &&
        (await preferences.get().catch(() => undefined))
          ?.closeDashboardOnOpen !== false
      ) {
        closeDashboardFor(sender);
      }
    },
  );

  ipcMain.handle(EVIDENCE_IPC_CHANNELS.recent, async () => {
    try {
      return {
        success: true,
        projects: await projectCatalog.listRecent(),
      } as const;
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '无法读取最近项目。',
      } as const;
    }
  });

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.projectsRemoveRecent,
    async (_event, rootPath: unknown) => {
      try {
        if (!isAbsolutePath(rootPath)) throw new Error('项目路径无效。');
        await projectCatalog.removeRecent(rootPath);
        return { success: true } as const;
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '无法移除最近项目。',
        } as const;
      }
    },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.projectsRevealInFinder,
    async ({ sender }, rootPath: unknown) => {
      if (!isAbsolutePath(rootPath)) throw new Error('项目路径无效。');
      const normalized = path.resolve(rootPath);
      const authorized =
        ownsProject(sender, normalized) ||
        (await projectCatalog.listRecent()).some(
          (project) =>
            project.rootPath === normalized && project.exists !== false,
        );
      if (!authorized) throw new Error('无法显示未打开或已失效的项目。');
      shell.showItemInFolder(normalized);
    },
  );

  ipcMain.handle(
    EVIDENCE_IPC_CHANNELS.projectsResolveDefaultPath,
    async (_event, name: unknown) => {
      if (typeof name !== 'string' || !name.trim())
        throw new Error('请填写项目名称。');
      const { defaultProjectsDir } = await preferences.get();
      return resolveSuggestedPath(defaultProjectsDir, name);
    },
  );
}
