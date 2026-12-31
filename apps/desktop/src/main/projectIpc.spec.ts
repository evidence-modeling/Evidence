import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { createWorkspaceWindows } from './workspaceWindows';
import { createCliSupervisor } from './cliSupervisor';
import { createWorkspace, readWorkspaceSnapshot } from '@evidence/runtime';
import { createEmptyDomainModel } from '@evidence/schema';
import {
  ModelingWorkbenchEventSchema,
  type ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import { runtimeChannels } from '../workspaceBridge';
import { writeModelDirectory } from '@evidence/model-io';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EVIDENCE_IPC_CHANNELS as channels,
  hasProjectExample,
} from '@evidence/desktop-contracts/ipc';
import type {
  CreateProjectResult,
  OpenProjectResult,
  InspectDiskResult,
} from '@evidence/desktop-contracts/projects';
import type { DiscussionResult } from '@evidence/desktop-contracts/discussions';
import { registerProjectIpc } from './projectIpc';
import { createAppPreferences } from './appPreferences';
import { createProjectCatalog } from '@evidence/desktop-native/projects';
import {
  closeDashboardFor,
  listEditorWindows,
  openEditorWindow,
  openOrFocusDashboardWindow,
  ownsEditorProject,
  takeEditorInitialPrompt,
} from './windows';

const starterModelsDirectory = path.resolve(
  import.meta.dirname,
  '../../starter-models',
);

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),

  fromWebContents: vi.fn(() => null as { isDestroyed(): boolean } | null),
  confirmClose: vi.fn(),
  reveal: vi.fn(),
  openExternal: vi.fn(async (_url: string) => undefined),
  pickDirectory: vi.fn(),
  quit: vi.fn(),
  appEvents: new Map<string, (event: { preventDefault: () => void }) => void>(),

  loadURL: vi.fn(async (_url: string) => undefined),
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    on: (
      event: string,
      callback: (event: { preventDefault: () => void }) => void,
    ) => mocks.appEvents.set(event, callback),
    quit: mocks.quit,
  },
  ipcMain: {
    on: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  BrowserWindow: class extends EventEmitter {
    static fromWebContents = mocks.fromWebContents;
    webContents = editor(3);
    loadURL = mocks.loadURL;
    isDestroyed = vi.fn(() => false);
    isMinimized = vi.fn(() => false);
    focus = vi.fn();
    close() {
      this.destroy();
    }
    destroy() {
      this.webContents.emit('destroyed');
      this.isDestroyed.mockReturnValue(true);
      this.emit('closed');
    }
  },
  dialog: {
    showOpenDialog: mocks.pickDirectory,
    showMessageBox: mocks.confirmClose,
  },
  shell: {
    showItemInFolder: mocks.reveal,
    openExternal: mocks.openExternal,
  },
}));
const hosts = new Set<ReturnType<typeof createCliSupervisor>>();
async function stopHosts() {
  for (const host of hosts) await host.shutdown();
  hosts.clear();
}
afterEach(stopHosts);
function connect(
  projectCatalog: ReturnType<typeof createProjectCatalog>,
  drafts: string,
  owner = (sender: WebContents, _root: string) => sender.id === 1,
) {
  const directory = path.resolve(
    import.meta.dirname,
    '../../../../dist/cli-host',
  );
  const supervisor = createCliSupervisor({
    directory,
    executable: process.execPath,
    drafts,
  });
  hosts.add(supervisor);
  return createWorkspaceWindows(supervisor, projectCatalog, owner);
}
const invoke = async <T = unknown>(
  channel: string,
  sender: object,
  ...args: unknown[]
) =>
  (await mocks.handlers.get(channel)!(
    {
      sender,
      senderFrame: 'mainFrame' in sender ? sender.mainFrame : undefined,
    },
    ...args,
  )) as T;

const editor = (id: number) =>
  Object.assign(new EventEmitter(), {
    id,
    mainFrame: {},
    send: vi.fn(),
    isDestroyed: vi.fn(() => false),
  });

it('confirms facts then saves only after a separate current proposal approved in the owning window', async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'workbench-approval-')),
  );
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile: path.join(root, 'recents.json'),
  });
  const projects = connect(projectCatalog, root, () => true);
  const first = editor(1),
    second = editor(2);
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
  });
  const late = Promise.withResolvers<{ response: number }>();
  mocks.fromWebContents.mockReturnValue(parent);
  mocks.confirmClose
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue({ response: 1 });
  const initial = createEmptyDomainModel({ name: '审批测试' });
  const program = `const domain = Context("课程业务", {kind:"domain"})
const platform = Party("溪桥课堂", {domain:domain})
const editor = Person("小林", {domain:domain})
const c = Context("课程创作", {kind:"pre_contract"})
const role = Role(c,"约稿方",{kind:"party"})
Assign(platform,role)
Represent(editor,platform,role)`;
  try {
    await createWorkspace(root, initial, { githubWorkflows: false });
    registerProjectIpc({
      projects,
      projectCatalog,
      userData: root,
      preferences: createAppPreferences(root, root),
      isDashboard: () => false,
      ownsProject: () => true,
      openEditorWindow: vi.fn(),
    });
    const firstWindow = await invoke<OpenProjectResult>(
      channels.open,
      first,
      root,
    );
    if (!firstWindow.success) throw Error(firstWindow.error);
    const opened = await invoke<OpenProjectResult>(channels.open, second, root);
    if (!opened.success) throw Error(opened.error);
    const handle = opened.persistenceId;
    const call = (method: string, params: object) =>
      invoke(runtimeChannels.invoke, second, handle, method, params);
    const start = () => {
      const taskId = randomUUID();
      return call('modeling.start', {
        taskId,
        turnId: randomUUID(),
        version: 1,
        mode: 'W',
        action: { kind: 'eml', program, intent: 'apply' },
      }).then(() => taskId);
    };
    function events(taskId: string): ModelingWorkbenchEvent[] {
      return second.send.mock.calls.flatMap(([channel, notification]) =>
        channel === runtimeChannels.event &&
        notification.type === 'modeling' &&
        notification.taskId === taskId
          ? [ModelingWorkbenchEventSchema.parse(notification.data.event)]
          : [],
      );
    }
    async function card(taskId: string, facts: boolean) {
      return vi.waitFor(
        () => {
          const event = events(taskId).findLast(
            (item) =>
              item.kind === 'task.blocked' &&
              item.reason === 'approval' &&
              !!item.proposal?.facts === facts,
          );
          if (event?.kind !== 'task.blocked' || !event.proposal)
            throw Error('Awaiting approval');
          const { proposalRef, digest } = event.proposal;
          return { proposalRef, digest, approved: true };
        },
        { timeout: 5000 },
      );
    }
    const cancelled = await start();
    const fact = await card(cancelled, true);
    await expect(
      invoke(runtimeChannels.modelingDecision, first, handle, cancelled, fact),
    ).rejects.toThrow();
    mocks.fromWebContents.mockClear();
    const pending = invoke(
      runtimeChannels.modelingDecision,
      second,
      handle,
      cancelled,
      fact,
    );
    const denied = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(mocks.confirmClose).toHaveBeenCalledOnce());
    expect(mocks.fromWebContents).toHaveBeenCalledExactlyOnceWith(second);
    await call('modeling.cancel', { taskId: cancelled });
    late.resolve({ response: 1 });
    await denied;
    expect(await call('workspace.snapshot', {})).toMatchObject({ revision: 0 });

    const approved = await start();
    const facts = await card(approved, true);
    await expect(
      invoke(runtimeChannels.invoke, second, handle, 'modeling.decide', {
        taskId: approved,
        ...facts,
      }),
    ).rejects.toThrow();
    expect(
      await invoke(
        runtimeChannels.modelingDecision,
        second,
        handle,
        approved,
        facts,
      ),
    ).toBe(true);
    expect(await call('workspace.snapshot', {})).toMatchObject({ revision: 0 });
    const change = await card(approved, false);
    expect(change.digest).not.toBe(facts.digest);
    await expect(
      invoke(runtimeChannels.modelingDecision, second, handle, approved, facts),
    ).rejects.toThrow();
    expect(
      await invoke(
        runtimeChannels.modelingDecision,
        second,
        handle,
        approved,
        change,
      ),
    ).toBe(true);
    await vi.waitFor(
      () =>
        expect(events(approved)).toContainEqual(
          expect.objectContaining({ kind: 'task.finished', saved: true }),
        ),
      { timeout: 5000 },
    );
    await call('workspace.flush', {});
    const { document } = await readWorkspaceSnapshot(root);
    expect(
      document.relationships.find(({ kind }) => kind === 'plays_role')
        ?.representativeRefs,
    ).toEqual([document.entities.find(({ label }) => label === '小林')?.id]);
  } finally {
    late.resolve({ response: 0 });
    mocks.confirmClose.mockReset();
    mocks.fromWebContents.mockReset();
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
}, 25000);
it('distinguishes unreadable recent history from an empty list across IPC retries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dashboard-recents-'));
  const recentProjectsFile = path.join(root, 'recents.json');
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile,
  });
  registerProjectIpc({
    isDashboard: () => true,
    projects: connect(projectCatalog, root),
    projectCatalog,
    userData: root,
    preferences: createAppPreferences(root, root),
    openEditorWindow: vi.fn(),
  });
  const sender = editor(1);
  try {
    await writeFile(recentProjectsFile, '{');
    expect(await invoke(channels.recent, sender)).toEqual({
      success: false,
      error: '无法读取最近项目。',
    });
    await writeFile(recentProjectsFile, '[]');
    expect(await invoke(channels.recent, sender)).toEqual({
      success: true,
      projects: [],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('suggests safe unused paths and only reveals known projects', async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'dashboard-ipc-')),
  );
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile: path.join(root, 'recents.json'),
  });
  const preferences = createAppPreferences(root, root);
  const baseDir = path.join(root, 'custom');
  await preferences.update({ defaultProjectsDir: baseDir });
  const projects = connect(projectCatalog, root);
  registerProjectIpc({
    isDashboard: () => true,
    projects,
    projectCatalog,
    userData: root,
    preferences,
    openEditorWindow: vi.fn(),
  });
  const sender = editor(1);
  const targetPath = path.join(baseDir, '采购-计划');
  try {
    expect(
      await invoke(
        channels.projectsResolveDefaultPath,
        sender,
        '../采购 /计划',
      ),
    ).toEqual({ rootPath: targetPath, baseDir });
    await mkdir(baseDir);
    await writeFile(targetPath, 'existing file');
    const next = path.join(baseDir, '采购-计划-2');
    expect(
      await invoke(channels.projectsResolveDefaultPath, sender, '采购 计划'),
    ).toEqual({ rootPath: next, baseDir });
    expect(
      await invoke(channels.projectsResolveDefaultPath, sender, 'CON'),
    ).toEqual({ rootPath: path.join(baseDir, 'project-con'), baseDir });
    await expect(
      invoke(channels.projectsRevealInFinder, sender, root),
    ).rejects.toThrow();
    expect(
      await projects.create({
        targetPath: next,
        createDirectory: true,
        name: '采购计划',
      }),
    ).toMatchObject({ success: true });
    await invoke(channels.projectsRevealInFinder, sender, next);
    expect(mocks.reveal).toHaveBeenLastCalledWith(next);
    expect(await invoke(channels.projectsRemoveRecent, sender, next)).toEqual({
      success: true,
    });
    await expect(
      invoke(channels.projectsRevealInFinder, sender, next),
    ).rejects.toThrow();
  } finally {
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

it('opens only pinned reference examples from the dashboard main frame', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dashboard-examples-'));
  const dashboard = Object.assign(editor(1), {
    mainFrame: { url: 'evidence://app/index.html#/dashboard' },
  });
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile: path.join(root, 'recents.json'),
  });
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
  try {
    registerProjectIpc({
      isDashboard: (sender) => Object.is(sender, dashboard),
      projects: connect(projectCatalog, root),
      projectCatalog,
      userData: root,
      preferences: createAppPreferences(root, root),
      openEditorWindow: vi.fn(),
    });
    const openExample = async (
      archetypeId: unknown,
      sender: object = dashboard,
      senderFrame: object | null = dashboard.mainFrame,
    ) =>
      mocks.handlers.get(channels.openExample)!(
        { sender, senderFrame },
        archetypeId,
      );
    const expectedRepos = {
      'goods-procurement': 'commodity-rfp',
      'freight-transport': 'freight-dispatch',
      'insurance-settlement': 'insurance-claim',
      'iterative-delivery': 'sprint-delivery',
      'video-entitlement': 'video-vip-membership',
      'content-subscription': 'column-subscription',
      'goal-assessment': 'performance-agreement',
      'retail-order': 'multi-channel-retail',
      'venue-reservation': 'venue-booking-cancellation',
      'metered-billing': 'saas-usage-billing',
      'renovation-project': 'home-renovation',
      'laboratory-service': 'lab-testing-commission',
    };
    for (const [id, repo] of Object.entries(expectedRepos)) {
      expect(hasProjectExample(id)).toBe(true);
      await expect(openExample(id)).resolves.toBeUndefined();
      expect(mocks.openExternal).toHaveBeenLastCalledWith(
        expect.stringMatching(
          new RegExp(
            `^https://github\\.com/evidence-modeling/example-${repo}/tree/[a-f0-9]{40}$`,
          ),
        ),
      );
    }

    expect(hasProjectExample('future-archetype')).toBe(false);
    for (const input of [
      'future-archetype',
      'commodity-rfp',
      'https://github.com/evidence-modeling/example-commodity-rfp',
      '__proto__',
      'constructor',
      ['goods-procurement'],
    ]) {
      await expect(openExample(input)).rejects.toThrow('没有可打开的参考案例');
    }
    await expect(openExample('goods-procurement', editor(2))).rejects.toThrow(
      '仅可从工作台打开参考案例',
    );
    await expect(
      openExample('goods-procurement', dashboard, {
        ...dashboard.mainFrame,
      }),
    ).rejects.toThrow('仅可从工作台打开参考案例');
    await expect(
      openExample('goods-procurement', dashboard, null),
    ).rejects.toThrow('仅可从工作台打开参考案例');
    dashboard.mainFrame.url = 'https://example.com/#/dashboard';
    await expect(openExample('goods-procurement')).rejects.toThrow(
      '仅可从工作台打开参考案例',
    );
    expect(mocks.openExternal).toHaveBeenCalledTimes(
      Object.keys(expectedRepos).length,
    );
  } finally {
    mocks.openExternal.mockClear();
    vi.unstubAllGlobals();
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps a singleton dashboard and closes only the sending dashboard after a successful open', async () => {
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
  const root = await mkdtemp(path.join(tmpdir(), 'dashboard-close-'));
  const dashboard = openOrFocusDashboardWindow();
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile: path.join(root, 'recents.json'),
  });
  const preferences = createAppPreferences(root, root);
  const open = vi.fn(async () => undefined);
  registerProjectIpc({
    isDashboard: () => true,

    projects: connect(projectCatalog, root),
    projectCatalog,
    userData: root,
    preferences,
    closeDashboardFor,
    openEditorWindow: open,
  });
  try {
    expect(openOrFocusDashboardWindow()).toBe(dashboard);
    await expect(
      invoke(channels.openEditorWindow, dashboard.webContents, root),
    ).rejects.toThrow('项目路径');
    await invoke(channels.droppedDirectory, dashboard.webContents, root);
    open.mockRejectedValueOnce(new Error('failed to open'));
    await expect(
      invoke(channels.openEditorWindow, dashboard.webContents, root),
    ).rejects.toThrow('failed to open');
    expect(dashboard.isDestroyed()).toBe(false);
    await expect(
      invoke(channels.openEditorWindow, editor(5), root),
    ).rejects.toThrow('项目路径');
    expect(dashboard.isDestroyed()).toBe(false);
    await preferences.update({ closeDashboardOnOpen: false });
    await invoke(channels.openEditorWindow, dashboard.webContents, root);
    expect(dashboard.isDestroyed()).toBe(false);
    await preferences.update({ closeDashboardOnOpen: true });
    await invoke(channels.openEditorWindow, dashboard.webContents, root);
    expect(dashboard.isDestroyed()).toBe(true);
    const failedEditor = await openEditorWindow(root);
    try {
      await expect(invoke(channels.openDashboard, editor(5))).rejects.toThrow(
        'INVALID_WORKSPACE_HANDLE',
      );
      const loads = mocks.loadURL.mock.calls.length;
      await invoke(channels.openDashboard, failedEditor.webContents);
      expect(mocks.loadURL).toHaveBeenLastCalledWith(
        expect.stringContaining('#/dashboard'),
      );
      await invoke(channels.openDashboard, failedEditor.webContents);
      expect(mocks.loadURL).toHaveBeenCalledTimes(loads + 1);
    } finally {
      failedEditor.destroy();
      openOrFocusDashboardWindow().destroy();
    }
  } finally {
    if (!dashboard.isDestroyed()) dashboard.destroy();
    vi.unstubAllGlobals();
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

describe('project persistence IPC', () => {
  it('hands the original text to the owning editor once without placing it in the URL or model', async () => {
    vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), 'imported-project-')),
    );
    const dashboard = editor(1);
    const source = '客户提交开通申请。\n服务商出具开通确认函。';
    const input = {
      name: 'Procurement',
      initialPrompt: source,
      intakeAction: 'bring',
    };
    try {
      const projectCatalog = createProjectCatalog({
        draftDirectory: root,
        starterModelsDirectory,
        recentProjectsFile: path.join(root, 'recents.json'),
      });
      const projects = connect(projectCatalog, root, ownsEditorProject);
      registerProjectIpc({
        isDashboard: (sender) => Object.is(sender, dashboard),
        projects,
        projectCatalog,
        userData: root,
        preferences: createAppPreferences(root, root),
        openEditorWindow,
        ownsProject: ownsEditorProject,
        takeInitialPrompt: takeEditorInitialPrompt,
      });
      expect(await invoke(channels.startDraft, editor(2), input)).toMatchObject(
        {
          success: false,
        },
      );
      expect(
        await invoke(channels.startDraft, dashboard, {
          ...input,
          initialPrompt: '  ',
        }),
      ).toMatchObject({ success: false });
      expect(
        await invoke(channels.startDraft, dashboard, {
          ...input,
          initialPrompt: ` ${'甲'.repeat(65537)} `,
        }),
      ).toMatchObject({
        success: false,
        error: expect.stringContaining('65,537'),
      });
      expect(await projectCatalog.listRecent()).toEqual([]);
      await invoke(channels.writeSource, dashboard, null, {
        base: '',
        version: randomUUID(),
        text: source,
      });
      mocks.loadURL.mockRejectedValueOnce(new Error('renderer unavailable'));
      expect(await invoke(channels.startDraft, dashboard, input)).toEqual({
        success: false,
        error: 'renderer unavailable',
      });
      expect(listEditorWindows()).toHaveLength(0);
      expect(await invoke(channels.readSource, dashboard, null)).toMatchObject({
        text: source,
      });
      const started = await invoke<CreateProjectResult>(
        channels.startDraft,
        dashboard,
        input,
      );
      if (!started.success) throw Error(started.error);
      const draftRoot = started.project.rootPath;
      expect(mocks.loadURL).toHaveBeenLastCalledWith(
        `evidence://app/index.html#/editor?rootPath=${encodeURIComponent(draftRoot)}`,
      );
      expect(
        await invoke(channels.open, dashboard, draftRoot),
      ).not.toHaveProperty('initialPrompt');
      const [window] = listEditorWindows();
      if (!window) throw new Error('Expected the project editor to open');
      const contents = window.webContents;
      const opened = await invoke<OpenProjectResult>(
        channels.open,
        contents,
        draftRoot,
      );
      expect(opened).toMatchObject({
        success: true,
        initialPrompt: source,
        intakeAction: 'bring',
      });
      expect(JSON.stringify(opened.success && opened.document)).not.toContain(
        '开通确认函',
      );
      expect(await invoke(channels.readSource, dashboard, null)).toMatchObject({
        text: '',
      });
      await expect(
        invoke(channels.readSource, dashboard, draftRoot),
      ).rejects.toThrow('当前窗口不能访问');
      await expect(
        invoke(channels.writeSource, contents, null, {}),
      ).rejects.toThrow('当前窗口不能访问');
      if (!opened.success || !opened.persistenceId || !opened.sourceDigest)
        throw Error('Opening did not bind the editor');
      const reopened = await invoke(channels.open, contents, draftRoot);
      expect(reopened).toMatchObject({
        success: true,
        persistenceId: opened.persistenceId,
      });
      expect(reopened).not.toHaveProperty('initialPrompt');
      const reloaded = await invoke<OpenProjectResult>(
        channels.open,
        contents,
        draftRoot,
        {
          persistenceId: opened.persistenceId,
          sourceDigest: opened.sourceDigest,
        },
      );
      expect(reloaded).toMatchObject({ success: true });
      expect(reloaded).not.toHaveProperty('initialPrompt');
      expect(reloaded).not.toHaveProperty(
        'persistenceId',
        opened.persistenceId,
      );
      window.destroy();
      const next = await openEditorWindow(draftRoot);
      const restored = await invoke<{ version: string; text: string }>(
        channels.readSource,
        next.webContents,
        draftRoot,
      );
      expect(restored.text).toBe(source);
      expect(takeEditorInitialPrompt(next.webContents)).toBeUndefined();
      const second = await openEditorWindow(draftRoot, { newWindow: true });
      const clear = { base: restored.version, version: randomUUID(), text: '' };
      expect(
        await invoke(channels.writeSource, next.webContents, draftRoot, clear),
      ).toBe(true);
      expect(second.webContents.send).toHaveBeenCalledWith(
        channels.sourceChanged,
        { version: clear.version, text: '' },
      );
      expect(
        await invoke(channels.writeSource, second.webContents, draftRoot, {
          ...restored,
          base: restored.version,
          version: randomUUID(),
        }),
      ).toEqual({ version: clear.version, text: '' });
      expect(
        await invoke(channels.readSource, second.webContents, draftRoot),
      ).toMatchObject({ text: '' });
      expect(await projects.drain()).toBe(true);
    } finally {
      listEditorWindows().forEach((window) => window.destroy());
      vi.unstubAllGlobals();
      await stopHosts();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists an unfinished CEL expression, ignores its own watcher event, and never overwrites an external edit', async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), 'live-project-')),
    );
    const sender = editor(1);
    const other = editor(2);
    try {
      const projectCatalog = createProjectCatalog({
        starterModelsDirectory,
        recentProjectsFile: path.join(root, 'recents.json'),
      });
      const projects = connect(projectCatalog, root);
      const created = await projects.create({
        targetPath: root,
        name: 'Editable project',
        templateId: 'procurement',
      });
      if (!created.success) throw new Error(created.error);
      const draft = structuredClone(created.document);
      draft.rules[0]!.expression = 'true && (';
      await writeModelDirectory(created.project.modelDirectory, draft);
      registerProjectIpc({
        isDashboard: (s) => s.id === other.id,
        projects,
        projectCatalog,
        userData: root,
        preferences: createAppPreferences(root, root),
        openEditorWindow: vi.fn(),
        ownsProject: (contents, project) =>
          contents.id === sender.id && project === root,
      });
      const opened = await invoke<OpenProjectResult>(
        channels.open,
        sender,
        root,
      );
      if (!opened.success) throw new Error(opened.error);
      const { persistenceId } = opened;
      if (!persistenceId) throw Error('Opening did not bind the editor');
      const input = {
        expectedRevision: 0,
        operationId: 'edit',
        operator: 'update_model_manifest',
        input: { name: 'Editable project 2' },
      };
      const change = (who: object) =>
        invoke(
          runtimeChannels.invoke,
          who,
          persistenceId,
          'model.apply',
          input,
        );
      for (const channel of [
        'evidence:agent:prompt',
        'evidence:agent:commit-mcp-patch',
        'evidence:project:flush-persistence',
        'evidence:project:read-artifact-status',
        'evidence:sensor:trigger',
      ])
        expect(mocks.handlers.has(channel)).toBe(false);
      await expect(
        invoke(
          runtimeChannels.invoke,
          sender,
          persistenceId,
          'workspace.create',
          { root },
        ),
      ).rejects.toThrow('INVALID_WORKSPACE_METHOD');
      await expect(
        invoke(channels.open, sender, path.dirname(root)),
      ).resolves.toMatchObject({ success: false, error: '项目路径无效。' });
      await expect(change(other)).rejects.toThrow('INVALID_WORKSPACE_HANDLE');
      await expect(change(sender)).resolves.toMatchObject({ revision: 1 });
      await expect(
        invoke(
          runtimeChannels.invoke,
          sender,
          persistenceId,
          'workspace.flush',
        ),
      ).resolves.toMatchObject({ revision: 1 });
      expect(await invoke(channels.open, other, root)).toMatchObject({
        success: true,
        document: {
          rules: expect.arrayContaining([
            expect.objectContaining({ expression: 'true && (' }),
          ]),
        },
      });
      expect(sender.send).not.toHaveBeenCalledWith(
        channels.persistenceStatus,
        expect.objectContaining({ kind: 'conflict' }),
      );
      const file = path.join(opened.project.modelDirectory, 'model.json');
      const external = (await readFile(file, 'utf8')).replace(
        'Editable project 2',
        'external title',
      );
      await writeFile(file, external);

      await vi.waitFor(() =>
        expect(sender.send).toHaveBeenCalledWith(
          channels.persistenceStatus,
          expect.objectContaining({
            persistenceId,
            kind: 'conflict',
            seq: expect.any(Number),
          }),
        ),
      );
      await expect(
        invoke(runtimeChannels.invoke, sender, persistenceId, 'model.apply', {
          ...input,
          operationId: 'stale',
          expectedRevision: 1,
        }),
      ).rejects.toThrow('SOURCE_CHANGED');
      await expect(
        invoke(
          runtimeChannels.invoke,
          sender,
          persistenceId,
          'workspace.flush',
        ),
      ).rejects.toThrow('SOURCE_CHANGED');
      expect(await readFile(file, 'utf8')).toBe(external);
      expect(other.send).not.toHaveBeenCalled();
      await expect(
        invoke(channels.inspectDisk, other, root),
      ).resolves.toMatchObject({ success: false });
      const inspected = await invoke<InspectDiskResult>(
        channels.inspectDisk,
        sender,
        root,
      );
      if (!inspected.success || !inspected.sourceDigest)
        throw Error('No disk version');
      expect(inspected).toMatchObject({
        document: { manifest: { name: 'external title' } },
      });
      expect(inspected).not.toHaveProperty('persistenceId');
      const reload = (sourceDigest: string, handle = persistenceId) =>
        invoke<OpenProjectResult>(channels.open, sender, root, {
          persistenceId: handle,
          sourceDigest,
        });
      await expect(
        reload(inspected.sourceDigest, 'previous-handle'),
      ).resolves.toEqual({
        success: false,
        error: 'INVALID_WORKSPACE_HANDLE',
      });
      await writeFile(
        file,
        external.replace('external title', 'newer disk title'),
      );
      await expect(reload(inspected.sourceDigest)).resolves.toEqual({
        success: false,
        error: 'WORKSPACE_DISK_CHANGED',
      });
      const snapshot = () =>
        invoke(
          runtimeChannels.invoke,
          sender,
          persistenceId,
          'workspace.snapshot',
        );
      await expect(snapshot()).resolves.toMatchObject({
        data: {
          revision: 1,
          document: { manifest: { name: 'Editable project 2' } },
        },
      });
      const fresh = await invoke<InspectDiskResult>(
        channels.inspectDisk,
        sender,
        root,
      );
      if (!fresh.success || !fresh.sourceDigest)
        throw Error('No fresh disk version');
      const reloaded = await reload(fresh.sourceDigest);
      expect(reloaded).toMatchObject({
        success: true,
        snapshot: {
          revision: 0,
          persistedRevision: 0,
          sourceDigest: fresh.sourceDigest,
        },
        document: { manifest: { name: 'newer disk title' } },
      });
      await expect(change(sender)).rejects.toThrow('INVALID_WORKSPACE_HANDLE');
      expect(await projects.drain()).toBe(true);
      expect(projects.hasPending()).toBe(false);
    } finally {
      sender.emit('destroyed');
      await stopHosts();
      await rm(root, { recursive: true, force: true });
    }
  });
});

it('verifies the disk after a shared writer leaves and ignores callbacks from the retired binding', async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'workspace-reload-')),
  );
  const sender = editor(10);
  const other = editor(11);
  try {
    const projectCatalog = createProjectCatalog({
      starterModelsDirectory,
      recentProjectsFile: path.join(root, 'recent.json'),
    });
    const owns = (_sender: WebContents, candidate: string) =>
      candidate === root;
    const projects = connect(projectCatalog, root, owns);
    const [supervisor] = hosts;
    if (!supervisor) throw Error('CLI supervisor missing');
    const attach = supervisor.attach;
    const attaching = vi.spyOn(supervisor, 'attach');
    await expect(
      projects.create({ targetPath: root, name: 'Shared model' }),
    ).resolves.toMatchObject({ success: true });
    registerProjectIpc({
      isDashboard: () => false,
      projects,
      projectCatalog,
      userData: root,
      preferences: createAppPreferences(root, root),
      openEditorWindow: vi.fn(),
      ownsProject: owns,
    });
    const first = await invoke<OpenProjectResult>(channels.open, sender, root);
    const second = await invoke<OpenProjectResult>(channels.open, other, root);
    if (
      !first.success ||
      !first.persistenceId ||
      !first.sourceDigest ||
      !second.success ||
      !second.persistenceId
    )
      throw Error('Editors did not open');
    const { persistenceId, sourceDigest } = first;
    const reload = (digest: string) =>
      invoke<OpenProjectResult>(channels.open, sender, root, {
        persistenceId,
        sourceDigest: digest,
      });
    await expect(reload(sourceDigest)).resolves.toEqual({
      success: false,
      error: 'WORKSPACE_RELOAD_IN_USE',
    });
    await expect(
      invoke(
        runtimeChannels.invoke,
        sender,
        persistenceId,
        'workspace.snapshot',
      ),
    ).resolves.toMatchObject({ sessionId: persistenceId });
    other.isDestroyed.mockReturnValue(true);
    other.emit('destroyed');
    await vi.waitFor(() =>
      expect(supervisor.connected(second.persistenceId!)).toBe(false),
    );

    const file = path.join(first.project.modelDirectory, 'model.json');
    const modified = (await readFile(file, 'utf8')).replace(
      'Shared model',
      'Version replaced on disk',
    );
    attaching.mockImplementationOnce(async (...args) => {
      await writeFile(file, modified);
      return attach(...args);
    });
    await expect(reload(sourceDigest)).resolves.toEqual({
      success: false,
      error: 'WORKSPACE_RELOAD_RESULT_UNKNOWN',
    });
    expect(sender.send).toHaveBeenCalledWith(runtimeChannels.event, {
      type: 'disconnected',
      sessionId: persistenceId,
    });
    await expect(
      invoke(
        runtimeChannels.invoke,
        sender,
        persistenceId,
        'workspace.snapshot',
      ),
    ).rejects.toThrow('CLI_DISCONNECTED_RESULT_UNKNOWN');
    const disk = await invoke<InspectDiskResult>(
      channels.inspectDisk,
      sender,
      root,
    );
    if (!disk.success || !disk.sourceDigest) throw Error('No disk version');
    expect(disk.document.manifest.name).toBe('Version replaced on disk');
    const reloaded = await reload(disk.sourceDigest);
    expect(reloaded).toMatchObject({
      success: true,
      snapshot: { sourceDigest: disk.sourceDigest },
    });
    expect(reloaded).not.toHaveProperty('persistenceId', persistenceId);
    const originalNotify = attaching.mock.calls[0]![2];
    sender.send.mockClear();
    originalNotify({ type: 'disconnected', sessionId: persistenceId });
    originalNotify({
      sessionId: persistenceId,
      seq: 99,
      revision: 99,
      type: 'persistence',
      data: { status: { kind: 'failed' } },
    });
    expect(sender.send).not.toHaveBeenCalled();
    await expect(projects.drain()).resolves.toBe(true);
  } finally {
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the conflicted draft when copy is canceled and saves it separately on confirmation', async () => {
  const base = await realpath(
    await mkdtemp(path.join(tmpdir(), 'editor-copy-')),
  );
  const root = path.join(base, 'project');
  const copy = path.join(base, 'copy');
  const sender = editor(1);
  mocks.confirmClose.mockReset();
  try {
    await mkdir(root);
    await mkdir(copy);
    const projectCatalog = createProjectCatalog({
      starterModelsDirectory,
      recentProjectsFile: path.join(base, 'recent.json'),
    });
    const projects = connect(projectCatalog, base);
    const created = await projects.create({
      targetPath: root,
      name: 'Canvas title',
    });
    if (!created.success) throw Error(created.error);
    registerProjectIpc({
      isDashboard: () => false,
      projects,
      projectCatalog,
      userData: base,
      preferences: createAppPreferences(base, base),
      openEditorWindow: vi.fn(),
      ownsProject: (contents, candidate) =>
        contents.id === sender.id && candidate === root,
    });
    const opened = await invoke<OpenProjectResult>(channels.open, sender, root);
    if (!opened.success || !opened.persistenceId)
      throw Error('Missing workspace');
    const file = path.join(created.project.modelDirectory, 'model.json');
    const external = (await readFile(file, 'utf8')).replace(
      'Canvas title',
      'External title',
    );
    await invoke(
      runtimeChannels.invoke,
      sender,
      opened.persistenceId,
      'model.apply',
      {
        expectedRevision: 0,
        operationId: 'unsaved-title',
        operator: 'update_model_manifest',
        input: { name: 'Unsaved draft' },
      },
    );
    await writeFile(file, external);
    mocks.confirmClose.mockResolvedValueOnce({ response: 1 });
    mocks.pickDirectory.mockResolvedValueOnce({
      canceled: true,
      filePaths: [],
    });
    expect(await projects.drain()).toBe(false);
    expect(mocks.confirmClose).toHaveBeenCalledWith(
      expect.objectContaining({
        buttons: ['返回编辑器', '另存副本', '放弃并关闭'],
      }),
    );
    expect(projects.hasPending()).toBe(true);
    mocks.confirmClose
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValueOnce({ response: 0 });
    mocks.pickDirectory.mockResolvedValueOnce({
      canceled: false,
      filePaths: [root],
    });
    expect(await projects.drain()).toBe(false);
    expect(mocks.confirmClose).toHaveBeenLastCalledWith(
      expect.objectContaining({
        buttons: ['返回编辑器', '另存副本', '放弃并关闭'],
        detail: expect.stringContaining('另存副本失败'),
      }),
    );
    mocks.confirmClose.mockResolvedValueOnce({ response: 1 });
    mocks.pickDirectory.mockResolvedValueOnce({
      canceled: false,
      filePaths: [copy],
    });
    expect(await projects.drain()).toBe(true);
    expect(await readFile(file, 'utf8')).toBe(external);
    expect(
      JSON.parse(
        await readFile(path.join(copy, path.relative(root, file)), 'utf8'),
      ).name,
    ).toBe('Unsaved draft');
    expect(projects.hasPending()).toBe(false);
  } finally {
    mocks.confirmClose.mockReset();
    mocks.pickDirectory.mockReset();
    await stopHosts();
    await rm(base, { recursive: true, force: true });
  }
});

it('keeps a disconnected editor on canceled quit and requires explicit discard to quit', async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'workspace-disconnect-')),
  );
  const sender = editor(1);
  mocks.confirmClose.mockReset();
  mocks.quit.mockClear();
  try {
    const projectCatalog = createProjectCatalog({
      starterModelsDirectory,
      recentProjectsFile: path.join(root, 'recent.json'),
    });
    const projects = connect(projectCatalog, root);
    const [supervisor] = hosts;
    if (!supervisor) throw Error('CLI supervisor missing');
    await expect(
      projects.create({ targetPath: root, name: 'Saved model' }),
    ).resolves.toMatchObject({ success: true });
    registerProjectIpc({
      isDashboard: () => false,
      projects,
      projectCatalog,
      userData: root,
      preferences: createAppPreferences(root, root),
      openEditorWindow: vi.fn(),
      ownsProject: () => true,
    });
    const opened = await invoke<OpenProjectResult>(channels.open, sender, root);
    if (!opened.success || !opened.persistenceId)
      throw Error('Editor did not open');
    const host = await supervisor.start();
    if (!host.pid) throw Error('No CLI PID');
    const reload = vi.fn();
    const reloadIgnoringCache = vi.fn();
    const contents = Object.assign(sender, {
      reload,
      reloadIgnoringCache,
    }) as unknown as WebContents;
    projects.reloadWindow(contents, false);
    expect(reload).toHaveBeenCalledOnce();
    process.kill(host.pid, 'SIGKILL');
    await host.exit;
    expect(sender.send).toHaveBeenCalledWith(runtimeChannels.event, {
      type: 'disconnected',
      sessionId: opened.persistenceId,
    });
    projects.reloadWindow(contents, false);
    projects.reloadWindow(contents, true);
    expect(reload).toHaveBeenCalledOnce();
    expect(reloadIgnoringCache).not.toHaveBeenCalled();
    const overrideUnload = vi.fn();
    sender.emit('will-prevent-unload', { preventDefault: overrideUnload });
    expect(overrideUnload).not.toHaveBeenCalled();
    const rotation = Promise.withResolvers<void>();
    const finalize = vi.fn(() => rotation.promise);
    projects.registerQuit(finalize);
    const beforeQuit = mocks.appEvents.get('before-quit')!;
    const preventDefault = vi.fn();
    mocks.confirmClose.mockResolvedValueOnce({ response: 0 });
    beforeQuit({ preventDefault });
    beforeQuit({ preventDefault });
    await vi.waitFor(() => expect(mocks.confirmClose).toHaveBeenCalledOnce());
    expect(mocks.confirmClose).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('写入结果未知'),
        buttons: ['返回编辑器', '放弃并关闭'],
      }),
    );
    expect(mocks.quit).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
    expect(projects.hasPending()).toBe(true);
    await expect(
      invoke(channels.inspectDisk, sender, root),
    ).resolves.toMatchObject({
      success: true,
      document: { manifest: { name: 'Saved model' } },
      sourceDigest: opened.sourceDigest,
    });
    mocks.confirmClose.mockResolvedValueOnce({ response: 1 });
    beforeQuit({ preventDefault });
    await vi.waitFor(() => expect(finalize).toHaveBeenCalledOnce());
    expect(mocks.quit).not.toHaveBeenCalled();
    rotation.resolve();
    await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledOnce());
    expect(projects.hasPending()).toBe(false);
    sender.emit('will-prevent-unload', { preventDefault: overrideUnload });
    expect(overrideUnload).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledTimes(3);
    beforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(3);
  } finally {
    mocks.confirmClose.mockReset();
    mocks.appEvents.clear();
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

it('starts a draft with source text and saves persisted changes into an existing repository directory', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'draft-ipc-')));
  try {
    const draftDirectory = path.join(root, 'drafts');
    const target = path.join(root, 'repository');
    const firstAttempt = path.join(root, 'first-attempt');
    await mkdir(firstAttempt);
    await mkdir(target);
    await writeFile(path.join(target, 'README.md'), 'existing file');
    const projectCatalog = createProjectCatalog({
      draftDirectory,
      starterModelsDirectory,
      recentProjectsFile: path.join(root, 'recents.json'),
    });
    const open = vi.fn(async () => undefined);
    const draftEditor = editor(19);
    const projects = connect(
      projectCatalog,
      draftDirectory,
      (sender) => sender.id === draftEditor.id,
    );
    registerProjectIpc({
      isDashboard: () => true,
      projects,
      projectCatalog,
      userData: root,
      preferences: createAppPreferences(root, root),
      openEditorWindow: open,
      ownsProject: (sender) => sender.id === draftEditor.id,
    });
    const started = await invoke<CreateProjectResult>(
      channels.startDraft,
      editor(18),
      {
        name: '维修业务',
        initialPrompt: '修好后交付客户。',
        intakeAction: 'draft',
      },
    );
    if (!started.success) throw new Error(started.error);
    const draftRoot = started.project.rootPath;
    expect(started.project.draft).toBe(true);
    expect(path.dirname(draftRoot)).toBe(draftDirectory);
    expect(open).toHaveBeenCalledWith(draftRoot, {
      handoff: { initialPrompt: '修好后交付客户。', intakeAction: 'draft' },
    });
    expect(mocks.pickDirectory).not.toHaveBeenCalled();
    const loaded = await invoke<OpenProjectResult>(
      channels.open,
      draftEditor,
      draftRoot,
    );
    if (!loaded.success) throw new Error(loaded.error);
    const read = (root: string) =>
      invoke<DiscussionResult>(channels.discussion, draftEditor, root, {
        kind: 'read',
      });
    const before = await read(draftRoot);
    expect(before.snapshot.clues[0]?.quote).toBe('修好后交付客户。');
    expect(before.snapshot.selected).toBe(before.snapshot.clues[0]?.id);
    const { persistenceId, document } = loaded;
    const updated = {
      ...document,
      manifest: { ...document.manifest, name: '已审阅的维修业务' },
    };
    await invoke(
      runtimeChannels.invoke,
      draftEditor,
      persistenceId,
      'model.apply',
      {
        expectedRevision: 0,
        operationId: 'edit',
        operator: 'update_model_manifest',
        input: { name: updated.manifest.name },
      },
    );
    mocks.pickDirectory.mockResolvedValueOnce({
      canceled: false,
      filePaths: [firstAttempt],
    });
    open.mockRejectedValueOnce(Error('窗口未能打开'));
    expect(
      await invoke(channels.saveDraft, draftEditor, {
        rootPath: draftRoot,
        persistenceId,
      }),
    ).toMatchObject({
      success: true,
      rootPath: firstAttempt,
      openError: expect.stringContaining('窗口未能打开'),
    });
    expect(await read(draftRoot)).toEqual(before);
    mocks.pickDirectory.mockResolvedValueOnce({
      canceled: false,
      filePaths: [target],
    });
    expect(
      await invoke(channels.saveDraft, draftEditor, {
        rootPath: draftRoot,
        persistenceId,
      }),
    ).toEqual({ success: true, rootPath: target });
    expect(await invoke(channels.open, draftEditor, target)).toMatchObject({
      success: true,
      document: updated,
    });
    expect(await read(target)).toEqual(before);
    await expect(read(draftRoot)).rejects.toThrow();
    expect(mocks.pickDirectory).toHaveBeenCalledTimes(2);
    expect(await readFile(path.join(target, 'README.md'), 'utf8')).toBe(
      'existing file',
    );
    expect(open).toHaveBeenLastCalledWith(target);
    expect(
      await invoke(channels.readSource, draftEditor, target),
    ).toMatchObject({ text: '修好后交付客户。' });
    expect(
      await invoke(channels.readSource, draftEditor, draftRoot),
    ).toMatchObject({ text: '' });
    expect(
      (await projectCatalog.listRecent()).map(({ rootPath }) => rootPath),
    ).toEqual([target, firstAttempt]);
    expect(await projects.drain()).toBe(true);
  } finally {
    await stopHosts();
    await rm(root, { recursive: true, force: true });
  }
});

it('remembers only successful CLI creates and opens and preserves starter files', async () => {
  const tempRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), 'catalog-ipc-')),
  );
  const projectCatalog = createProjectCatalog({
    starterModelsDirectory,
    recentProjectsFile: path.join(tempRoot, 'recents.json'),
    now: () => new Date('2026-11-11T08:00:00.000Z'),
  });
  const projects = connect(projectCatalog, tempRoot);
  const sender = editor(1);
  registerProjectIpc({
    isDashboard: () => true,
    ownsProject: (contents, root) =>
      contents.id === sender.id && path.dirname(root) === tempRoot,
    projects,
    projectCatalog,
    userData: tempRoot,
    preferences: createAppPreferences(tempRoot, tempRoot),
    openEditorWindow: vi.fn(),
  });
  try {
    const projectRoot = path.join(tempRoot, 'procurement-model');
    const workflows = path.join(projectRoot, '.github/workflows');
    await mkdir(workflows, { recursive: true });
    await writeFile(path.join(workflows, 'ci.yml'), 'user CI');

    const open = () =>
      invoke<OpenProjectResult>(channels.open, sender, projectRoot);
    expect(await open()).toMatchObject({ success: false });
    expect(await projectCatalog.listRecent()).toEqual([]);
    const result = await projects.create({
      targetPath: projectRoot,
      name: '采购履约模型',
      modelId: 'procurement-demo',
      templateId: 'procurement',
    });
    if (!result.success) throw Error(result.error);
    expect(result.project).toMatchObject({
      name: '采购履约模型',
      modelId: 'procurement-demo',
      entityCount: result.document.entities.length,
      lastOpenedAt: '2026-11-11T08:00:00.000Z',
    });
    expect(result.project.modelDirectory).toBe(
      await realpath(path.join(projectRoot, '.evidence/model')),
    );

    const manifest = JSON.parse(
      await readFile(
        path.join(result.project.modelDirectory, 'model.json'),
        'utf8',
      ),
    );

    expect(manifest.id).toBe('procurement-demo');
    expect(result.document.entities.length).toBeGreaterThan(0);
    expect(await readFile(path.join(workflows, 'ci.yml'), 'utf8')).toBe(
      'user CI',
    );
    expect(
      await readFile(
        path.join(workflows, 'evidence-contract-gate.yml'),
        'utf8',
      ),
    ).toContain('evidence verify contract');

    const [recent] = await projectCatalog.listRecent();

    expect(recent?.rootPath).toBe(await realpath(projectRoot));

    expect(result.project.relationshipCount).toBe(
      result.document.relationships.length,
    );
    expect(result.project.ruleCount).toBe(result.document.rules.length);
    await projectCatalog.removeRecent(projectRoot);
    expect(
      await projects.create({ targetPath: projectRoot, name: 'collision' }),
    ).toMatchObject({ success: false });
    expect(await projectCatalog.listRecent()).toEqual([]);
    const reopened = await open();
    if (!reopened.success) throw Error(reopened.error);
    expect(reopened.document.entities.map((e) => e.id).sort()).toEqual(
      result.document.entities.map((e) => e.id).sort(),
    );
    expect(await projectCatalog.listRecent()).toEqual([
      { ...result.project, exists: true },
    ]);
    const rename = (revision: number, name: string) =>
      invoke(
        runtimeChannels.invoke,
        sender,
        reopened.persistenceId,
        'model.apply',
        {
          expectedRevision: revision,
          operationId: name,
          operator: 'update_model_manifest',
          input: { name },
        },
      );
    await rename(0, 'first edit');
    const [host] = hosts;
    if (!host) throw Error('CLI supervisor missing');
    vi.spyOn(host, 'close').mockRejectedValueOnce(new Error('save failed'));
    mocks.fromWebContents.mockReturnValueOnce({ isDestroyed: () => false });
    const choice = Promise.withResolvers<{ response: number }>();
    mocks.confirmClose.mockReturnValueOnce(choice.promise);
    const draining = projects.drain();
    await expect(
      invoke(
        runtimeChannels.invoke,
        sender,
        reopened.persistenceId,
        'workspace.snapshot',
      ),
    ).rejects.toThrow('WORKSPACE_CLOSE_IN_PROGRESS');
    choice.resolve({ response: 0 });
    expect(await draining).toBe(false);
    expect(sender.send).toHaveBeenCalledWith(runtimeChannels.event, {
      type: 'closeCancelled',
      sessionId: reopened.persistenceId,
    });
    expect(mocks.confirmClose).toHaveBeenCalledOnce();
    expect(projects.hasPending()).toBe(true);
    await rename(1, 'saved on quit');
    const closeRequests = vi.mocked(host.close);
    closeRequests
      .mockClear()
      .mockRejectedValueOnce(new Error('save failed again'));
    const recoveryRequests = vi.spyOn(host, 'request');
    mocks.confirmClose.mockResolvedValueOnce({ response: 1 });
    expect(await projects.drain()).toBe(true);
    const release = [sender.id, reopened.persistenceId, 'modeling.release', {}];
    expect(recoveryRequests.mock.calls).toEqual([
      release,
      [sender.id, reopened.persistenceId, 'workspace.flush', {}],
      release,
    ]);
    const [failedClose, retriedClose] = closeRequests.mock.invocationCallOrder;
    const [released, flushed, releasedAgain] =
      recoveryRequests.mock.invocationCallOrder;
    expect(released).toBeLessThan(failedClose);
    expect(failedClose).toBeLessThan(flushed);
    expect(flushed).toBeLessThan(releasedAgain);
    expect(releasedAgain).toBeLessThan(retriedClose);
    expect(projects.hasPending()).toBe(false);
    expect(
      JSON.parse(
        await readFile(
          path.join(result.project.modelDirectory, 'model.json'),
          'utf8',
        ),
      ).name,
    ).toBe('saved on quit');

    expect(await open()).toMatchObject({ success: true });
    const closing = vi.mocked(host.close);
    closing.mockClear();
    sender.isDestroyed.mockReturnValue(true);
    sender.emit('destroyed');
    expect(await projects.drain()).toBe(true);
    expect(closing).toHaveBeenCalledExactlyOnceWith(
      sender.id,
      expect.any(String),
      false,
      'workspace.detach',
    );
    expect(projects.hasPending()).toBe(false);
  } finally {
    await stopHosts();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
