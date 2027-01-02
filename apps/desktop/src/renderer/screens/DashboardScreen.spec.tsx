import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { version } from '../../../package.json';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import { DashboardScreen } from './DashboardScreen';
import {
  aiConfigStatus,
  defaultTemplates,
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import { createEmptyDomainModel } from '@evidence/schema';
import type { RecentProjectsResult } from '@evidence/desktop-contracts/projects';

const source = '客户提交开通申请，服务商出具开通确认函。';
const unconfigured = aiConfigStatus({
  isConfigured: false,
  activeProviderId: null,
  activeModelId: null,
  activeModelName: null,
  thinkingLevel: 'off',
  availableModels: [],
});
const baseDir = '/Users/user/Documents/EvidenceProjects';
const suggestedPath = baseDir + '/新履约模型';
const created = (rootPath: string) => ({
  success: true as const,
  project: projectSummary({ rootPath, name: '新履约模型' }),
  document: createEmptyDomainModel(),
});
const renderWithAi = () =>
  render(
    <AiConfigurationProvider>
      <DashboardScreen />
    </AiConfigurationProvider>,
  );

it('recovers unsent text independently of projects, shows storage failures and keeps a clear across restarts', async () => {
  const api = installDesktopApi();
  const start = vi.spyOn(api.projects, 'startDraft');
  const first = renderWithAi();
  fireEvent.change(await screen.findByRole('textbox', { name: '业务原文' }), {
    target: { value: source },
  });
  await waitFor(async () =>
    expect((await api.projects.readSource(null)).text).toBe(source),
  );
  first.unmount();
  const next = renderWithAi();
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  await waitFor(() => expect(input).toHaveValue(source));
  expect(start).not.toHaveBeenCalled();
  vi.spyOn(api.projects, 'writeSource').mockRejectedValueOnce(
    new Error('disk full'),
  );
  fireEvent.change(input, { target: { value: `${source}新内容` } });
  expect(await screen.findByText(/本机原文未同步/)).toBeVisible();
  expect(input).toHaveValue(`${source}新内容`);
  fireEvent.click(screen.getByRole('button', { name: '重试同步' }));
  await waitFor(async () =>
    expect((await api.projects.readSource(null)).text).toBe(`${source}新内容`),
  );
  expect(screen.queryByText(/本机原文未同步/)).toBeNull();
  fireEvent.change(input, { target: { value: '' } });
  next.unmount();
  renderWithAi();
  expect(await screen.findByRole('textbox', { name: '业务原文' })).toHaveValue(
    '',
  );
  expect((await api.projects.readSource(null)).text).toBe('');
});

it('keeps local typing when restoration arrives late and only replaces it on request', async () => {
  const api = installDesktopApi();
  const read = Promise.withResolvers<{ text: string; version: string }>();
  vi.spyOn(api.projects, 'readSource').mockReturnValueOnce(read.promise);
  const save = vi.spyOn(api.projects, 'writeSource');
  renderWithAi();
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: '刚刚补充的事实' } });
  await act(async () => read.resolve({ text: source, version: 'prior' }));
  expect(input).toHaveValue('刚刚补充的事实');
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '替换原文' }));
  expect(input).toHaveValue(source);
  expect(save).not.toHaveBeenCalled();
});

it('counts trimmed text, keeps appended overflow editable and prevents empty or oversized draft creation', async () => {
  const api = installDesktopApi();
  const start = vi.spyOn(api.projects, 'startDraft');
  const { container } = renderWithAi();
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  const button = await screen.findByRole('button', { name: '整理成业务故事' });
  const limit = '甲'.repeat(65536);
  fireEvent.change(input, { target: { value: ` ${limit} ` } });
  expect(button).toBeEnabled();
  fireEvent.change(input, { target: { value: `${limit}乙` } });
  expect(button).toBeDisabled();
  expect(input).toHaveAccessibleDescription(/65,537 \/ 65,536.*分段/);
  fireEvent.submit(screen.getByRole('form', { name: '业务原文' }));
  fireEvent.change(container.querySelector('input[type=file]')!, {
    target: { files: [new File(['尾段'], 'terms.txt')] },
  });
  await screen.findByText(/65,541 \/ 65,536/);
  expect(input).toHaveValue(`${limit}乙\n\n尾段`);
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  fireEvent.change(input, { target: { value: ' \n ' } });
  expect(button).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: ` ${limit} ` } });
  fireEvent.click(button);
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
});

it('offers quick examples and project creation before expanding the full list', async () => {
  installDesktopApi({ projects: [] });
  renderWithAi();
  expect(
    await screen.findByRole('heading', {
      name: '讲讲你的业务',
    }),
  ).toBeVisible();
  const form = within(screen.getByRole('form', { name: '业务原文' }));
  expect(form.getByRole('textbox', { name: '业务原文' })).toBeVisible();
  expect(form.getByRole('button', { name: '添加资料' })).toBeVisible();
  expect(
    await form.findByRole('button', { name: '整理成业务故事' }),
  ).toBeDisabled();
  expect(
    screen.queryByRole('region', { name: '最近打开的项目' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '新建项目' })).toBeEnabled();
  const examples = within(screen.getByRole('region', { name: '业务示例' }));
  expect(
    examples.getByRole('button', { name: '填入原文 · 软件采购开通' }),
  ).toBeVisible();
  expect(examples.queryByRole('article')).toBeNull();
  fireEvent.click(examples.getByRole('button', { name: '更多示例' }));
  expect(examples.getByRole('article', { name: '商品询价采购' })).toBeVisible();
  expect(examples.getByRole('article', { name: '货运派单' })).toBeVisible();
  expect(
    examples.getByRole('button', {
      name: /专栏订阅与断更补偿.*24 业务对象 · 4 规则/,
    }),
  ).toBeVisible();
  expect(
    examples.queryByRole('button', { name: /服务蓝图起点|空白模型/ }),
  ).toBeNull();
  expect(
    within(screen.getByRole('contentinfo')).getByText(`v${version}`),
  ).toBeVisible();
  for (const name of ['先讨论', '整理成业务故事']) {
    expect(form.getByRole('button', { name })).toHaveAccessibleDescription(
      /原文发送给 AI 服务商.*「先讨论」只读/,
    );
  }
  expect(screen.queryByRole('button', { name: '配置 AI' })).toBeNull();
});

it('previews evidence, conflicts and missing terms without changing the source or selecting a template', async () => {
  const api = installDesktopApi({ projects: [] });
  renderWithAi();
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  expect(screen.queryByRole('region', { name: '本地匹配建议' })).toBeNull();
  const rental = '先询价租设备，按月结算用量，退租检查后退押金';
  fireEvent.change(input, { target: { value: rental } });
  const preview = within(
    await screen.findByRole('region', { name: '本地匹配建议' }),
  );
  fireEvent.click(preview.getByText(/匹配依据/));
  expect(preview.getByText(/命中「按月结算」/)).toBeVisible();
  expect(preview.getByText(/押金由谁收取/)).toBeVisible();
  expect(preview.getByText(/最终价格以报价/)).toBeVisible();
  expect(input).toHaveValue(rental);
  fireEvent.change(input, {
    target: { value: '原本要求报价，现已无需报价，直接签约' },
  });
  expect(await screen.findByText(/说法不一致/)).toBeInTheDocument();
  expect(
    within(screen.getByRole('region', { name: '本地匹配建议' })).queryByText(
      '商品询价采购',
    ),
  ).toBeNull();
  fireEvent.change(input, { target: { value: '整理海洋声呐航迹' } });
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: '本地匹配建议' })).toBeNull(),
  );
  expect(screen.queryByText(/未匹配到内置模式/)).toBeNull();
  expect(screen.getByRole('button', { name: '整理成业务故事' })).toBeEnabled();
  fireEvent.change(input, { target: { value: rental } });
  expect(
    await screen.findByRole('region', { name: '本地匹配建议' }),
  ).toBeVisible();
  fireEvent.change(input, { target: { value: '  ' } });
  expect(screen.queryByRole('region', { name: '本地匹配建议' })).toBeNull();
  expect(api.calls.create).toEqual([]);
});

it('filters by several patterns, offers related examples and opens a combined draft without a full template', async () => {
  const api = installDesktopApi({ projects: [projectSummary()] });
  const start = vi.spyOn(api.projects, 'startDraft');
  api.aiConfig.getStatus = async () => unconfigured;
  renderWithAi();
  fireEvent.click(screen.getByRole('button', { name: '更多示例' }));
  const catalog = within(screen.getByRole('region', { name: '业务示例' }));
  fireEvent.click(catalog.getByText('筛选'));
  expect(catalog.getByRole('article', { name: '货运派单' })).toBeVisible();
  const inquiry = catalog.getByRole('button', { name: '询价报价' });
  fireEvent.click(inquiry);
  expect(catalog.queryByRole('article', { name: '货运派单' })).toBeNull();
  expect(
    catalog.queryByRole('button', { name: '填入原文 · 设计外包结款' }),
  ).toBeNull();
  fireEvent.click(inquiry);
  fireEvent.click(catalog.getByRole('button', { name: '主动报价' }));
  expect(
    catalog.getByRole('button', { name: '填入原文 · 设计外包结款' }),
  ).toBeVisible();
  fireEvent.click(catalog.getByRole('button', { name: '周期计费' }));
  expect(catalog.getByText(/没有同时包含这些模式的示例/)).toBeVisible();
  fireEvent.click(catalog.getByRole('button', { name: '按所选模式填入原文' }));
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: '业务原文',
  });
  expect(input).toHaveFocus();
  expect(input.value).toMatch(/主动报价.*\n周期计费/);
  expect(start).not.toHaveBeenCalled();
  expect(
    await screen.findByRole('button', { name: '带入工作台' }),
  ).toBeEnabled();
  const original = input.value;
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith({
      name: '新履约模型',
      initialPrompt: original,
      intakeAction: 'bring',
      source: { origin: 'example' },
    }),
  );
});

it('keeps typed material until replacement is confirmed and opens only the chosen reference', async () => {
  const api = installDesktopApi({ projects: [] });
  render(<DashboardScreen />);
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  fireEvent.click(screen.getByRole('button', { name: '更多示例' }));
  const card = within(await screen.findByRole('article', { name: '保险理赔' }));
  expect(card.queryByRole('button', { name: /用模板新建/ })).toBeNull();
  fireEvent.click(card.getByRole('button', { name: /查看案例/ }));
  expect(api.calls.openExample).toEqual(['insurance-settlement']);
  const fill = card.getByRole('button', { name: /填入原文/ });
  fireEvent.click(fill);
  fireEvent.click(screen.getByRole('button', { name: '保留原文' }));
  expect(input).toHaveValue(source);
  fireEvent.click(fill);
  fireEvent.click(screen.getByRole('button', { name: '替换原文' }));
  expect((input as HTMLTextAreaElement).value).toContain('保单生效');
  expect(input).toHaveValue((await api.projects.readSource(null)).text);
  expect(api.calls.create).toEqual([]);
});

it('preselects a business template and lets the user change the starting model', async () => {
  const api = installDesktopApi({
    projects: [],
    createResult: created(suggestedPath),
  });
  render(<DashboardScreen />);
  fireEvent.click(screen.getByRole('button', { name: '更多示例' }));
  fireEvent.click(
    await screen.findByRole('button', { name: /用模板新建 · 专栏订阅/ }),
  );
  const picker = screen.getByRole('combobox', { name: '业务模板' });
  expect(picker).toHaveTextContent('专栏订阅');
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: /服务蓝图起点/ }));
  await screen.findByText(/EvidenceProjects\/新履约模型/);
  fireEvent.click(screen.getByRole('button', { name: '创建并打开工作台' }));
  await waitFor(() =>
    expect(api.calls.create).toMatchObject([
      { templateId: 'service_blueprint' },
    ]),
  );
});

it('clicks the whole recent project row to enter the workbench', async () => {
  const project = projectSummary({
    rootPath: '/Users/user/workspace/procurement',
  });
  const api = installDesktopApi({
    projects: [project],
    openResult: {
      success: true,
      project,
      document: createEmptyDomainModel(),
      issues: [],
    },
  });
  render(<DashboardScreen />);
  const card = await screen.findByRole('button', {
    name: /打开工作台：商品采购/,
  });
  expect(card).toHaveTextContent('12 对象 · 8 关系 · 3 规则');
  expect(card).toHaveTextContent('上次打开');
  expect(card).toHaveTextContent('~/workspace/procurement');
  expect(screen.getByRole('textbox', { name: '业务原文' })).toBeVisible();
  fireEvent.click(within(card).getByText('~/workspace/procurement'));
  await waitFor(() =>
    expect(api.calls.openEditorWindow).toEqual([project.rootPath]),
  );
  expect(api.calls.open).toEqual([project.rootPath]);
});

it('keeps unsent text unless opening a project that closes the homepage is confirmed', async () => {
  const project = projectSummary();
  const api = installDesktopApi({ projects: [project] });
  const start = vi.spyOn(api.projects, 'startDraft');
  render(<DashboardScreen />);
  const recent = await screen.findByRole('button', {
    name: /打开工作台：商品采购/,
  });
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  fireEvent.keyDown(screen.getByRole('button', { name: '更多示例' }), {
    key: 'Enter',
  });
  expect(api.calls.open).toEqual([]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  fireEvent.click(recent);
  const warning = within(
    screen.getByRole('dialog', { name: '离开首页并打开项目？' }),
  );
  expect(warning.getByRole('button', { name: '返回原文' })).toHaveFocus();
  expect(api.calls.open).toEqual([]);
  fireEvent.click(warning.getByRole('button', { name: '返回原文' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  );
  expect(input).toHaveValue(source);
  expect(input).toHaveFocus();

  fireEvent.click(recent);
  fireEvent.click(screen.getByRole('button', { name: '继续打开' }));
  await waitFor(() =>
    expect(api.calls.openEditorWindow).toEqual([project.rootPath]),
  );
  expect(start).not.toHaveBeenCalled();
});

it('allows a template to be reviewed without replacing unsent text, but warns before opening it', async () => {
  const api = installDesktopApi({ projects: [] });
  render(<DashboardScreen />);
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  const create = screen.getByRole('button', { name: '新建项目' });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  const dialog = within(screen.getByRole('dialog', { name: '新建项目' }));
  expect(dialog.getByText(/新项目不含首页原文/)).toBeVisible();
  await waitFor(() =>
    expect(dialog.getByRole('button', { name: '继续创建项目' })).toBeEnabled(),
  );
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(input).toHaveValue(source);
  expect(api.calls.create).toEqual([]);
});

it('filters by name and path, and navigates usable projects from the search box', async () => {
  const missing = projectSummary({
    name: '已失效',
    rootPath: '/missing',
    exists: false,
  });
  const warehouse = projectSummary({
    name: '仓储履约',
    rootPath: '/models/warehouse',
  });
  const api = installDesktopApi({
    projects: [missing, projectSummary(), warehouse],
  });
  render(<DashboardScreen />);
  const search = await screen.findByRole('searchbox', { name: '搜索最近项目' });
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: '仓储' } });
  expect(screen.getAllByRole('button', { name: /打开工作台：/ })).toHaveLength(
    1,
  );
  fireEvent.change(search, { target: { value: 'warehouse' } });
  expect(
    screen.getByRole('button', { name: '打开工作台：仓储履约' }),
  ).toBeVisible();
  fireEvent.change(search, { target: { value: 'unmatched' } });
  expect(screen.getByText('没有符合搜索条件的项目。')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(api.calls.open).toEqual([warehouse.rootPath]));
});

it('distinguishes same-name drafts in searches, shortcuts and menus without showing internal paths', async () => {
  const first = projectSummary({
    name: '采购合同',
    rootPath: '/drafts/a',
    draft: true,
  });
  const second = { ...first, rootPath: '/drafts/b' };
  const api = installDesktopApi({ projects: [first, second] });
  const remove = vi.spyOn(api.projects, 'removeRecent');
  render(<DashboardScreen />);
  const search = await screen.findByRole('searchbox', { name: '搜索最近项目' });
  expect(
    screen.getByRole('button', { name: '打开工作台：采购合同 · 草稿 01' }),
  ).toHaveTextContent('草稿 01');
  expect(screen.queryByText(/\/drafts\//)).toBeNull();
  fireEvent.change(search, { target: { value: '草稿 02' } });
  expect(
    screen.getByRole('button', { name: '打开工作台：采购合同 · 草稿 02' }),
  ).toHaveTextContent('草稿 02');
  const actions = screen.getByRole('button', {
    name: '项目操作：采购合同 · 草稿 02',
  });
  actions.focus();
  fireEvent.keyDown(actions, { key: 'Enter' });
  const item = await screen.findByRole('menuitem', {
    name: '从最近项目中移除',
  });
  expect(item).toHaveAccessibleDescription('不会删除文件。');
  fireEvent.click(item);
  await waitFor(() => expect(remove).toHaveBeenCalledWith(second.rootPath));
  await waitFor(() => expect(search).toHaveFocus());
  expect(api.calls.open).toEqual([]);
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(api.calls.open).toEqual([first.rootPath]));
});

it('retries failed history reads independently without losing input or duplicating pending reads', async () => {
  const api = installDesktopApi({ projects: [projectSummary()] });
  const retry = Promise.withResolvers<RecentProjectsResult>();
  const read = vi
    .spyOn(api.projects, 'listRecent')
    .mockResolvedValueOnce({ success: false, error: '无法读取最近项目。' })
    .mockReturnValueOnce(retry.promise);
  const templates = vi.spyOn(api.projects, 'listTemplates');
  render(<DashboardScreen />);
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  const button = await screen.findByRole('button', {
    name: '重试读取最近项目',
  });
  expect(screen.getByRole('alert')).toHaveTextContent('无法读取最近项目。');
  button.focus();
  fireEvent.click(button);
  expect(screen.getByText('正在读取最近项目…')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(button);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () =>
    retry.resolve({ success: true, projects: [projectSummary()] }),
  );
  expect(screen.getByRole('searchbox', { name: '搜索最近项目' })).toHaveFocus();
  expect(
    screen.getByRole('button', { name: /打开工作台：商品采购/ }),
  ).toBeEnabled();
  expect(templates).toHaveBeenCalledOnce();
  expect(input).toHaveValue(source);
});

it('removes an invalid directory without opening it and returns to cold start when the list is empty', async () => {
  const api = installDesktopApi({
    projects: [projectSummary({ exists: false })],
  });
  const remove = vi.spyOn(api.projects, 'removeRecent');
  render(<DashboardScreen />);
  expect(await screen.findByText('找不到模型目录')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: /打开工作台：/ }),
  ).not.toBeInTheDocument();
  const button = screen.getByRole('button', {
    name: /从最近项目中移除：商品采购/,
  });
  expect(button).toHaveAccessibleDescription('不会删除文件。');
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: '最近打开的项目' })).toBeNull(),
  );
  expect(screen.getByRole('heading', { name: '讲讲你的业务' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: '业务原文' })).toHaveFocus();
  expect(remove).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith('/models/procurement');
  expect(api.calls.open).toEqual([]);
});

it.each(['metaKey', 'ctrlKey'])(
  'opens the local picker with %s+O without stacking another picker',
  async (modifier) => {
    const api = installDesktopApi({
      dialogResult: { success: true, rootPath: '/models/warehouse' },
    });
    render(<DashboardScreen />);
    const button = screen.getByRole('button', { name: '打开本地项目' });
    fireEvent.keyDown(window, { key: 'o', [modifier]: true });
    expect(button).toBeDisabled();
    fireEvent.keyDown(window, { key: 'o', [modifier]: true });
    expect(api.calls.showOpenDialog).toBe(1);
    await waitFor(() => expect(button).toBeEnabled());
    expect(api.calls.open).toEqual(['/models/warehouse']);
  },
);

it('keeps the original editable but blocks all submission paths during configuration reads and retries', async () => {
  const api = installDesktopApi({ createResult: created(suggestedPath) });
  const read = Promise.withResolvers<typeof unconfigured>();
  const retry = Promise.withResolvers<typeof unconfigured>();
  api.aiConfig.getStatus = () => read.promise;
  api.aiConfig.reload = () => retry.promise;
  const start = vi.spyOn(api.projects, 'startDraft');
  renderWithAi();
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  const assertBlocked = () => {
    const loading = screen.getByRole('button', { name: '正在读取 AI 配置…' });
    expect(input).toHaveAccessibleDescription('正在读取 AI 配置…');
    expect(loading).toBeDisabled();
    expect(loading).not.toHaveAttribute('aria-keyshortcuts');
    fireEvent.click(loading);
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    fireEvent.submit(screen.getByRole('form', { name: '业务原文' }));
    expect(start).not.toHaveBeenCalled();
    expect(input).toHaveValue(source);
  };
  assertBlocked();
  await act(async () => read.reject(new Error('IPC unavailable')));
  expect(screen.getByText('未能读取 AI 配置。')).toBeVisible();
  expect(screen.queryByRole('button', { name: '配置 AI' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重新读取 AI 配置' }));
  expect(input).toHaveFocus();
  assertBlocked();
  await act(async () => retry.resolve(aiConfigStatus()));
  expect(start).not.toHaveBeenCalled();
  expect(input).toHaveValue(source);
  fireEvent.click(screen.getByRole('button', { name: '整理成业务故事' }));
  await waitFor(() => expect(input).toHaveValue(''));
  expect(start).toHaveBeenCalledExactlyOnceWith({
    name: '新履约模型',
    initialPrompt: source,
    intakeAction: 'draft',
  });
});

it('offers a local handoff on a failed model read without mistaking it for missing configuration', async () => {
  const api = installDesktopApi({ createResult: created(suggestedPath) });
  api.aiConfig.getStatus = async () => ({ ...unconfigured, error: '读取失败' });
  const start = vi.spyOn(api.projects, 'startDraft');
  renderWithAi();
  const button = await screen.findByRole('button', { name: '带入工作台' });
  expect(button).toHaveAccessibleDescription('未能读取 AI 配置。');
  expect(
    screen.getByRole('button', { name: '重新读取 AI 配置' }),
  ).toBeEnabled();
  expect(screen.queryByText('未配置 AI')).toBeNull();
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
  await waitFor(() => expect(input).toHaveValue(''));
  expect(start).toHaveBeenCalledExactlyOnceWith({
    name: '新履约模型',
    initialPrompt: source,
    intakeAction: 'bring',
  });
});

it('focuses the composer with the shortcut and submits only an explicit, IME-safe request', async () => {
  const api = installDesktopApi({
    projects: [projectSummary()],
    createResult: created(suggestedPath),
  });
  const open = vi.spyOn(api.projects, 'startDraft');
  renderWithAi();
  fireEvent.keyDown(window, { key: 'i', metaKey: true });
  const input = screen.getByRole('textbox', { name: '业务原文' });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: source } });
  await screen.findByRole('button', { name: '整理成业务故事' });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true, isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true, keyCode: 229 });
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true, repeat: true });
  expect(open).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith({
      name: '新履约模型',
      initialPrompt: source,
      intakeAction: 'draft',
    }),
  );
  expect(api.calls.create).toEqual([]);
  expect(api.calls.showCreateDialog).toBe(0);
});

it('keeps the draft when configuring AI and hands the text off without auto-sending when AI is unavailable', async () => {
  const api = installDesktopApi({ createResult: created(suggestedPath) });
  api.aiConfig.getStatus = async () => unconfigured;
  const open = vi.spyOn(api.projects, 'startDraft');
  renderWithAi();
  const configure = await screen.findByRole('button', { name: '配置 AI' });
  fireEvent.change(screen.getByRole('textbox', { name: '业务原文' }), {
    target: { value: source },
  });
  configure.focus();
  fireEvent.click(configure);
  const settings = screen.getByRole('dialog', { name: '设置' });
  fireEvent.keyDown(settings, { key: 'Escape' });
  await waitFor(() => expect(configure).toHaveFocus());
  expect(screen.getByRole('textbox', { name: '业务原文' })).toHaveValue(source);
  expect(open).not.toHaveBeenCalled();
  const submit = screen.getByRole('button', { name: '带入工作台' });
  expect(submit).toHaveAccessibleDescription('未配置 AI');
  fireEvent.click(submit);
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith({
      name: '新履约模型',
      initialPrompt: source,
      intakeAction: 'bring',
    }),
  );
});

it('hands off the original locally when the device is offline even with AI configured', async () => {
  const online = vi
    .spyOn(window.navigator, 'onLine', 'get')
    .mockReturnValue(true);
  try {
    const api = installDesktopApi({ createResult: created(suggestedPath) });
    const start = vi.spyOn(api.projects, 'startDraft');
    renderWithAi();
    await screen.findByRole('button', { name: '整理成业务故事' });
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    const submit = screen.getByRole('button', { name: '带入工作台' });
    expect(submit).toHaveAccessibleDescription('当前离线');
    const input = screen.getByRole('textbox', { name: '业务原文' });
    fireEvent.change(input, { target: { value: source } });
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    expect(
      screen.getByRole('button', { name: '整理成业务故事' }),
    ).toBeEnabled();
    expect(start).not.toHaveBeenCalled();
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({
        name: '新履约模型',
        initialPrompt: source,
        intakeAction: 'bring',
      }),
    );
  } finally {
    online.mockRestore();
  }
});

it('retains the original after a failed handoff and retries only on request', async () => {
  const api = installDesktopApi({ createResult: created(suggestedPath) });
  const start = vi.spyOn(api.projects, 'startDraft').mockResolvedValueOnce({
    success: false,
    error: '暂时无法打开工作台。',
  });
  renderWithAi();
  await screen.findByRole('button', { name: '整理成业务故事' });
  const input = screen.getByRole('textbox', { name: '业务原文' });
  fireEvent.change(input, { target: { value: source } });
  fireEvent.click(screen.getByRole('button', { name: '整理成业务故事' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '暂时无法打开工作台。',
  );
  expect(input).toHaveValue(source);
  expect(start).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '整理成业务故事' }));
  await waitFor(() => expect(input).toHaveValue(''));
  expect(start).toHaveBeenNthCalledWith(2, {
    name: '新履约模型',
    initialPrompt: source,
    intakeAction: 'draft',
  });
});

const fileTransfer = (file: File, isDirectory = false) => ({
  types: ['Files'],
  files: [file],
  dropEffect: 'none',
  items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory }) }],
});

it('drops a document anywhere to load it, without creating a project', async () => {
  const api = installDesktopApi({ projects: [projectSummary()] });
  render(<DashboardScreen />);
  const dataTransfer = fileTransfer(new File([source], 'terms.md'));
  fireEvent.dragEnter(window, { dataTransfer });
  expect(screen.getByText('放下业务文档或项目目录')).toBeVisible();
  fireEvent.drop(window, { dataTransfer });
  expect(await screen.findByText('已载入原文：terms.md')).toBeVisible();
  expect(screen.getByRole('textbox', { name: '业务原文' })).toHaveValue(source);
  expect(
    screen.getByText('放下业务文档或项目目录').closest('[role="status"]'),
  ).toHaveAttribute('aria-hidden', 'true');
  expect(api.calls.create).toEqual([]);
});

it('keeps the source editable after a failed import and appends to restored text on retry', async () => {
  const api = installDesktopApi();
  const read = Promise.withResolvers<{ text: string; version: string }>();
  vi.spyOn(api.projects, 'readSource').mockReturnValueOnce(read.promise);
  const { container } = render(<DashboardScreen />);
  const input = screen.getByRole('textbox', { name: '业务原文' });
  const picker =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const attach = screen.getByRole('button', { name: '添加资料' });
  fireEvent.focus(attach);
  expect(await screen.findByRole('tooltip')).toHaveTextContent(
    /一个文件.*20 MB/,
  );
  expect(attach).toHaveAccessibleDescription(/一个文件.*20 MB/);
  fireEvent.blur(attach);
  fireEvent.change(picker, {
    target: { files: [new File([source], 'bad.pdf')] },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /不支持此文件格式/,
  );
  expect(input).toHaveFocus();
  fireEvent.change(picker, {
    target: { files: [new File([source], 'terms.txt')] },
  });
  await act(async () => read.resolve({ text: '已保存内容', version: '' }));
  await screen.findByText('已载入原文：terms.txt');
  expect(input).toHaveValue(`已保存内容\n\n${source}`);
  expect(input).toHaveFocus();
  expect(api.calls.create).toEqual([]);
});

it('starts modeling with the edited document text, not the original file contents', async () => {
  const api = installDesktopApi({ createResult: created(suggestedPath) });
  const startDraft = vi.spyOn(api.projects, 'startDraft');
  const { container } = renderWithAi();
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  const picker =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(picker, {
    target: { files: [new File([source], 'terms.txt')] },
  });
  await screen.findByText('已载入原文：terms.txt');
  await screen.findByRole('button', { name: '整理成业务故事' });
  const edited = `${source}\n客户签收确认函后生效。`;
  fireEvent.change(input, { target: { value: edited } });
  fireEvent.click(screen.getByRole('button', { name: '整理成业务故事' }));
  await waitFor(() =>
    expect(startDraft).toHaveBeenCalledWith({
      name: '新履约模型',
      initialPrompt: edited,
      intakeAction: 'draft',
      source: { origin: 'material', material: { name: 'terms.txt' } },
    }),
  );
});

it('adds material without losing typed text and requires confirmation to replace it with an example', async () => {
  const api = installDesktopApi({ projects: [] });
  const { container } = render(<DashboardScreen />);
  const input = await screen.findByRole('textbox', { name: '业务原文' });
  const picker =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const openPicker = vi.spyOn(picker, 'click');
  const existing = '还有一段已输入的原文。';
  fireEvent.change(input, { target: { value: existing } });
  fireEvent.click(screen.getByRole('button', { name: '添加资料' }));
  expect(openPicker).toHaveBeenCalledOnce();
  expect(picker.accept.split(',')).toEqual(
    expect.arrayContaining(['.md', '.txt', '.docx']),
  );
  fireEvent.change(picker, {
    target: { files: [new File([source], 'terms.txt')] },
  });
  expect(await screen.findByText('已载入原文：terms.txt')).toBeVisible();
  expect(input).toHaveValue(`${existing}\n\n${source}`);

  const softwarePurchase = screen.getByRole('button', {
    name: '填入原文 · 软件采购开通',
  });
  const designOutsourcing = screen.getByRole('button', {
    name: '填入原文 · 设计外包结款',
  });
  const coachingBooking = screen.getByRole('button', {
    name: '填入原文 · 私教约课改期',
  });
  expect(softwarePurchase).toBeVisible();
  expect(designOutsourcing).toBeVisible();
  expect(coachingBooking).toBeVisible();
  expect(
    screen.queryByRole('button', { name: /^合同条款：.*采购$/ }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: /^服务蓝图.*表格$/ })).toBeNull();

  fireEvent.click(softwarePurchase);
  expect(input).toHaveValue(`${existing}\n\n${source}`);
  fireEvent.click(screen.getByRole('button', { name: '保留原文' }));
  expect(input).toHaveValue(`${existing}\n\n${source}`);
  fireEvent.click(softwarePurchase);
  fireEvent.click(screen.getByRole('button', { name: '替换原文' }));
  expect((input as HTMLTextAreaElement).value).toContain(
    '我们给企业客户卖年费软件',
  );
  expect(input).toHaveFocus();
  expect(screen.queryByText('已载入原文：terms.txt')).not.toBeInTheDocument();

  fireEvent.click(designOutsourcing);
  fireEvent.click(screen.getByRole('button', { name: '替换原文' }));
  expect(input).toHaveValue(
    '客户找我们做官网改版，先聊需求出报价和排期。谈拢后客户先付一半定金我们才开工，设计稿做完发给客户看，最多免费大改两轮，客户确认定稿后再结尾款，我们再交源文件。如果做到一半客户说不做了，定金不退；要是我们延期交稿，就按天扣尾款。',
  );
  fireEvent.click(coachingBooking);
  fireEvent.click(screen.getByRole('button', { name: '替换原文' }));
  expect(input).toHaveValue((await api.projects.readSource(null)).text);
  expect(input).toHaveValue(
    '会员在小程序上约私教课，选好教练和时间段就会先扣掉一次课次。上课前一天以上可以免费改期或取消，临时放鸽子的话课次就不退了。如果教练临时有事来不了，除了把课次退回，还要补送会员一张体验券。',
  );
  expect(api.calls.create).toEqual([]);
});

it.each([
  ['设备分批交付验收', ['沿用这张单', '对应的签收单', '免费换货']],
  ['协议价月结对账', ['目录单价', '逐笔核销', '滞纳金']],
  ['第三方担保发货', ['不另行出具到账确认', '48 小时', '原路退款']],
])(
  'starts an AI draft with the %s preset unchanged',
  async (label, details) => {
    const api = installDesktopApi({
      projects: [],
      createResult: created(suggestedPath),
    });
    const startDraft = vi.spyOn(api.projects, 'startDraft');
    renderWithAi();
    await screen.findByRole('button', { name: '整理成业务故事' });
    fireEvent.click(screen.getByRole('button', { name: '更多示例' }));
    const preset = screen.getByRole('button', { name: `填入原文 · ${label}` });
    fireEvent.click(preset);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: '业务原文',
    });
    expect(input).toHaveFocus();
    for (const detail of details) expect(input.value).toContain(detail);
    expect(startDraft).not.toHaveBeenCalled();

    const initialPrompt = input.value;
    fireEvent.click(screen.getByRole('button', { name: '整理成业务故事' }));
    await waitFor(() =>
      expect(startDraft).toHaveBeenCalledWith({
        name: '新履约模型',
        initialPrompt,
        intakeAction: 'draft',
        source: { origin: 'example' },
      }),
    );
  },
);

it('opens a dropped project directory and surfaces invalid workspaces without opening an editor', async () => {
  const api = installDesktopApi({
    openResult: { success: false, error: '找不到 .evidence/model/model.json' },
  });
  api.system.getPathForFile = () => '/local/project';
  render(<DashboardScreen />);
  await screen.findByRole('textbox', { name: '业务原文' });
  const dropProject = async () => {
    const dataTransfer = fileTransfer(new File([], 'project'), true);
    await waitFor(() => {
      fireEvent.dragOver(window, { dataTransfer });
      expect(dataTransfer.dropEffect).toBe('copy');
    });
    await act(async () => {
      fireEvent.drop(window, { dataTransfer });
    });
  };
  await dropProject();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '找不到 .evidence/model/model.json',
  );
  expect(api.calls.open).toEqual(['/local/project']);
  expect(api.calls.openEditorWindow).toEqual([]);
  expect(api.calls.showOpenDialog).toBe(0);
  api.projects.open = async () => ({
    success: true,
    project: projectSummary({ rootPath: '/local/project' }),
    document: createEmptyDomainModel(),
    issues: [],
  });
  await dropProject();
  await waitFor(() =>
    expect(api.calls.openEditorWindow).toEqual(['/local/project']),
  );
});

it('selects a blank model from the navbar dialog and creates at the suggested path', async () => {
  const api = installDesktopApi({
    createResult: created(baseDir + '/采购履约模型'),
  });
  render(<DashboardScreen />);
  const create = screen.getByRole('button', { name: '新建项目' });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  const dialog = within(screen.getByRole('dialog', { name: '新建项目' }));
  fireEvent.keyDown(dialog.getByRole('combobox', { name: '业务模板' }), {
    key: 'ArrowDown',
  });
  fireEvent.click(await screen.findByRole('option', { name: /空白模型/ }));
  expect(dialog.getByRole('combobox', { name: '业务模板' })).toHaveTextContent(
    '空白模型',
  );
  fireEvent.change(dialog.getByLabelText('项目名称'), {
    target: { value: '采购履约模型' },
  });
  expect(
    await dialog.findByText('~/Documents/EvidenceProjects/采购履约模型'),
  ).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: '创建并打开工作台' }));
  await waitFor(() =>
    expect(api.calls.openEditorWindow).toEqual([baseDir + '/采购履约模型']),
  );
  expect(api.calls.create).toEqual([
    {
      targetPath: baseDir + '/采购履约模型',
      createDirectory: true,
      name: '采购履约模型',
      templateId: 'blank',
    },
  ]);
  expect(api.calls.showCreateDialog).toBe(0);
});

it('opens the directory dialog only on change-location and blocks other app shortcuts while creating', async () => {
  const targetPath = '/models/manual';
  const api = installDesktopApi({
    createDialogResult: { success: true, targetPath },
    createResult: created(targetPath),
  });
  renderWithAi();
  const create = screen.getByRole('button', { name: '新建项目' });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
  const modal = screen.getByRole('dialog', { name: '新建项目' });
  fireEvent.keyDown(modal, { key: 'o', metaKey: true });
  fireEvent.keyDown(modal, { key: ',', metaKey: true });
  expect(api.calls.showOpenDialog).toBe(0);
  expect(
    screen.queryByRole('dialog', { name: '设置' }),
  ).not.toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button', { name: '更改位置' }));
  expect(await within(modal).findByText(targetPath)).toBeVisible();
  fireEvent.click(
    within(modal).getByRole('button', { name: '创建并打开工作台' }),
  );
  await waitFor(() => expect(api.calls.openEditorWindow).toEqual([targetPath]));
  expect(api.calls.create).toEqual([
    { targetPath, name: '新履约模型', templateId: 'procurement' },
  ]);
  expect(api.calls.showCreateDialog).toBe(1);
});

it('names unavailable templates without blocking creation from a valid template', async () => {
  installDesktopApi({
    templates: defaultTemplates().filter(({ id }) => id !== 'procurement'),
  });
  renderWithAi();
  fireEvent.click(screen.getByRole('button', { name: '更多示例' }));
  expect(
    await screen.findByText(
      /以下模板未通过校验，暂不能新建项目：公对公商品采购履约/,
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole('button', { name: /用模板新建 · 公对公/ }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: /用模板新建 · 专栏订阅/ }),
  );
  expect(screen.getByRole('combobox', { name: '业务模板' })).toHaveTextContent(
    '专栏订阅',
  );
  expect(await screen.findByTitle(suggestedPath)).toBeVisible();
});

it('keeps examples and settings available when templates fail to load', async () => {
  const api = installDesktopApi({ projects: [projectSummary()] });
  api.projects.listTemplates = async () => ({
    success: false,
    error: '模板不可用。',
  });
  const update = vi.spyOn(api.settings, 'updateAppPreferences');
  renderWithAi();
  expect(await screen.findByRole('alert')).toHaveTextContent('模板不可用。');
  expect(screen.getByRole('button', { name: '新建项目' })).toBeDisabled();
  fireEvent.click(
    screen.getByRole('button', { name: '填入原文 · 软件采购开通' }),
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: '业务原文' })
      .value,
  ).toContain('年费软件');
  expect(
    screen.getByRole('button', { name: /打开工作台：商品采购/ }),
  ).toBeEnabled();
  expect(screen.queryByText('启动时恢复上次项目')).toBeNull();
  fireEvent.keyDown(window, { key: ',', metaKey: true });
  const settings = within(screen.getByRole('dialog', { name: '设置' }));
  fireEvent.mouseDown(settings.getByRole('tab', { name: '工作台与通用' }), {
    button: 0,
  });
  fireEvent.click(
    await settings.findByRole('switch', { name: '启动时恢复上次项目' }),
  );
  fireEvent.click(settings.getByRole('button', { name: '保存本机偏好' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({ reopenLastProject: true }),
  );
});
