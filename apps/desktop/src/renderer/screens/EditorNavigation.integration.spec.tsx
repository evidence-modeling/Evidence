import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, assert, beforeAll, describe, expect, it, vi } from 'vitest';
import { previewDelivery as livePreviewOf } from '@evidence/runtime';
import {
  applyStoryCatalog,
  authoredStories,
  queryPrograms,
} from '@evidence/model-core';
import { evidenceScene } from '@evidence/model-core/testing';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { chooseOption } from '@evidence/desktop-testing/select';
import { EditorScreen } from './EditorScreen';
import { loadStoryLensScenario } from '../../../tests/fixtures/storyLensCutover';
import { repeatedStoryDelivery } from '../../../tests/fixtures/repeatedStoryDelivery';
import {
  chooseWorkbenchAction,
  closeWorkbenchDialog,
  copyProcurementStory,
  createReadyChainStoryFixture,
  deferred,
  expandNavigatorGroup,
  findGlossary,
  openCanvasFlowReview,
  openGlossaryList,
  openWorkbenchMenu,
  readyCanvas,
  readyEngineeringCanvas,
  readyProject,
  selectStoryTool,
  selectWorkbenchTab,
  showBusiness,
  showEngineering,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';

function storyNavigation() {
  return within(screen.getByRole('navigation', { name: '故事导航' }));
}

function currentStep() {
  return screen
    .getByRole('region', { name: '业务故事' })
    .querySelector<HTMLElement>('[data-story-step][aria-current="step"]');
}

async function locateFromBusinessInbox(title: string) {
  const trigger = storyNavigation().getByRole('button', { name: '完整清单' });
  trigger.focus();
  fireEvent.click(trigger);
  const inbox = await screen.findByRole('dialog', { name: '审阅收件箱' });
  const row = within(inbox).getByText(title).closest('li');
  assert(row);
  fireEvent.click(within(row).getByRole('button', { name: '定位' }));
  await waitFor(() => expect(inbox).not.toBeInTheDocument());
}

async function openBusinessCompanion() {
  await readyCanvas();
  await screen.findByRole('group', { name: '画布工具' });
  return within(
    await screen.findByRole('complementary', { name: '伴随四色图' }),
  );
}

describe('EditorScreen stage navigation', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      value: 1200,
    });
  });

  afterAll(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  });

  it('opens permissions only for the selected query without changing roles', async () => {
    const model = createReadyChainStoryFixture();
    const api = readyProject(model);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await screen.findByRole('heading', { name: model.stories[0]!.title });
    await showEngineering();
    const stories = within(
      storyNavigation().getByRole('region', { name: '故事' }),
    );
    const title = queryPrograms(model)[0]!.title;
    fireEvent.click(stories.getByRole('button', { name: title }));
    const panel = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    expect(
      await panel.findByRole('heading', { level: 1, name: title }),
    ).toBeVisible();
    const read = await panel.findByRole('button', { name: /GET \// });
    if (read.getAttribute('aria-expanded') === 'false') fireEvent.click(read);
    expect(read).toHaveAttribute('aria-expanded', 'true');
    expect(read).toHaveAttribute('aria-current', 'step');
    fireEvent.click(panel.getByRole('button', { name: '查看依据' }));
    const basis = within(panel.getByRole('group', { name: '本句依据' }));
    expect(basis.getByText('明确需求')).toBeVisible();
    fireEvent.click(basis.getByRole('button', { name: /GET \// }));
    const delivery = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    expect(
      await delivery.findByRole('group', { name: /查阅权限 ·/ }),
    ).toBeVisible();
    expect(delivery.queryByText('指定的契约目标已失效。')).toBeNull();
    expect(api.calls.persistence).toHaveLength(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('returns from a receipt source to the same field without writing or invoking HTTP', async () => {
    const api = readyProject(createReadyChainStoryFixture());
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    await selectStoryTool('字段审阅');
    const fields = within(
      await screen.findByRole('dialog', { name: '字段审阅' }),
    );
    const field = fields.getAllByRole('button', { name: /^审阅字段 / })[0]!;
    const name = field.getAttribute('aria-label')!;
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '查看字段来源' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回字段审阅' }),
    );
    const restored = await screen.findByRole('button', { name });
    await waitFor(() => expect(restored).toHaveFocus());
    expect(restored).toHaveAttribute('aria-current', 'true');
    expect(api.calls.persistence).toHaveLength(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('T1 hands off from quick commands to review, delivery and glossary dialogs and restores focus', async () => {
    const model = createReadyChainStoryFixture();
    const api = readyProject(model);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const trigger = screen.getByRole('button', { name: '打开快速命令' });
    trigger.focus();
    for (const [command, title] of [
      [/^审阅记录/, '本故事审阅清单'],
      [/^交付诊断/, '交付中心'],
      [/^打开概念词典/, '业务概念词典'],
      [/^修改意见/, '修改意见'],
    ] as const) {
      fireEvent.click(trigger);
      const palette = await screen.findByRole('dialog', { name: '快速命令' });
      const option = await within(palette).findByRole('option', {
        name: command,
      });
      await waitFor(() =>
        expect(option).not.toHaveAttribute('aria-disabled', 'true'),
      );
      fireEvent.click(option);
      const dialog = await screen.findByRole('dialog', { name: title });
      expect(palette).not.toBeInTheDocument();
      await waitFor(() =>
        expect(dialog).toContainElement(document.activeElement as HTMLElement),
      );
      fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(currentStep()).toHaveAttribute(
        'data-story-step-key',
        'procurement#step-1',
      );
    }

    await showEngineering();
    trigger.focus();
    fireEvent.click(trigger);
    const chainItem = await screen.findByRole('option', {
      name: /^打开链式联调/,
    });
    await waitFor(() =>
      expect(chainItem).not.toHaveAttribute('aria-disabled', 'true'),
    );
    fireEvent.click(chainItem);
    const drawer = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(
      drawer.getByRole('tab', { name: '正向联调', selected: true }),
    ).toBeVisible();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(drawer.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('clears command search before dismissing it and restores focus to the selected occurrence', async () => {
    readyProject(createDesktopStoryFixture());
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const timeline = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const request = timeline.getByRole('button', {
      name: /交付请求/,
      expanded: false,
    });
    fireEvent.click(request);
    await waitFor(() => expect(request).toHaveFocus());
    fireEvent.keyDown(request, { key: 'k', metaKey: true });
    const input = await screen.findByLabelText('搜索命令或业务对象');
    fireEvent.change(input, { target: { value: '双例同屏对照' } });
    await screen.findByRole('option', { name: '对比故事变化点' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(request).toHaveFocus());
    expect(request).toHaveAttribute('aria-expanded', 'true');
    expect(
      storyNavigation().getByRole('button', { current: 'step', name: /^02 / }),
    ).toBeVisible();
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
  });

  it.each([
    ['双例同屏对照', '对比故事变化点', '双例同屏对照'],
    ['聚合生命周期', '查看当前领域生命周期', '领域生命周期'],
  ])(
    'finds %s and disables story commands while viewing it',
    async (query, command, region) => {
      readyProject(createDesktopStoryFixture());
      render(<EditorScreen rootPath="/models/procurement" />);
      await openCanvasFlowReview();
      const trigger = screen.getByRole('button', { name: '打开快速命令' });
      trigger.focus();
      fireEvent.click(trigger);
      const input = await screen.findByLabelText('搜索命令或业务对象');
      fireEvent.change(input, { target: { value: query } });
      fireEvent.click(await screen.findByRole('option', { name: command }));
      const view = await screen.findByRole('region', { name: region });
      await waitFor(() =>
        expect(view).toContainElement(document.activeElement as HTMLElement),
      );

      trigger.focus();
      fireEvent.click(trigger);
      const palette = await screen.findByRole('dialog', { name: '快速命令' });
      for (const name of ['修改意见', '假设违约或超时', command]) {
        expect(within(palette).getByRole('option', { name })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      }
      const search = within(palette).getByLabelText('搜索命令或业务对象');
      fireEvent.change(search, { target: { value: query } });
      fireEvent.keyDown(search, { key: 'Enter' });
      expect(palette).toBeVisible();
      expect(view).toBeInTheDocument();
      fireEvent.keyDown(search, { key: 'Escape' });
      fireEvent.keyDown(search, { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
      fireEvent.click(
        within(view).getByRole('button', { name: /返回故事全景/ }),
      );
      await waitFor(() => expect(trigger).toHaveFocus());
    },
  );

  it('T2 simulates a timeout on the originating request without losing the selected receipt or overwriting a draft', async () => {
    const model = createDesktopStoryFixture();
    const api = readyProject(model);
    const modeling = spyModelingRequests(api);
    const simulate = vi.spyOn(api.story, 'simulate');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const stage = await showStoryDetails();
    const receipt = stage.getByRole('button', {
      name: /交付确认/,
      expanded: false,
    });
    fireEvent.click(receipt);
    const input = screen.getByRole('textbox', { name: '业务场景' });
    const original = '先梳理正常流中的验收凭证';
    fireEvent.change(input, { target: { value: original } });
    const trigger = stage.getByRole('button', { name: '还有其他情况' });
    fireEvent.click(trigger);
    const trial = await stage.findByRole('region', { name: '还有其他情况' });
    await waitFor(() => expect(trial).toHaveFocus());
    fireEvent.click(within(trial).getByRole('button', { name: '超时与违约' }));
    expect(
      within(trial).getByRole('combobox', { name: '履约申请' }),
    ).toHaveTextContent('交付请求');
    expect(simulate).not.toHaveBeenCalled();
    fireEvent.click(
      await within(trial).findByRole('button', {
        name: /^到期仍未/,
      }),
    );
    expect(await within(trial).findByText(/超过履约期限/)).toBeVisible();
    const story = model.stories[0]!;
    expect(simulate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        flowId: story.id,
        stepRef: `${story.id}#${evidenceScene(story).steps[1]!.id}`,
        triggerId: expect.stringMatching(/:missing_confirmation$/),
      }),
    );
    fireEvent.keyDown(trial, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trial).not.toBeInTheDocument();
    expect(receipt).toHaveAttribute('aria-current', 'step');
    expect(receipt).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveValue(original);
    expect(modeling.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('T3 prepares an unsent second example when no comparison exists', async () => {
    const model = createDesktopStoryFixture();
    const api = readyProject(model);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    await selectStoryTool('对比故事变化点');
    const comparison = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    expect(comparison.getByText('暂无可对照的第二例')).toBeVisible();
    fireEvent.click(comparison.getByRole('button', { name: '补写第二例' }));
    expect(screen.queryByRole('region', { name: '双例同屏对照' })).toBeNull();
    const input = screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    expect((input as HTMLTextAreaElement).value).toContain(
      model.stories[0]!.title,
    );
    expect(modeling.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      selection: { flowId: model.stories[0]!.id },
      action: {
        kind: 'prompt',
        review: {
          revision: api.agentMock.liveModel()!.revision,
          target: { kind: 'variation' },
        },
      },
    });
    const action = modeling.starts[0]?.action;
    expect(
      action?.kind === 'prompt' && action.review?.target,
    ).not.toHaveProperty('variationKind');
  });

  it('T3 compares the real direct order and quote-based order quantities and unit prices', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    await screen.findByRole('heading', { name: '直接签约' });
    await selectStoryTool('对比故事变化点');
    const comparison = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    fireEvent.click(
      await comparison.findByRole('checkbox', { name: /只看差异/ }),
    );
    const signing = comparison.getByRole('button', {
      name: /商品订单合同.*角色变化/,
    });
    expect(signing).toHaveAttribute('aria-expanded', 'true');
    const signingRow = signing.closest('article');
    assert(signingRow);
    const quantities = within(
      within(signingRow).getByRole('group', { name: '订购数量' }),
    );
    expect(
      quantities.getByRole('button', {
        name: '直接签约 · 订购数量 · 查看字段',
      }),
    ).toHaveTextContent('3');
    expect(
      quantities.getByRole('button', {
        name: '经询价报价签约 · 订购数量 · 查看字段',
      }),
    ).toHaveTextContent('12');
    const prices = within(
      within(signingRow).getByRole('group', { name: '每件单价' }),
    );
    expect(
      prices.getByRole('button', {
        name: '直接签约 · 每件单价 · 查看字段',
      }),
    ).toHaveTextContent('15.00');
    const price = prices.getByRole('button', {
      name: '经询价报价签约 · 每件单价 · 查看字段',
    });
    expect(price).toHaveTextContent('12.50');
    fireEvent.click(price);
    expect(
      await screen.findByRole('heading', { name: '经询价报价签约' }),
    ).toBeVisible();
    const selectedPrice = await screen.findByRole('button', {
      name: '每件单价',
      pressed: true,
    });
    await waitFor(() => expect(selectedPrice).toHaveFocus());
    expect(selectedPrice.closest('[data-story-field]')).toHaveAttribute(
      'data-story-field',
      'unit_price_minor',
    );
    expect(selectedPrice.closest('[data-story-step]')).toHaveAttribute(
      'data-story-step-key',
      'order-from-quotation#sign',
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回双例同屏对照' }),
    );
    const returned = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    expect(
      await returned.findByRole('button', {
        name: '经询价报价签约 · 每件单价 · 查看字段',
      }),
    ).toHaveFocus();
    expect(returned.getByRole('checkbox', { name: /只看差异/ })).toBeChecked();
    const focus = returned.getByRole('combobox', { name: '聚焦步骤' });
    chooseOption(focus, /主例第 1 步 · 商品订单合同/);
    expect(
      returned.getByText('商品订单合同：订购数量、每件单价等 4 个字段不同。'),
    ).toBeVisible();
    chooseOption(focus, /主例第 2 步 · 货款支付申请/);
    await waitFor(() => expect(focus).toHaveFocus());
    const user = userEvent.setup();
    returned.getByRole('button', { name: '讨论这一步' }).focus();
    await user.tab({ shift: true });
    expect(returned.getByRole('button', { name: '起草方案' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '共用履约凭证' }),
    );
    const input = screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    expect((input as HTMLTextAreaElement).value).toContain(
      '对照例：经询价报价签约',
    );
    expect(modeling.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      selection: {
        flowId: document.stories.find(({ title }) => title === '直接签约')!.id,
        stepRef: 'direct-order#bill',
      },
      action: {
        kind: 'prompt',
        text: expect.stringContaining('对照例：经询价报价签约'),
        review: {
          revision: api.agentMock.liveModel()!.revision,
          target: {
            kind: 'comparison',
            variationKind: 'roleify_and_invert_dependency',
            comparisonStepRef: 'order-from-quotation#bill',
            comparisonFlowId: document.stories.find(
              ({ title }) => title === '经询价报价签约',
            )!.id,
          },
        },
      },
    });
  });

  it.each([
    { option: '全部差异', button: '讨论差异' },
    {
      option: '主例第 2 步 · 货款支付申请',
      button: '讨论这一步',
      stepRef: 'direct-order#bill',
      comparisonStepRef: 'order-from-quotation#bill',
    },
  ])(
    'T3 opens unsent, read-only discussion for $option',
    async ({ option, button, stepRef, comparisonStepRef }) => {
      const { document } = await loadStoryLensScenario('normal');
      const api = readyProject(document);
      const modeling = spyModelingRequests(api);
      render(<EditorScreen rootPath="/models/procurement" />);
      await openCanvasFlowReview(/^直接签约$/);
      await selectStoryTool('对比故事变化点');
      const comparison = within(
        await screen.findByRole('region', { name: '双例同屏对照' }),
      );
      chooseOption(
        await comparison.findByRole('combobox', { name: '聚焦步骤' }),
        option,
      );
      expect(comparison.getByText('仅讨论，不修改模型')).toBeVisible();
      fireEvent.click(comparison.getByRole('button', { name: button }));
      const input = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: '业务场景',
      });
      expect(input.value).toContain('不要修改模型');
      if (stepRef) {
        expect(input.value).toContain(stepRef);
        expect(input.value).toContain(comparisonStepRef);
      } else {
        expect(input.value).not.toContain('主例步骤：');
      }
      expect(modeling.starts).toHaveLength(0);
      expect(api.calls.persistence).toHaveLength(0);

      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const request = modeling.starts[0]!;
      expect(request.mode).toBe('R');
      expect(request.selection).toEqual({ flowId: 'direct-order', stepRef });
      const action = request.action;
      assert(action.kind === 'prompt');
      expect(action.review).toEqual({
        revision: api.agentMock.liveModel()!.revision,
        target: {
          kind: 'comparison',
          comparisonFlowId: 'order-from-quotation',
          ...(comparisonStepRef && { comparisonStepRef }),
        },
      });
      expect(api.calls.persistence).toHaveLength(0);
    },
  );

  it('restores the right comparison field and shows unavailable if the runtime disconnects', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    const startSession = vi.spyOn(api.chainDebug, 'startSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    const compare = vi.spyOn(api.story, 'compare');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview(/^直接签约$/);
    await selectStoryTool('对比故事变化点');
    const view = await screen.findByRole('region', { name: '双例同屏对照' });
    const label = '经询价报价签约 · 查词典 · 每件单价';
    const source = await within(view).findByRole('button', { name: label });
    source.focus();
    fireEvent.click(source);
    const glossary = within(await findGlossary());
    expect(glossary.getByRole('heading', { name: '每件单价' })).toBeVisible();
    const currentSource = glossary
      .getByText('当前来源', { exact: true })
      .closest('li');
    expect(currentSource).toHaveTextContent('经询价报价签约');
    closeWorkbenchDialog('业务概念词典');
    const returned = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    await waitFor(() =>
      expect(returned.getByRole('button', { name: label })).toHaveFocus(),
    );
    expect(
      returned.getByRole('button', {
        name: '经询价报价签约 · 每件单价 · 查看字段',
      }),
    ).toHaveTextContent('12.50');
    expect(
      returned.getByRole('button', { name: '直接签约 · 每件单价 · 查看字段' }),
    ).toHaveTextContent('15.00');
    expect(
      returned.getByRole('radio', { name: '全部 7', checked: true }),
    ).toBeVisible();
    expect(compare).toHaveBeenCalledOnce();

    act(() => api.disconnectRuntime());
    const unavailable = within(
      screen.getByRole('region', { name: '双例同屏对照' }),
    );
    expect(unavailable.getByRole('alert')).toHaveTextContent(
      '当前工作区不可用，无法读取双例比较。',
    );
    expect(unavailable.queryByText('此范围没有对应步骤')).toBeNull();
    expect(unavailable.queryByRole('radio', { name: '全部 0' })).toBeNull();
    expect(unavailable.queryByRole('article')).toBeNull();
    expect(unavailable.queryByRole('button', { name: '重试' })).toBeNull();
    expect(
      unavailable.getByRole('button', { name: '起草方案' }),
    ).toBeDisabled();
    expect(
      unavailable.getByRole('button', { name: '讨论差异' }),
    ).toBeDisabled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(compare).toHaveBeenCalledOnce();
    expect(startSession).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('looks up the authored field in business and engineering views without changing the story step', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview(/^直接签约$/);
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'direct-order#sign',
    );
    await selectStoryTool('字段审阅');
    const audit = within(
      await screen.findByRole('dialog', { name: '字段审阅' }),
    );
    const label = '审阅字段 订单总价';
    const field = await audit.findByRole('button', { name: label });
    field.focus();
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: '查词典' }));
    const glossary = within(await findGlossary());
    const termHeading = glossary.getByRole('heading', {
      name: '订单总价',
    });
    await waitFor(() => expect(termHeading).toHaveFocus());
    closeWorkbenchDialog('业务概念词典');
    const returned = within(
      await screen.findByRole('dialog', { name: '字段审阅' }),
    );
    await waitFor(() =>
      expect(returned.getByRole('button', { name: label })).toHaveFocus(),
    );
    fireEvent.keyDown(returned.getByRole('button', { name: label }), {
      key: 'Escape',
    });
    await showEngineering();
    const xray = within(
      await screen.findByRole('region', { name: '工程契约 X 光' }),
    );
    const lookup = await xray.findByRole('button', {
      name: '查词典 · 订单总价',
    });
    lookup.focus();
    fireEvent.click(lookup);
    expect(
      within(await findGlossary()).getByRole('heading', {
        name: '订单总价',
      }),
    ).toBeVisible();
    closeWorkbenchDialog('业务概念词典');
    await waitFor(() => expect(lookup).toHaveFocus());
    expect(
      globalThis.document.querySelector('[data-workbench-lens="engineering"]'),
    ).toBeTruthy();
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'direct-order#sign',
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it.each(['none', 'source', 'author', 'duplicate'] as const)(
    'resolves the engineering case only for the exact repeated occurrence (%s)',
    async (alteration) => {
      const { document, analysis } = repeatedStoryDelivery(alteration);
      const api = readyProject(document);
      vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
        async ({ revision }) => ({
          success: true,
          analysis: { ...analysis, revision },
        }),
      );
      const invoke = vi.spyOn(api.chainDebug, 'invoke');
      render(<EditorScreen rootPath="/models/procurement" />);
      await showEngineering();
      const story = within(
        await screen.findByRole('region', { name: '业务故事' }),
      );
      for (const [activity, stepRef] of [
        ['首次发起', 'late#1'],
        ['再次发起', 'late#3'],
      ] as const) {
        const summary = await story.findByRole('button', {
          name: new RegExp(activity),
          expanded: false,
        });
        fireEvent.click(summary);
        expect(summary).toHaveAttribute('aria-current', 'step');
        const selected = currentStep();
        assert(selected);
        expect(selected).toHaveAttribute('data-story-step-key', stepRef);
        const step = within(selected);
        const xray = within(
          await step.findByRole('region', { name: '工程契约 X 光' }),
        );
        const request = xray.getByRole('button', { name: '请求与响应' });
        if (alteration === 'duplicate' && stepRef === 'late#3') {
          expect(request).toBeDisabled();
        } else {
          await waitFor(() => expect(request).toBeEnabled());
        }
        fireEvent.mouseDown(xray.getByRole('tab', { name: '权限与履约' }), {
          button: 0,
        });
        const negative = { name: '禁止其他角色发起 · HTTP 403' };
        if (alteration === 'none' && stepRef === 'late#3') {
          expect(await xray.findByRole('button', negative)).toBeVisible();
        } else {
          expect(xray.queryByRole('button', negative)).toBeNull();
        }
      }
      expect(invoke).not.toHaveBeenCalled();
      expect(api.calls.persistence).toHaveLength(0);
    },
  );

  it('returns through a nested glossary and contract to the exact procurement call, focus, filter and draft', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview(/^直接签约$/);
    const start = vi.spyOn(api.chainDebug, 'startSession');
    const draft = '先问清两次签约的已付金额';
    fireEvent.change(
      await screen.findByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: draft },
      },
    );
    await waitFor(() =>
      expect(currentStep()).toHaveAttribute(
        'data-story-step-key',
        'direct-order#sign',
      ),
    );
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    const delivery = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    selectWorkbenchTab('OpenAPI 3.1 契约');
    fireEvent.click(await delivery.findByRole('radio', { name: '按接口' }));
    const search = delivery.getByRole('searchbox', { name: '搜索契约' });
    fireEvent.change(search, { target: { value: '支付' } });
    fireEvent.click(
      await delivery.findByRole('button', {
        name: 'POST /commodity-orders/{contractId}/payment/confirmation',
      }),
    );
    fireEvent.click(
      await delivery.findByRole('button', {
        name: /^直接签约 .*direct-order#pay$/,
      }),
    );
    expect(delivery.getByLabelText('HAL 响应体')).toHaveTextContent('4500');
    const example = /^经询价报价签约 .*order-from-quotation#pay$/;
    fireEvent.click(await delivery.findByRole('button', { name: example }));
    expect(delivery.getByLabelText('HAL 响应体')).toHaveTextContent('15000');
    const lookup = await delivery.findByRole('button', {
      name: '词典：paid_minor',
    });
    lookup.focus();
    fireEvent.click(lookup);
    expect(
      within(await findGlossary()).getByRole('heading', {
        name: '已付货款',
      }),
    ).toBeVisible();
    const name = /^查看契约 · 故事 · 经询价报价签约/;
    const nested = await within(await findGlossary()).findByRole('button', {
      name,
    });
    nested.focus();
    fireEvent.click(nested);
    const inner = await screen.findByRole('dialog', { name: '交付中心' });
    expect(await within(inner).findByLabelText('HAL 响应体')).toHaveTextContent(
      '15000',
    );
    fireEvent.keyDown(inner, { key: 'e', metaKey: true });
    const back = within(await findGlossary());
    await waitFor(() =>
      expect(back.getByRole('button', { name })).toHaveFocus(),
    );
    closeWorkbenchDialog('业务概念词典');
    const returned = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    expect(
      returned.getByRole('tab', { name: 'OpenAPI 3.1 契约', selected: true }),
    ).toBeVisible();
    expect(returned.getByRole('searchbox', { name: '搜索契约' })).toHaveValue(
      '支付',
    );
    expect(await returned.findByLabelText('HAL 响应体')).toHaveTextContent(
      '15000',
    );
    await waitFor(() =>
      expect(
        returned.getByRole('button', { name: '词典：paid_minor' }),
      ).toHaveFocus(),
    );
    closeWorkbenchDialog('交付中心');
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'direct-order#sign',
    );
    expect(
      screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
    ).toHaveValue(draft);
    expect(start).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('opens the exact procurement verification fields from support, search, and quick commands', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    await screen.findByRole('heading', { name: '直接签约' });
    const rail = storyNavigation();
    expandNavigatorGroup('支撑域');
    const supporting = within(rail.getByRole('region', { name: '支撑域' }));
    const expectField = async (name: string, sequence: string) => {
      const review = await screen.findByRole('region', { name: '业务故事' });
      expect(
        within(review).getByRole('heading', { name: '直接签约' }),
      ).toBeVisible();
      const field = () =>
        review.querySelector(
          'tr[data-story-field="' + name + '"][aria-current="true"]',
        );
      await waitFor(() =>
        expect(
          field()?.querySelector('button[aria-pressed="true"]'),
        ).toHaveFocus(),
      );
      expect(field()?.closest('[data-story-step]')).toHaveAttribute(
        'data-story-step',
        sequence,
      );
    };

    const payment = supporting.getByRole('button', { name: '快捷支付渠道' });
    expect(payment).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(payment);
    const proof = supporting.getByRole('button', {
      name: '支付凭证',
    });
    proof.focus();
    fireEvent.click(proof);
    const paymentDialog = await screen.findByRole('dialog', {
      name: '快捷支付渠道 · 支付凭证',
    });
    fireEvent.click(
      within(paymentDialog).getByRole('button', { name: '关闭' }),
    );
    await waitFor(() => expect(proof).toHaveFocus());
    fireEvent.click(proof);
    const paymentSources = within(
      await screen.findByRole('dialog', { name: '快捷支付渠道 · 支付凭证' }),
    );
    expect(paymentSources.getByText(/模型只关联了凭证/)).toBeVisible();
    expect(
      paymentSources.getByRole('button', {
        name: /经询价报价签约.*渠道支付凭证编号.*候选字段/,
      }),
    ).toBeVisible();
    fireEvent.click(
      paymentSources.getByRole('button', {
        name: /直接签约.*第 3 步.*渠道支付凭证编号.*候选字段/,
      }),
    );
    await expectField('payment_proof_id', '3');

    const search = rail.getByRole('searchbox');
    fireEvent.change(search, { target: { value: '仓储履约服务' } });
    const warehouse = within(
      await rail.findByRole('region', { name: '支撑域 · 仓储履约服务' }),
    );
    fireEvent.click(
      warehouse.getByRole('button', {
        name: /直接签约.*第 5 步.*仓储发货单编号.*仓储履约服务.*发货单/,
      }),
    );
    await expectField('dispatch_note_id', '5');

    fireEvent.click(screen.getByRole('button', { name: '打开快速命令' }));
    const command = await screen.findByLabelText('搜索命令或业务对象');
    fireEvent.change(command, { target: { value: '电子发票' } });
    fireEvent.click(
      await screen.findByRole('option', {
        name: /直接签约.*第 7 步.*电子发票号码.*税务开票服务/,
      }),
    );
    await expectField('invoice_number', '7');
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps a credential with no observed fields searchable as a read-only preview', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const sources = authoredStories(document);
    for (const story of sources)
      for (const scene of story.scenes)
        for (const step of scene.steps)
          if ('values' in step && step.values)
            delete step.values.payment_proof_id;
    applyStoryCatalog(document, sources);
    const api = readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    await screen.findByRole('heading', { name: '直接签约' });
    const rail = storyNavigation();
    fireEvent.change(rail.getByRole('searchbox'), {
      target: { value: '支付凭证' },
    });
    fireEvent.click(
      await rail.findByRole('button', {
        name: /快捷支付渠道 · 支付凭证.*只读/,
      }),
    );
    const preview = within(
      await screen.findByRole('dialog', { name: '快捷支付渠道 · 支付凭证' }),
    );
    expect(preview.getByText('暂无可定位的故事字段。')).toBeVisible();
    expect(preview.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(preview.getByRole('button', { name: '关闭' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: '直接签约' }),
    ).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps the balance call when opening review and changing lenses after selecting the deposit', async () => {
    const model = createDesktopStoryFixture();
    const template = model.stories[0]!;
    template.scenes[0]!.steps.splice(2);
    evidenceScene(template).steps[1]!.activity = '申请付款';
    model.stories.unshift({
      id: 'installments',
      type: 'story',
      title: '分次付款',
      inputs: {},
      provenance: 'simulation',
      scenes: ['deposit', 'balance'].map((id) => ({
        id,
        title: id === 'deposit' ? '定金' : '尾款',
        steps: [{ kind: 'reference', storyRef: template.id, id, bindings: {} }],
      })),
    });
    model.assumptions = [
      {
        id: 'payment-date',
        type: 'assumption',
        category: 'deadline_and_breach',
        status: 'ai_assumed',
        impact: 'high',
        summary: '核对尾款期限',
        rationale: '尾款由采购方确认',
        currentChoice: '周三付清',
        alternatives: [
          { id: 'friday', label: '周五付清', businessEffect: '增加两天' },
        ],
        targetRefs: [{ storyId: 'installments', stepId: 'balance#step-2' }],
      },
    ];
    const api = readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await screen.findByRole('heading', { name: '分次付款' });
    const rail = storyNavigation();
    fireEvent.click(rail.getByRole('button', { name: /02.*申请付款/ }));
    expect(currentStep()).not.toHaveTextContent('核对尾款期限');
    await locateFromBusinessInbox('核对尾款期限');
    const balance = () =>
      rail.getByRole('button', { name: /04.*申请付款/, current: 'step' });
    await waitFor(() => expect(balance()).toBeVisible());
    expect(currentStep()).toHaveTextContent('核对尾款期限');
    await showEngineering();
    expect(currentStep()).toHaveTextContent('balance#step-2');
    await showBusiness();
    expect(balance()).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('N4 prioritizes assumptions and opens the remaining dispute in its own flow', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    const alternate = copyProcurementStory(
      primary,
      'second-procurement',
      '另一条采购履约流',
    );
    model.stories.push(alternate);
    model.assumptions = [
      {
        type: 'assumption',
        id: 'assumption.signing',
        category: 'pre_contract_boundary',
        status: 'ai_assumed',
        impact: 'high',
        summary: '签署即生效',
        currentChoice: '双方签署时生效',
        rationale: '材料未明示生效条件。',
        alternatives: [
          {
            id: 'deposit',
            label: '付定金后生效',
            businessEffect: '签署与生效分开。',
          },
        ],
        targetRefs: [
          { storyId: primary.id, stepId: evidenceScene(primary).steps[0]!.id },
        ],
      },
    ];
    model.disputes = [
      {
        type: 'dispute_playback',
        id: 'dispute.second-procurement',
        title: '核对另一条采购流的签署时点',
        challengerRole: '财务',
        claim: '采购协议的签署时点待复核。',
        evidenceChain: [
          {
            stepRef: {
              storyId: alternate.id,
              stepId: evidenceScene(alternate).steps[0]!.id,
            },
            evidenceLabel: '采购协议',
            proofField: 'asOf',
            explanation: '核对签署时点。',
          },
        ],
        verdict: '以原始采购协议为准。',
        status: 'gap_reported',
      },
    ];
    const disputeTitle = model.disputes[0]!.title;
    readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview(/^采购履约流$/);
    const top = within(screen.getByRole('banner', { name: '工作台顶栏' }));
    const businessNav = storyNavigation();
    const confirmation = await businessNav.findByRole('button', {
      name: '待确认 2',
      expanded: false,
    });
    fireEvent.click(confirmation);
    await showEngineering();
    expect(confirmation).toHaveAttribute('aria-expanded', 'true');
    expect(top.getByRole('button', { name: '待核实假设 1' })).toBeVisible();
    showBusiness();
    expect(confirmation).toHaveAccessibleName('待确认 2');
    const commandTrigger = top.getByRole('button', { name: '打开快速命令' });
    commandTrigger.focus();
    fireEvent.click(commandTrigger);
    const palette = within(
      await screen.findByRole('dialog', { name: '快速命令' }),
    );
    expect(
      palette.getByRole('option', { name: /处理下一项待确认/ }),
    ).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(
      palette.getByRole('option', { name: '收件箱 · 待确认与待讨论' }),
    );
    const allReviews = await screen.findByRole('dialog', {
      name: '审阅收件箱',
    });
    expect(allReviews).toHaveTextContent('签署即生效');
    expect(allReviews).toHaveTextContent(disputeTitle);
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
    await waitFor(() =>
      expect(allReviews).toContainElement(
        document.activeElement as HTMLElement,
      ),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(commandTrigger).toHaveFocus());

    fireEvent.click(top.getByRole('button', { name: '待核实假设 1' }));
    const assumption = await screen.findByRole('article', {
      name: '签署即生效',
    });
    await waitFor(() => expect(assumption).toHaveFocus());
    const review = within(screen.getByRole('region', { name: '业务故事' }));
    expect(
      review.getByRole('button', { name: /本故事待确认 1 项/ }),
    ).toBeVisible();
    expect(review.queryByRole('navigation', { name: '争议待核对' })).toBeNull();
    fireEvent.click(
      within(assumption).getByRole('button', { name: '确认业务口径' }),
    );
    await waitFor(() =>
      expect(
        review.getByRole('article', { name: '签署即生效' }),
      ).toHaveAttribute('data-pending', 'false'),
    );
    expect(confirmation).toHaveAccessibleName('待确认 1');
    expect(top.queryByRole('button', { name: /^待核实假设/ })).toBeNull();
    const more = openWorkbenchMenu();
    expect(
      more.queryByRole('menuitem', { name: /^待核实假设|工程视角/ }),
    ).toBeNull();
    fireEvent.keyDown(more.getByRole('menuitem', { name: '打开设置' }), {
      key: 'Escape',
    });
    await showEngineering();
    const inbox = within(
      storyNavigation().getByRole('region', { name: '待确认' }),
    );
    expect(
      await review.findByRole('button', { name: /已审阅 1\/1/ }),
    ).toBeVisible();
    expect(inbox.queryByRole('button', { name: /签署即生效/ })).toBeNull();
    fireEvent.click(inbox.getByRole('button', { name: /核对另一条采购流/ }));
    await screen.findByRole('navigation', { name: '故事导航' });
    expect(top.getByRole('button', { name: '更多工作台操作' })).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: alternate.title }),
    ).toBeVisible();
    const alternateReview = within(
      screen.getByRole('region', { name: '业务故事' }),
    );
    const card = await alternateReview.findByRole('article', {
      name: disputeTitle,
    });
    const step = card.closest('[data-story-step]')!;
    const toggle = within(step as HTMLElement).getByRole('button', {
      expanded: true,
    });
    await waitFor(() => expect(card).toHaveFocus());
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await locateFromBusinessInbox(disputeTitle);
    const reopened = await alternateReview.findByRole('article', {
      name: disputeTitle,
    });
    await waitFor(() => expect(reopened).toHaveFocus());
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(within(reopened).getByRole('button', { name: '确认举证' }));
    await waitFor(() => {
      expect(
        alternateReview.getByRole('article', { name: disputeTitle }),
      ).toHaveAttribute('data-pending', 'false');
      expect(
        alternateReview.queryByRole('navigation', { name: '争议待核对' }),
      ).toBeNull();
    });
    await showEngineering();
    expect(
      await alternateReview.findByRole('button', { name: /已审阅 1\/1/ }),
    ).toBeVisible();
    const engineeringRail = storyNavigation();
    expect(
      engineeringRail.getByRole('region', { name: '待确认' }),
    ).toHaveTextContent('暂无待确认项');
    await selectStoryTool('审阅记录');
    const records = within(
      await screen.findByRole('dialog', { name: '本故事审阅清单' }),
    );
    fireEvent.click(records.getByRole('button', { name: '定位' }));
    const processed = await alternateReview.findByRole('article', {
      name: disputeTitle,
    });
    await waitFor(() => expect(processed).toHaveFocus());
    expect(processed).toHaveAttribute('data-pending', 'false');
  });

  it('N1 keeps inbox scroll and focuses only the last requested item after a late projection', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    const alternate = copyProcurementStory(
      primary,
      'zz-review',
      '另一条待确认流程',
    );
    model.stories.push(alternate);
    model.assumptions = [
      { owner: primary, title: '付款口径' },
      { owner: primary, title: '同一步另一项口径' },
      { owner: alternate, title: '交付口径' },
    ].map(({ owner, title }, index) => ({
      type: 'assumption',
      id: 'assumption.review-' + index,
      category: 'pre_contract_boundary',
      status: 'ai_assumed',
      impact: 'high',
      summary: title,
      currentChoice: '当前约定',
      rationale: '待确认的合同条件。',
      alternatives: [
        {
          id: 'deposit',
          label: '付定金后生效',
          businessEffect: '签署与生效分开。',
        },
      ],
      targetRefs: [
        { storyId: owner.id, stepId: evidenceScene(owner).steps[0]!.id },
      ],
    }));
    const api = readyProject(model);
    const pending = deferred<void>();
    const read = api.story.read;
    const readStory = vi
      .spyOn(api.story, 'read')
      .mockImplementation(async (input) => {
        if (input.flowId === alternate.id) await pending.promise;
        return read(input);
      });
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const rail = storyNavigation();
    const scroller = rail.getByRole('region', {
      name: '收件箱',
    }).parentElement!;
    fireEvent.click(
      rail.getByRole('button', { name: /^待确认 /, expanded: false }),
    );
    await locateFromBusinessInbox('付款口径');
    const payment = () => screen.getByRole('article', { name: '付款口径' });
    await waitFor(() => expect(payment()).toHaveFocus());
    scroller.scrollTop = 120;
    await locateFromBusinessInbox('交付口径');
    await waitFor(() =>
      expect(readStory).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: alternate.id }),
      ),
    );
    const lateRead =
      readStory.mock.results[
        readStory.mock.calls.findIndex(
          ([input]) => input.flowId === alternate.id,
        )
      ]!;
    await locateFromBusinessInbox('同一步另一项口径');
    await waitFor(() =>
      expect(
        screen.getByRole('article', { name: '同一步另一项口径' }),
      ).toHaveFocus(),
    );
    await locateFromBusinessInbox('付款口径');
    await waitFor(() => expect(payment()).toHaveFocus());
    await act(async () => {
      pending.resolve();
      await expect(lateRead.value).resolves.toMatchObject({
        flow: { flowId: alternate.id },
      });
    });
    expect(payment()).toHaveFocus();
    expect(scroller).toBeInTheDocument();
    expect(scroller.scrollTop).toBe(120);
    await showEngineering();
    const engineeringRail = storyNavigation();
    const inbox = within(
      engineeringRail.getByRole('region', { name: '待确认' }),
    );
    expect(inbox.getByRole('button', { name: /付款口径/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    expect(
      inbox.getByRole('button', { name: /同一步另一项口径/ }),
    ).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('article', { name: '交付口径' })).toBeNull();
  });

  it('selects and reveals the money field on the requested source occurrence across lenses', async () => {
    const model = createDesktopStoryFixture();
    const story = model.stories[0]!;
    const first = evidenceScene(story).steps[0]!;
    const contract = model.entities.find(({ id }) => id === first.objectRef)!;
    contract.attributes!.push({
      name: 'paid',
      label: '付款金额',
      meaning: '合同约定的金额',
      valueType: 'money',
      required: true,
    });
    first.values.paid = { currency: 'CNY', minorUnits: 1280012 };
    model.stories.push({
      id: 'repeat',
      title: '两笔采购',
      type: 'story',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'both',
          title: '签约',
          steps: ['first', 'again'].map((id) => ({
            kind: 'reference',
            id,
            storyRef: story.id,
            bindings: {},
            overrides:
              id === 'first'
                ? {
                    steps: {
                      [first.id]: {
                        values: {
                          paid: { currency: 'CNY', minorUnits: 540000 },
                        },
                      },
                    },
                  }
                : undefined,
          })),
        },
      ],
    });
    const api = readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const rail = storyNavigation();
    expect(rail.queryByRole('combobox', { name: '流程类型' })).toBeNull();
    expect(rail.queryByRole('button', { name: '仅未就绪' })).toBeNull();
    fireEvent.click(rail.getByRole('button', { name: '筛选故事' }));
    expect(rail.getByRole('button', { name: '仅未就绪' })).toBeVisible();
    expect(rail.queryByRole('combobox', { name: '流程类型' })).toBeNull();
    const stories = within(rail.getByRole('region', { name: '故事' }));
    expect(stories.getByRole('button', { name: story.title })).toBeVisible();
    expect(
      stories.getByRole('button', { name: '两笔采购', expanded: true }),
    ).toBeVisible();
    const search = rail.getByRole('searchbox');
    search.focus();
    fireEvent.change(search, { target: { value: '12800.12' } });
    const later = rail.getByRole('button', {
      name: /付款金额.*12,800\.12.*第 4 步/,
    });
    fireEvent.click(later);
    const chosen = () =>
      screen.getByRole('button', { name: /^付款金额/, pressed: true });
    await waitFor(() => expect(chosen()).toHaveFocus());
    expect(chosen()).toHaveTextContent('付款金额');
    expect(screen.getByLabelText('付款金额的字段依据')).toHaveTextContent(
      '12,800.12',
    );
    expect(chosen().closest('tr')).toHaveTextContent('1280012');
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'again#step-1',
    );
    fireEvent.click(screen.getByRole('button', { name: '查看依据' }));
    const basis = screen.getByRole('group', { name: '本句依据' });
    expect(basis).toHaveTextContent('again#step-1');
    expect(basis).not.toHaveTextContent('first#step-1');
    showBusiness();
    expect(chosen()).toHaveAccessibleName(/^付款金额/);
    expect(chosen()).toHaveTextContent('12,800.12');
    expect(chosen()).not.toHaveTextContent('minorUnits');
    const graph = await openBusinessCompanion();
    const card = await graph.findByRole('button', { name: /^采购协议（/ });
    const stage = card.closest('.react-flow')!;
    const world = () =>
      [...stage.querySelectorAll<HTMLElement>('.react-flow__node')].map(
        (node) => [node.dataset.id, node.style.transform],
      );
    const before = world();
    const readingScroll = chosen().closest<HTMLElement>('[data-story-scroll]')!;
    readingScroll.scrollTop = 120;
    await waitFor(() =>
      expect(card).toHaveAttribute('data-evidence-path', 'true'),
    );
    const pane = stage.querySelector('.react-flow__pane')!;
    fireEvent.click(pane);
    expect(card).not.toHaveAttribute('data-evidence-path');
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'again#step-1',
    );
    fireEvent.click(chosen());
    fireEvent.click(
      screen.getByRole('button', { name: /付款金额.*12,800\.12/ }),
    );
    await waitFor(() =>
      expect(card).toHaveAttribute('data-evidence-path', 'true'),
    );
    await selectStoryTool('字段审阅');
    const fieldReview = within(
      await screen.findByRole('dialog', { name: '字段审阅' }),
    );
    const paid = fieldReview.getByRole('button', { name: '审阅字段 付款金额' });
    fireEvent.keyDown(paid, { key: 'ArrowDown' });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '查看字段来源' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回字段审阅' }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '审阅字段 付款金额' }),
      ).toHaveFocus(),
    );
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'again#step-1',
    );
    expect(world()).toEqual(before);
    expect(chosen().closest('[data-story-scroll]')).toBe(readingScroll);
    expect(readingScroll.scrollTop).toBe(120);
    const business = storyNavigation();
    fireEvent.change(business.getByRole('searchbox'), {
      target: { value: '付款金额' },
    });
    const repeated = within(business.getByRole('region', { name: '两笔采购' }));
    fireEvent.click(
      repeated.getByRole('button', { name: /付款金额.*第 1 步/ }),
    );
    expect(
      screen
        .getByRole('button', { name: /付款金额.*5,400\.00/, pressed: true })
        .closest('[data-story-step]'),
    ).toHaveAttribute('data-story-step-key', 'first#step-1');
    expect(
      screen.getByRole('button', {
        name: /付款金额.*5,400\.00/,
        pressed: true,
      }),
    ).toHaveFocus();
    await showEngineering();
    const engineering = storyNavigation();
    fireEvent.change(engineering.getByRole('searchbox'), {
      target: { value: 'expired_at' },
    });
    const source = within(
      engineering.getByRole('region', { name: story.title }),
    );
    fireEvent.click(source.getByRole('button', { name: /截止时间.*第 2 步/ }));
    const detail = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    await detail.findByRole('heading', { name: story.title });
    const field = await detail.findByRole('button', {
      pressed: true,
      name: '截止时间',
    });
    await waitFor(() => expect(field).toHaveFocus());
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      `${story.id}#${evidenceScene(story).steps[1]!.id}`,
    );
    expect(field.closest('tr')).toHaveTextContent('expired_at');
    expect(field.closest('tr')).toHaveTextContent(
      String(evidenceScene(story).steps[1]!.values.expired_at),
    );
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('shares field search with quick commands and restores the step when reopening a flow', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    const alternate = copyProcurementStory(
      primary,
      'zz-alternate',
      '另一个采购故事',
    );
    evidenceScene(alternate).steps[1]!.values = {};
    model.stories.push(alternate);
    readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const rail = storyNavigation();
    const review = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    await review.findByRole('heading', { name: primary.title });
    const search = rail.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'expired_at' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    const field = () =>
      screen.queryByRole('button', { name: '截止时间', pressed: true });
    await waitFor(() => expect(field()).toHaveFocus());
    expect(field()?.closest('[data-story-field]')).toHaveAttribute(
      'data-story-field',
      'expired_at',
    );
    expect(field()?.closest('[data-story-step]')).toHaveAttribute(
      'data-story-step',
      '2',
    );

    expect(search).toHaveValue('');
    const stories = within(rail.getByRole('region', { name: '故事' }));
    fireEvent.click(stories.getByRole('button', { name: alternate.title }));
    await screen.findByRole('heading', { name: alternate.title });
    expect(currentStep()).toHaveAttribute('data-story-step', '1');
    fireEvent.click(stories.getByRole('button', { name: primary.title }));
    await screen.findByRole('heading', { name: primary.title });
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'procurement#step-2',
    );
    expect(
      stories.getByRole('button', { name: /^02 /, current: 'step' }),
    ).toBeVisible();
    expect(field()).toBeNull();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: 'expired_at' },
    });
    const results = within(screen.getByRole('group', { name: '流程与步骤' }));
    fireEvent.click(
      results.getByRole('option', { name: /截止时间.*采购履约流.*第 2 步/ }),
    );
    await waitFor(() => expect(field()).toHaveFocus());
    expect(field()?.closest('[data-story-field]')).toHaveAttribute(
      'data-story-field',
      'expired_at',
    );
    expect(currentStep()).toHaveAttribute(
      'data-story-step-key',
      'procurement#step-2',
    );
  });

  it('opens one glossary above the same canvas and remains available with the graph closed', async () => {
    const api = readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    const viewport = container.querySelector('[data-region="canvas-viewport"]');
    expect(viewport).toBeInTheDocument();
    const graph = within(
      screen.getByRole('complementary', { name: '伴随四色图' }),
    );
    const trigger = graph.getByRole('button', {
      name: '概念词典',
    });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await findGlossary();
    const glossary = within(dialog);
    expect(glossary.getByRole('searchbox', { name: '搜索词典' })).toBeVisible();
    expect(glossary.queryByRole('table', { name: '业务对象列表' })).toBeNull();
    expect(glossary.queryByRole('button', { name: '导出 CSV' })).toBeNull();
    expect(container.querySelector('[data-region="canvas-viewport"]')).toBe(
      viewport,
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    fireEvent.click(graph.getByRole('button', { name: '关闭伴随图' }));
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    const shiftedGlossary = {
      key: '1',
      code: 'Digit1',
      ctrlKey: true,
      shiftKey: true,
    };
    fireEvent.keyDown(window, shiftedGlossary);
    expect(screen.queryByRole('dialog', { name: '业务概念词典' })).toBeNull();
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', ctrlKey: true });
    const keyboardDialog = await findGlossary();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.keyDown(keyboardDialog, shiftedGlossary);
    expect(keyboardDialog).toBeVisible();
    fireEvent.keyDown(keyboardDialog, {
      key: '1',
      code: 'Digit1',
      ctrlKey: true,
    });
    await waitFor(() => expect(keyboardDialog).not.toBeInTheDocument());
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps lookup and list queries independent and ignores Enter during Chinese composition', async () => {
    const { document } = await loadStoryLensScenario('normal');
    readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = within(await findGlossary());
    const index = within(
      glossary.getByRole('navigation', { name: '概念索引' }),
    );
    expect(index.getByRole('status')).toHaveTextContent('88 个词条');
    fireEvent.click(index.getByRole('button', { name: '商品订单合同' }));
    const search = glossary.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(search, { target: { value: 'expired_at' } });
    const hostMatches = index.getAllByRole('button', { name: /^截止时间/ });
    expect(hostMatches).toHaveLength(5);
    expect(
      index.getByRole('button', { name: /^截止时间.*货款支付申请/ }),
    ).toBeVisible();
    expect(
      index.getByRole('button', { name: /^截止时间.*交付申请/ }),
    ).toBeVisible();
    search.focus();
    fireEvent.compositionStart(search);
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(search).toHaveFocus();
    expect(
      glossary.getByRole('heading', { name: '商品订单合同' }),
    ).toBeVisible();
    fireEvent.compositionEnd(search);
    fireEvent.keyDown(search, { key: 'Enter' });
    const selected = index.getByRole('button', { current: 'page' });
    expect(selected).toHaveTextContent(/^截止时间/);
    expect(selected).toHaveTextContent(/申请|报价|询价/);
    const list = await openGlossaryList();
    expect(list.getByRole('table', { name: '业务对象列表' })).toHaveAttribute(
      'aria-rowcount',
      '24',
    );
    fireEvent.change(list.getByRole('searchbox', { name: '搜索列表' }), {
      target: { value: '无此对象' },
    });
    expect(list.queryByRole('button', { name: '导出 CSV' })).toBeNull();
    fireEvent.click(list.getByRole('radio', { name: '词典' }));
    expect(glossary.getByRole('searchbox', { name: '搜索词典' })).toHaveValue(
      'expired_at',
    );
    const restoredIndex = within(
      glossary.getByRole('navigation', { name: '概念索引' }),
    );
    expect(
      restoredIndex.getByRole('button', { current: 'page' }),
    ).toHaveTextContent(selected.textContent!);
    const lookup = glossary.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(lookup, { target: { value: '不存在的词条' } });
    expect(restoredIndex.getByRole('status')).toHaveTextContent('0 个词条');
    fireEvent.click(glossary.getByRole('button', { name: '清空筛选' }));
    expect(lookup).toHaveValue('');
    fireEvent.click(glossary.getByRole('radio', { name: '列表' }));
    expect(glossary.getByRole('searchbox', { name: '搜索列表' })).toHaveValue(
      '无此对象',
    );
  });

  it('follows verified order-total dependencies and returns to the same reader', async () => {
    const { document } = await loadStoryLensScenario('normal');
    const api = readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = within(await findGlossary());
    const search = glossary.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(search, { target: { value: 'total_amount_minor' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(glossary.getByRole('heading', { name: '订单总价' })).toBeVisible();
    const upstream = glossary
      .getByRole('heading', { name: '直接上游' })
      .closest('section')!;
    expect(
      within(upstream).getByRole('button', { name: '商品订单合同 · 订购数量' }),
    ).toBeVisible();
    expect(
      within(upstream).getByRole('button', { name: '商品订单合同 · 每件单价' }),
    ).toBeVisible();
    const downstream = glossary
      .getByRole('heading', { name: '直接下游' })
      .closest('section')!;
    fireEvent.click(
      within(downstream).getByRole('button', {
        name: '货款支付回执 · 已付货款',
      }),
    );
    const paid = glossary.getByRole('heading', {
      name: '已付货款',
    });
    await waitFor(() => expect(paid).toHaveFocus());
    const reverse = glossary
      .getByRole('heading', { name: '直接上游' })
      .closest('section')!;
    expect(
      within(reverse).getByRole('button', { name: '商品订单合同 · 订单总价' }),
    ).toBeVisible();
    fireEvent.click(glossary.getByRole('button', { name: '上一页' }));
    expect(glossary.getByRole('heading', { name: '订单总价' })).toBeVisible();
    expect(search).toHaveValue('total_amount_minor');
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('handles canvas zoom keys, including Shift-generated plus, without business RPC', async () => {
    const api = readyProject();
    const read = vi.spyOn(api.story, 'read');
    const preview = vi.spyOn(api.projects, 'deliveryLivePreview');
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    await waitFor(() => {
      expect(read).toHaveBeenCalled();
      expect(preview).toHaveBeenCalled();
    });
    read.mockClear();
    preview.mockClear();
    const requests = [vi.spyOn(api.projects, 'request'), preview, read];
    const world = () =>
      container.querySelector('.react-flow__viewport') as HTMLElement;

    for (let x = 0; x < 20; x++)
      fireEvent.pointerMove(world(), { clientX: x, clientY: 50 });
    fireEvent.keyDown(world(), { key: '0', metaKey: true });
    await waitFor(() => expect(world().style.transform).toContain('scale(1)'));

    const reset = world().style.transform;
    fireEvent.keyDown(world(), { code: 'Digit1', shiftKey: true });
    await waitFor(() => expect(world().style.transform).not.toBe(reset));

    const scale = () =>
      Number(/scale\(([^)]+)\)/.exec(world().style.transform)?.[1]);
    fireEvent.keyDown(world(), { key: '0', code: 'Digit0', metaKey: true });
    await waitFor(() => expect(scale()).toBe(1));
    for (const key of [
      { key: '=', code: 'Equal' },
      { key: '+', code: 'Equal', shiftKey: true },
      { key: '+', code: 'NumpadAdd' },
    ]) {
      const before = scale();
      fireEvent.keyDown(world(), key);
      await waitFor(() => expect(scale()).toBeGreaterThan(before));
    }
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  });

  it('removes the outline and split controls and their old shortcuts', async () => {
    readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();

    expect(screen.queryByRole('button', { name: '业务结构' })).toBeNull();
    expect(screen.queryByRole('button', { name: /分屏/ })).toBeNull();
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    fireEvent.keyDown(window, { key: 'v' });
    for (const code of ['Digit3', 'Digit4', 'Digit5']) {
      fireEvent.keyDown(window, { code, altKey: true });
    }

    expect(screen.queryByLabelText('搜索业务对象')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: '业务概念词典' })).toBeNull();
    expect(screen.queryByLabelText('副视口')).toBeNull();
    expect(
      container.querySelectorAll('[data-region="canvas-viewport"]'),
    ).toHaveLength(1);
  });

  it('opens global diagnostics and toggles flow navigation with Mod+B', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    expect(screen.getByRole('navigation', { name: '故事导航' })).toBeVisible();
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull();
    chooseWorkbenchAction('展开流程导航');
    expect(
      await screen.findByRole('navigation', { name: '故事导航' }),
    ).toBeVisible();
  });

  it('exports just the filtered list rows while engineering details are hidden', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await openGlossaryList();
    const engineering = glossary.getByRole('button', { name: '工程信息' });
    expect(engineering).toHaveAttribute('aria-pressed', 'false');
    const search = glossary.getByRole('searchbox', { name: '搜索列表' });
    fireEvent.change(search, { target: { value: 'non-existing-entity' } });
    expect(glossary.queryByRole('button', { name: '导出 CSV' })).toBeNull();
    fireEvent.change(search, {
      target: { value: '9f790b4d-f91f-59f1-afa0-5408679f49dd' },
    });
    const exportButton = glossary.getByRole('button', { name: '导出 CSV' });

    const blobs: Blob[] = [];
    const revokeObjectURL = vi.fn();
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:glossary-test';
    });
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }),
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    try {
      fireEvent.click(exportButton);
      expect(click).toHaveBeenCalledOnce();
      const [blob] = blobs;
      if (blob === undefined) throw new Error('Missing CSV Blob');
      const csv = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
      expect(csv).toContain('"9f790b4d-f91f-59f1-afa0-5408679f49dd"');
      expect(csv).not.toContain('"35f8cb1d-50ea-5a11-a3d0-20b967bfd12a"');
      expect(csv.trim().split('\r\n')).toHaveLength(2);
      await waitFor(
        () =>
          expect(revokeObjectURL).toHaveBeenCalledWith('blob:glossary-test'),
        { timeout: 2_000 },
      );
      createObjectURL.mockImplementationOnce(() => {
        throw new Error('Download unavailable');
      });
      fireEvent.click(exportButton);
      expect(
        glossary.getByText('无法导出业务对象 CSV，请重试。'),
      ).toBeVisible();
      expect(click).toHaveBeenCalledOnce();
      expect(search).toHaveValue('9f790b4d-f91f-59f1-afa0-5408679f49dd');
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('G1 keeps graph coordinates while reading and locates a reused object by instance', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    model.stories.push(
      copyProcurementStory(primary, 'second-procurement', '第二条采购故事'),
    );
    const api = readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const graph = await openBusinessCompanion();
    await waitFor(() =>
      expect(currentStep()).toHaveAttribute('data-story-step', '1'),
    );
    const request = graph.getByRole('button', { name: /^交付请求（/ });
    fireEvent.keyDown(request, { key: 'Enter' });
    expect(request).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(currentStep()).toHaveAttribute('data-story-step', '2'),
    );
    expect(request).toHaveAttribute('aria-current', 'step');
    const canvas = request.closest('.react-flow')!;
    const positions = () =>
      [...canvas.querySelectorAll<HTMLElement>('.react-flow__node')].map(
        (node) => [node.dataset.id, node.style.transform],
      );
    const endpoints = () =>
      [...canvas.querySelectorAll('[data-edge-line]')].map((line) => [
        line.getAttribute('data-edge-line'),
        line.getAttribute('points'),
      ]);
    const before = { positions: positions(), endpoints: endpoints() };
    expect(request).toHaveAttribute('data-evidence-path', 'true');

    fireEvent.keyDown(graph.getByRole('button', { name: '定位关联故事' }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /第二条采购故事 · 第 2 步/ }),
    );
    expect(
      screen.getByRole('heading', { name: '第二条采购故事' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(currentStep()).toHaveAttribute('data-story-step', '2'),
    );
    expect({ positions: positions(), endpoints: endpoints() }).toEqual(before);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('G2 keeps the manual camera when switching lenses and reopening the companion', async () => {
    readyProject(createDesktopStoryFixture());
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    const graph = await openBusinessCompanion();
    const viewport = container.querySelector(
      '[data-region="canvas-viewport"]',
    )!;
    const world = container.querySelector<HTMLElement>(
      '.react-flow__viewport',
    )!;
    fireEvent.click(graph.getByRole('button', { name: /重置为 100%/ }));
    await waitFor(() => expect(world.style.transform).toContain('scale(1)'));
    expect(viewport).toHaveAttribute('data-camera-mode', 'manual');
    const transform = world.style.transform;
    await showEngineering();
    expect(world.style.transform).toBe(transform);
    fireEvent.click(graph.getByRole('button', { name: '关闭伴随图' }));
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    chooseWorkbenchAction('展开伴随图');
    const follow = await graph.findByRole('button', { name: '重新跟随' });
    expect(world.style.transform).toBe(transform);
    fireEvent.click(follow);
    expect(viewport).toHaveAttribute('data-camera-mode', 'auto');
  });

  it.each(['OpenAPI 契约', '业务概念词典'])(
    'R03 restores the chosen step and search after debugging from %s',
    async (source) => {
      const model = createReadyChainStoryFixture();
      const api = readyProject(model);
      vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
        async (input) => ({
          success: true,
          analysis: await livePreviewOf({
            ...api.agentMock.liveModel()!,
            ...input,
          }),
        }),
      );
      const invoke = vi.spyOn(api.chainDebug, 'invoke');
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      const contract = source === 'OpenAPI 契约';
      fireEvent.keyDown(window, { key: contract ? 'e' : '1', metaKey: true });
      const dialog = contract
        ? within(await screen.findByRole('dialog', { name: '交付中心' }))
        : await openGlossaryList();
      if (contract) {
        selectWorkbenchTab('OpenAPI 3.1 契约');
        fireEvent.click(await dialog.findByRole('radio', { name: '按故事' }));
      } else {
        fireEvent.click(dialog.getByRole('button', { name: '工程信息' }));
      }
      const name = contract ? '搜索契约' : '搜索列表';
      fireEvent.change(dialog.getByRole('searchbox', { name }), {
        target: { value: '交付请求' },
      });
      const action = await dialog.findByRole('button', {
        name: contract ? '打开联调' : '链式联调',
      });
      if (action.hasAttribute('aria-haspopup')) {
        fireEvent.keyDown(action, { key: 'Enter' });
        fireEvent.click(
          await screen.findByRole('menuitem', { name: /第 2 步 交付请求/ }),
        );
      } else fireEvent.click(action);
      const drawer = within(
        await screen.findByRole('dialog', { name: '链式联调' }),
      );
      if (contract) {
        expect(
          drawer.getByRole('combobox', { name: '联调步骤' }),
        ).toHaveTextContent('02 · 交付请求');
      } else {
        const preview = await drawer.findByRole('region', {
          name: '请求与响应示例',
        });
        expect(within(preview).getByText('示例 · 未执行')).toBeVisible();
        expect(preview).toHaveTextContent('contractId');
        expect(drawer.queryByRole('combobox', { name: '联调步骤' })).toBeNull();
        expect(drawer.queryByRole('button', { name: '重置会话' })).toBeNull();
        expect(
          drawer.queryByRole('button', { name: /正向联调|运行/ }),
        ).toBeNull();
        fireEvent.keyDown(preview, { key: 'Enter', metaKey: true });
      }
      fireEvent.click(
        drawer.getByRole('button', {
          name: contract ? '返回 OpenAPI 契约' : '返回概念词典',
        }),
      );
      expect(await screen.findByRole('searchbox', { name })).toHaveValue(
        '交付请求',
      );
      if (!contract) {
        const returned = within(await findGlossary());
        expect(
          returned.getByRole('button', { name: '工程信息' }),
        ).toHaveAttribute('aria-pressed', 'true');
      }
      expect(invoke).not.toHaveBeenCalled();
      expect(api.calls.persistence).toHaveLength(0);
    },
  );

  it('G4 finds a receipt by the other party and returns from the chosen repeated instance', async () => {
    const model = createDesktopStoryFixture();
    const primary = model.stories[0]!;
    const party = model.entities.find(
      ({ id }) => id === evidenceScene(primary).steps[0]!.targetActorRef,
    )!;
    model.stories.push(
      copyProcurementStory(primary, 'second-procurement', '第二条采购故事'),
    );
    const api = readyProject(model);
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await openGlossaryList();
    fireEvent.change(glossary.getByRole('searchbox', { name: '搜索列表' }), {
      target: { value: party.label },
    });
    const request = glossary
      .getByRole('rowheader', { name: /交付请求/ })
      .closest('tr')!;
    fireEvent.keyDown(
      within(request).getByRole('button', { name: '查看故事' }),
      { key: 'Enter' },
    );
    const options = within(await screen.findByRole('menu'));
    expect(
      options.getAllByRole('menuitem', { name: /第 2 步.*交付请求/ }),
    ).toHaveLength(2);
    fireEvent.click(
      options.getByRole('menuitem', { name: /第二条采购故事.*第 2 步/ }),
    );
    expect(
      await screen.findByRole('heading', { name: '第二条采购故事' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(currentStep()).toHaveAttribute(
        'data-story-step-key',
        'second-procurement#step-2',
      ),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回概念词典' }),
    );
    expect(
      await screen.findByRole('searchbox', { name: '搜索列表' }),
    ).toHaveValue(party.label);
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('locates a list object on the canvas and restores the same list row', async () => {
    readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await openGlossaryList();
    fireEvent.change(glossary.getByRole('searchbox', { name: '搜索列表' }), {
      target: { value: '采购协议' },
    });
    fireEvent.click(
      glossary.getByRole('button', { name: '在画布定位 采购协议' }),
    );

    await waitFor(() =>
      expect(
        container.querySelector('[data-region="canvas-viewport"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole('dialog', { name: '业务概念词典' })).toBeNull();
    await waitFor(() => {
      const agreement = screen.getByRole('button', { name: /^采购协议（/ });
      expect(agreement).toHaveAttribute('aria-pressed', 'true');
      expect(agreement).toHaveFocus();
    });
    fireEvent.click(
      await screen.findByRole('button', { name: '返回概念词典' }),
    );
    const returned = within(await findGlossary());
    expect(returned.getByRole('searchbox', { name: '搜索列表' })).toHaveValue(
      '采购协议',
    );
    const row = (
      await returned.findByRole('button', { name: '采购协议' })
    ).closest('tr');
    await waitFor(() => expect(row).toHaveFocus());
  });
});
