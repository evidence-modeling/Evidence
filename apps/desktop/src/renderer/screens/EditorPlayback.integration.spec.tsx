import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  composedStory,
  createDesktopStoryFixture,
  deliveryTimeoutRule,
} from '@evidence/desktop-testing/story';
import { evidenceStories } from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import {
  type DomainModelDocument,
  createEmptyDomainModel,
} from '@evidence/schema';
import { chooseOption } from '@evidence/desktop-testing/select';
import { previewDelivery as livePreviewOf } from '@evidence/runtime';
import type { ChainSnapshot } from '@evidence/desktop-contracts/chainDebug';
import type { LiveDeliveryResult } from '@evidence/desktop-contracts/delivery';
import { EditorScreen } from './EditorScreen';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import {
  aiConfigStatus,
  projectSummary,
  type DesktopApiMock,
} from '@evidence/desktop-testing/desktopApi';
import { createDesktopFixture } from '@evidence/desktop-testing';
import {
  chooseWorkbenchAction,
  copyProcurementStory,
  createReadyChainStoryFixture,
  deferred,
  drillIntoCanvasFlow,
  findGlossary,
  openCanvasFlowReview,
  readyCanvas,
  readyEngineeringCanvas,
  openChainWorkbench,
  readyProject,
  selectCanvasFlow,
  selectStoryTool,
  selectWorkbenchTab,
  showBusiness,
  showEngineering,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';

function timeline() {
  return within(screen.getByRole('region', { name: '故事时间线' }));
}

function navigation() {
  return within(screen.getByRole('navigation', { name: '故事导航' }));
}

function navigatorStep(sequence: number) {
  return within(navigation().getByRole('list', { name: '故事步骤' })).getByRole(
    'button',
    {
      name: new RegExp(`^${String(sequence).padStart(2, '0')} `),
    },
  );
}

function activeStep() {
  return timeline().getByRole('button', { current: 'step', expanded: true });
}

function expectStep(sequence: number, label: RegExp) {
  const toggle = activeStep();
  expect(toggle).toHaveAccessibleName(label);
  expect(toggle.closest('[data-story-step]')).toHaveAttribute(
    'data-story-step',
    String(sequence),
  );
  expect(navigatorStep(sequence)).toHaveAttribute('aria-current', 'step');
}

function openAlternatives() {
  fireEvent.click(timeline().getByRole('button', { name: '还有其他情况' }));
  return within(timeline().getByRole('region', { name: '还有其他情况' }));
}

async function locateCanvasRequest(name = /第 2 步 交付请求/) {
  const canvas = within(
    screen.getByRole('complementary', { name: '伴随四色图' }),
  );
  fireEvent.click(await canvas.findByRole('button', { name: /^交付请求（/ }));
  const action = canvas.getByRole('button', { name: '定位关联故事' });
  if (action.hasAttribute('aria-haspopup')) {
    fireEvent.keyDown(action, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name }));
  } else fireEvent.click(action);
}

function withDeliveryAnalysis(api: DesktopApiMock) {
  vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
    async (input) => ({
      success: true,
      analysis: await livePreviewOf({
        ...api.agentMock.liveModel()!,
        ...input,
      }),
    }),
  );
}

describe('Editor story timeline', () => {
  it('opens the first operation and follows its evidence without reopening a manually closed canvas', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const verify = vi.spyOn(api.story, 'verify');
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    const story = await showStoryDetails();
    await screen.findByRole('complementary', { name: '伴随四色图' });
    chooseWorkbenchAction('收起伴随图');
    expect(story.getByRole('heading', { name: '采购履约流' })).toBeVisible();
    expect(activeStep()).toHaveAccessibleName(/签署.*采购协议/);
    expect(story.getByRole('article', { name: '业务单据' })).toHaveTextContent(
      '采购协议',
    );
    expect(story.getByRole('article', { name: '本幕叙事' })).toBeVisible();
    expect(
      story.queryByRole('button', {
        name: /^(上一步|下一步|开始演练|故事工具)$/,
      }),
    ).toBeNull();
    expect(verify).not.toHaveBeenCalled();
    fireEvent.click(navigatorStep(2));
    expectStep(2, /发起.*交付请求/);
    fireEvent.click(timeline().getByRole('button', { name: '查看依据' }));
    const basis = within(timeline().getByRole('group', { name: '本句依据' }));
    expect(await timeline().findByText(/截至第 2 步/)).toBeVisible();
    expect(verify).toHaveBeenCalledWith({
      rootPath: '/models/procurement',
      revision: 0,
      flowId: 'procurement',
      through: 'procurement#step-2',
    });
    fireEvent.click(basis.getByRole('button', { name: /第 1 步.*采购协议/ }));
    expectStep(1, /采购协议/);
    expect(timeline().queryByRole('group', { name: '本句依据' })).toBeNull();
    expect(container.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    expect(api.calls.persistence).toEqual([]);
  });

  it('starts explicitly scoped sample completion from chain readiness while hiding the engineering gap in business', async () => {
    const model = createDesktopStoryFixture();
    const flow = model.stories[0]!;
    const step = evidenceScene(flow).steps[0]!;
    delete step.asOf;
    const api = readyProject(model);
    const modeling = spyModelingRequests(api);
    withDeliveryAnalysis(api);
    render(
      <AiConfigurationProvider>
        <EditorScreen rootPath="/models/procurement" />
      </AiConfigurationProvider>,
    );
    await openCanvasFlowReview();
    expect(
      timeline().getByRole('group', { name: '流程分析' }),
    ).not.toHaveTextContent(/HTTP 绑定|编译/);
    await showEngineering();
    const chain = await openChainWorkbench();
    const sampleCompletion = await chain.findByRole('button', {
      name: /^补全前 1 步模拟单据/,
    });
    expect(sampleCompletion).toBeEnabled();
    fireEvent.click(sampleCompletion);
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      selection: { flowId: flow.id, stepRef: `${flow.id}#${step.id}` },
      action: {
        kind: 'prompt',
        text: expect.stringContaining('模拟演练样本'),
      },
    });
    expect(modeling.starts[0]?.action).not.toMatchObject({
      text: expect.stringContaining('upsert_stories'),
    });
  });

  it('keeps the selected branch and open evidence across lens changes and chain debug', async () => {
    const doc = createDesktopStoryFixture({ withFixture: true });
    const primary = doc.stories[0]!;
    doc.stories.push({
      type: 'story',
      id: 'late-delivery',
      kind: 'breach_branch',
      title: '逾期交付',
      contextRef: primary.contextRef,
      inputs: {},
      forkedFrom: {
        storyId: primary.id,
        stepId: evidenceScene(primary).steps[1]!.id,
      },
      scenes: [
        {
          id: 'main',
          title: '逾期交付',
          steps: [{ ...evidenceScene(primary).steps[2]!, sequence: 1 }],
        },
      ],
    });
    const api = readyProject(doc);
    const verify = vi.spyOn(api.story, 'verify');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview(/逾期交付/);
    fireEvent.click(timeline().getByRole('button', { name: /确认交付确认/ }));
    fireEvent.click(timeline().getByRole('button', { name: '查看依据' }));
    await timeline().findByText(/截至第 3 步/);
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        flowId: 'late-delivery',
        through: 'late-delivery#step-3',
      }),
    );
    for (let index = 0; index < 3; index++) {
      fireEvent.keyDown(window, { key: 'D', shiftKey: true });
      expectStep(3, /交付确认/);
      expect(
        timeline().getByRole('region', { name: '字段契约与来源锁' }),
      ).toBeVisible();
      expect(
        timeline().getByRole('group', { name: '本句依据' }),
      ).toHaveTextContent('late-delivery#step-3');
      showBusiness();
      expect(
        timeline().getByRole('heading', { name: '逾期交付' }),
      ).toBeVisible();
      expect(
        timeline().getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('交付确认');
      expect(
        timeline().getByRole('button', { name: '收起依据', expanded: true }),
      ).toBeVisible();
      expect(
        timeline().getByRole('group', { name: '本句依据' }),
      ).not.toHaveTextContent('late-delivery#step-3');
    }
    expect(verify).toHaveBeenCalledOnce();
    await showEngineering();
    const chain = await openChainWorkbench();
    fireEvent.keyDown(chain.getByRole('tab', { name: '正向联调' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
    showBusiness();
    expect(timeline().getByRole('heading', { name: '逾期交付' })).toBeVisible();
    expectStep(3, /交付确认/);
  });

  it('locates graph objects on the same timeline and preserves the cursor when clearing graph selection', async () => {
    const api = readyProject(createDesktopStoryFixture({ withFixture: true }));
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await openCanvasFlowReview();
    expect(activeStep()).toHaveAccessibleName(/采购协议/);
    if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
      chooseWorkbenchAction('展开伴随图');
    const graph = await screen.findByRole('complementary', {
      name: '伴随四色图',
    });
    const viewport = graph.querySelector<HTMLElement>(
      '[data-region="canvas-viewport"]',
    )!;
    const canvas = within(graph);
    await locateCanvasRequest();
    expectStep(2, /交付请求/);
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('交付请求');
    expect(
      canvas.getByRole('group', { name: '伴随图当前句' }),
    ).toHaveTextContent(/第 2 \/ 3 步.*交付请求/);
    expect(canvas.queryByRole('region', { name: '当前步叙事' })).toBeNull();
    await showEngineering();
    expect(
      await screen.findByRole('group', { name: '画布工具' }),
    ).toBeVisible();
    expect(
      container.querySelector(
        '[data-node-id="d3b950a6-2c37-5e79-ab67-bf0d3bcf8f05"]',
      ),
    ).toHaveAttribute('data-participant-role', 'actor');
    expect(
      container.querySelector(
        '[data-node-id="60db6e9d-fb72-5844-a565-ecfdfeabe61b"]',
      ),
    ).toHaveAttribute('data-participant-role', 'recipient');
    showBusiness();
    const panel = openAlternatives();
    expect(panel.getByRole('button', { name: '超时与违约' })).toBeVisible();
    const confirmation = canvas.getByRole('button', { name: /^交付确认（/ });
    fireEvent.click(confirmation);
    fireEvent.click(canvas.getByRole('button', { name: '定位关联故事' }));
    expectStep(3, /交付确认/);
    expect(
      timeline().queryByRole('region', { name: '还有其他情况' }),
    ).toBeNull();
    for (let click = 0; click < 2; click++) {
      fireEvent.click(confirmation);
      expect(confirmation).toHaveAttribute('aria-pressed', 'true');
      expect(
        timeline().getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('交付确认');
    }
    await showEngineering();
    expect(screen.getByRole('group', { name: '对象操作' })).toHaveTextContent(
      '交付确认',
    );
    expect(
      timeline().getByRole('region', { name: '字段契约与来源锁' }),
    ).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    showBusiness();
    expectStep(3, /交付确认/);
    expect(
      canvas.getByRole('group', { name: '伴随图当前句' }),
    ).toHaveTextContent(/第 3 \/ 3 步.*交付确认/);
    expect(container.querySelector('[data-region="canvas-viewport"]')).toBe(
      viewport,
    );
    expect(api.calls.persistence).toEqual([]);
  });

  it('distinguishes repeated story occurrences in navigation, verification and both lenses', async () => {
    const document = createDesktopStoryFixture();
    const source = document.stories[0]!;
    const root = {
      ...source,
      id: 'settlement',
      title: '结算',
      scenes: [
        { id: 'main', title: '结算', steps: [evidenceScene(source).steps[0]!] },
      ],
    };
    const checkout = composedStory('checkout', '采购结算故事', root);
    checkout.scenes.unshift(
      ...['sub1', 'sub2'].map((alias) => ({
        id: alias,
        title: alias,
        steps: [
          {
            kind: 'reference' as const,
            id: alias,
            storyRef: source.id,
            bindings: {},
          },
        ],
      })),
    );
    document.stories.push(root, checkout);
    const api = readyProject(document);
    const verify = vi.spyOn(api.story, 'verify');
    render(<EditorScreen rootPath="/models/procurement" />);
    await selectCanvasFlow(/采购结算故事/);
    const checkoutButton = navigation().getByRole('button', {
      name: '采购结算故事',
      expanded: true,
    });
    expect(
      timeline().getByRole('group', { name: '流程分析' }),
    ).toHaveTextContent('共 7 步');
    const steps = within(navigation().getByRole('list', { name: '故事步骤' }));
    expect(steps.getAllByRole('button')).toHaveLength(7);
    expect(navigatorStep(1)).toHaveAccessibleName(/^01 .*签署/);
    expect(navigatorStep(4)).toHaveAccessibleName(/^04 .*签署/);
    expect(navigatorStep(7)).toHaveAccessibleName(/^07 .*签署/);
    fireEvent.click(navigatorStep(4));
    expectStep(4, /采购协议/);
    fireEvent.click(timeline().getByRole('button', { name: '查看依据' }));
    const basis = timeline().getByRole('group', { name: '本句依据' });
    expect(basis).toHaveTextContent(/sub2#step-1/);
    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: 'checkout',
          through: expect.stringMatching(/sub2#step-1$/),
        }),
      ),
    );
    fireEvent.click(navigation().getByRole('button', { name: '折叠全部' }));
    expect(checkoutButton).toHaveAttribute('aria-expanded', 'false');
    expect(navigation().queryByRole('list', { name: '故事步骤' })).toBeNull();
    expect(activeStep()).toHaveAccessibleName(/采购协议/);
    fireEvent.click(checkoutButton);
    expectStep(4, /采购协议/);
    chooseWorkbenchAction('收起流程导航');
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull(),
    );
    chooseWorkbenchAction('展开流程导航');
    await screen.findByRole('navigation', { name: '故事导航' });
    showBusiness();
    expectStep(4, /采购协议/);
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveAttribute(
      'data-story-receipt-key',
      expect.stringMatching(/sub2#step-1$/),
    );
    fireEvent.click(navigatorStep(1));
    expectStep(1, /采购协议/);
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveAttribute(
      'data-story-receipt-key',
      expect.stringMatching(/sub1#step-1$/),
    );
    expect(timeline().queryByRole('group', { name: '本句依据' })).toBeNull();
  });

  it('shares the engineering story with the chain drawer and follows its pinned step', async () => {
    const document = createReadyChainStoryFixture();
    const primary = document.stories[0]!;
    const branch = {
      ...primary,
      id: 'late',
      title: '逾期交付',
      kind: 'breach_branch' as const,
      forkedFrom: {
        storyId: primary.id,
        stepId: evidenceScene(primary).steps[1]!.id,
      },
      scenes: [
        {
          id: 'main',
          title: '逾期交付',
          steps: [{ ...evidenceScene(primary).steps[2]!, sequence: 1 }],
        },
      ],
    };
    document.stories.push(branch);
    const api = readyProject(document);
    withDeliveryAnalysis(api);
    api.chainDebug.startSession = vi.fn(
      async ({ flowId }): Promise<ChainSnapshot> => ({
        flowId,
        caseReceipts: {},
        steps: evidenceStories(document)
          .find(({ id }) => id === flowId)!
          .steps.map((step) => ({
            ref: `${flowId}#${step.id}`,
            routeId: step.id,
            contextRef: primary.contextRef!,
            entityId: step.objectRef,
            roleRef: step.actorRef,
            allowedRoles: [],
            method: 'POST',
            path: `/${step.id}`,
            url: `http://stub.evidence.invalid/${step.id}`,
            navigation: { kind: 'entry', path: `/${step.id}` },
            dependencies: [],
            callback: false,
            inputs: {},
            variables: {},
            caseIds: [],
            receipt: undefined,
          })),
      }),
    );
    render(<EditorScreen rootPath="/models/procurement" />);
    await selectCanvasFlow();
    const left = navigation();
    await timeline().findByText('HTTP 绑定 3/3 步');
    const right = await openChainWorkbench();
    const select = await right.findByRole('combobox', { name: '联调业务流' });
    expect(select).toHaveTextContent(`${primary.title}3/3 就绪`);
    chooseOption(select, /逾期交付.*就绪/);
    expect(
      left.getByRole('button', { name: branch.title, expanded: true }),
    ).toBeVisible();
    expect(
      timeline().getByRole('heading', { name: branch.title }),
    ).toBeVisible();
    await waitFor(() =>
      expect(api.chainDebug.startSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ flowId: branch.id }),
      ),
    );
    fireEvent.click(left.getByRole('button', { name: primary.title }));
    expect(select).toHaveTextContent(primary.title);
    fireEvent.click(navigatorStep(3));
    expectStep(3, /交付确认/);
    expect(await right.findByLabelText('请求 URL')).toHaveTextContent(
      `/${evidenceScene(primary).steps[2]!.id}`,
    );
    fireEvent.click(timeline().getByRole('button', { name: /发起.*交付请求/ }));
    expectStep(2, /交付请求/);
    expect(right.getByLabelText('请求 URL')).toHaveTextContent(
      `/${evidenceScene(primary).steps[1]!.id}`,
    );
  });

  it('hands the current step from delivery diagnostics to chain debug without running it', async () => {
    const document = createReadyChainStoryFixture();
    const flow = document.stories[0]!;
    const preview = await livePreviewOf({
      rootPath: '/models/procurement',
      document,
      baseDocument: document,
      revision: 0,
    });
    const binding = preview.storyFlows.find(
      ({ storyId }) => storyId === flow.id,
    )!.steps[1]!;
    const route = preview.candidateRoutes.find(
      ({ id }) => id === binding.routeId,
    )!;
    const api = readyProject(document);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: { ...preview, revision: input.revision },
      }),
    );
    const start = vi.spyOn(api.chainDebug, 'startSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    await selectCanvasFlow();
    const storyRegion = screen.getByRole('region', { name: '业务故事' });
    await timeline().findByText('HTTP 绑定 3/3 步');
    fireEvent.click(navigatorStep(2));
    expectStep(2, /交付请求/);
    act(() => activeStep().focus());
    await selectStoryTool('交付诊断');
    const delivery = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    const context = within(
      delivery.getByRole('region', { name: '当前流程交付诊断' }),
    );
    expect(context.getByRole('heading')).toHaveTextContent('第 2 步');
    fireEvent.click(await context.findByRole('button', { name: '联调此步' }));

    const chain = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(screen.queryByRole('dialog', { name: '交付中心' })).toBeNull();
    expect(chain.getByRole('combobox', { name: '联调步骤' })).toHaveTextContent(
      '02 · 交付请求',
    );
    expect(
      chain.getByRole('tab', { name: '正向联调', selected: true }),
    ).toBeVisible();
    expect(chain.queryByRole('button', { name: '返回 Bruno 验收' })).toBeNull();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: flow.id }),
    );
    fireEvent.click(chain.getByRole('button', { name: '请求与响应' }));
    const sample = await chain.findByRole('region', { name: '请求与响应示例' });
    expect(sample).toHaveTextContent('示例 · 未执行');
    expect(sample).toHaveTextContent(route.path);
    expect(invoke).not.toHaveBeenCalled();
    expect(storyRegion.querySelector('[data-story-step="2"]')).toHaveAttribute(
      'aria-current',
      'step',
    );
    fireEvent.click(chain.getByRole('button', { name: '返回交付诊断' }));
    const restored = await screen.findByRole('region', {
      name: '当前流程交付诊断',
    });
    expect(restored).toHaveTextContent('第 2 步');
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '交付中心' })).getByRole(
        'button',
        { name: '关闭' },
      ),
    );
    await waitFor(() => expect(activeStep()).toHaveFocus());
    expectStep(2, /交付请求/);
  });

  it('returns from chain debug to the pinned central contract and Escape never exits the flow', async () => {
    const api = readyProject(createReadyChainStoryFixture());
    withDeliveryAnalysis(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await selectCanvasFlow();
    await screen.findByRole('heading', { name: '采购履约流' });
    await locateCanvasRequest(/采购履约流 · 第 2 步 交付请求/);
    await showEngineering();
    expectStep(2, /交付请求/);
    const central = timeline().getByRole('region', { name: '工程契约 X 光' });
    const run = within(central).getByRole('button', { name: '联调此步' });
    await waitFor(() => expect(run).toBeEnabled());
    const start = vi.spyOn(api.chainDebug, 'startSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    fireEvent.click(
      within(central).getByRole('button', { name: '请求与响应' }),
    );
    const sample = await screen.findByRole('region', {
      name: '请求与响应示例',
    });
    expect(sample).toHaveTextContent('示例 · 未执行');
    fireEvent.keyDown(sample, { key: 'Enter', metaKey: true });
    await act(async () => undefined);
    expect(start).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(within(sample).getByRole('button', { name: '正向联调' }));
    expect(invoke).not.toHaveBeenCalled();
    const chain = within(screen.getByRole('dialog', { name: '链式联调' }));
    expect(
      chain.getByRole('tab', { name: '正向联调', selected: true }),
    ).toBeVisible();
    expect(chain.queryByRole('tab', { name: /^负向用例/ })).toBeNull();
    fireEvent.click(chain.getByRole('button', { name: '查看中央契约 ↗' }));
    await waitFor(() =>
      expect(
        timeline().getByRole('region', { name: '工程契约 X 光' }),
      ).toHaveFocus(),
    );
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
    showBusiness();
    const story = await screen.findByRole('region', { name: '业务故事' });
    expectStep(2, /交付请求/);
    expect(
      screen.getByRole('complementary', { name: '伴随四色图' }),
    ).toBeVisible();
    expect(
      await screen.findByRole('button', { name: /^交付请求（/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(
      await within(story).findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('交付请求');
    fireEvent.keyDown(story, { key: 'Escape', repeat: true });
    expect(story).toBeVisible();
    fireEvent.keyDown(story, { key: 'Escape' });
    expectStep(2, /交付请求/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps the pinned step and engineering lens when an external edit deletes the selected object', async () => {
    const before = createDesktopStoryFixture();
    before.entities.push({
      type: 'entity',
      id: '606f52cf-6d72-4561-84b6-e38b917ba85e',
      key: 'role.temporary',
      contextRef: before.manifest.entryContextRefs[0]!,
      category: 'role',
      kind: 'evidence',
      name: 'TemporaryRole',
      label: '临时资料角色',
    });
    const api = readyProject(before);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await drillIntoCanvasFlow();
    fireEvent.click(navigatorStep(2));
    expectStep(2, /交付请求/);
    await screen.findByRole('group', { name: '画布工具' });
    fireEvent.click(screen.getByRole('button', { name: /^临时资料角色（/ }));
    expect(screen.getByRole('group', { name: '对象操作' })).toHaveTextContent(
      '临时资料角色',
    );
    const reloaded = createDesktopStoryFixture();
    reloaded.entities.find(
      (e) => e.id === '9f790b4d-f91f-59f1-afa0-5408679f49dd',
    )!.label = '外部更新交付请求';
    api.setReloadResult({
      success: true,
      persistenceId: 'reloaded',
      project: projectSummary(),
      document: reloaded,
      issues: [],
    });
    act(() => {
      api.emitPersistenceStatus({
        persistenceId: 'editor',
        revision: 0,
        kind: 'conflict',
        error: '外部源文件已更新',
      });
    });
    expect(timeline().getByRole('button', { name: '验证流程' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '取消',
      }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    fireEvent.click(
      await screen.findByRole('button', { name: '放弃修改并重新加载' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: '对象操作' })).toBeNull(),
    );
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(
      document.querySelector('[data-workbench-lens="engineering"]'),
    ).toBeTruthy();
    showBusiness();
    await waitFor(() =>
      expect(
        screen.getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('外部更新交付请求'),
    );
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[data-story-step="2"]'),
    ).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
  });

  it('reads and navigates a different story while delivery is pending and after it fails', async () => {
    const document = createDesktopStoryFixture();
    const primary = document.stories[0]!;
    const alternate = copyProcurementStory(
      primary,
      'zz-other-procurement',
      '另一条采购履约流',
    );
    const scene = evidenceScene(alternate);
    scene.steps[0]!.narration = '另一条采购流从签署采购协议开始。';
    scene.steps[1]!.narration = '另一条采购流现在发起交付请求。';
    document.stories.push(alternate);
    const api = readyProject(document);
    const pending = deferred<LiveDeliveryResult>();
    const preview = vi
      .spyOn(api.projects, 'deliveryLivePreview')
      .mockReturnValue(pending.promise);
    const verify = vi.spyOn(api.story, 'verify');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    const primaryName = /^采购履约流$/;
    await openCanvasFlowReview(primaryName);
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    await waitFor(() => expect(preview).toHaveBeenCalled());
    await selectCanvasFlow(/另一条采购履约流/);
    expect(
      timeline().getByRole('group', { name: '流程分析' }),
    ).toHaveTextContent('HTTP 绑定未核对');
    expect(activeStep()).toHaveAccessibleName(
      new RegExp(scene.steps[0]!.narration!),
    );
    fireEvent.click(navigatorStep(2));
    expectStep(2, /另一条采购流现在发起交付请求/);
    fireEvent.click(timeline().getByRole('button', { name: '查看依据' }));
    await timeline().findByText(/截至第 2 步/);
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        flowId: alternate.id,
        through: alternate.id + '#' + scene.steps[1]!.id,
      }),
    );
    await act(async () =>
      pending.resolve({
        success: false,
        revision: api.agentMock.liveModel()!.revision,
        error: '交付分析失败',
      }),
    );
    expect(await timeline().findByText('交付分析失败')).toBeVisible();
    expectStep(2, /另一条采购流现在发起交付请求/);
    showBusiness();
    expect(
      timeline().getByRole('article', { name: '本幕叙事' }),
    ).toHaveTextContent(scene.steps[1]!.narration!);
    fireEvent.click(navigation().getByRole('button', { name: primaryName }));
    expect(
      timeline().getByRole('heading', { name: primary.title }),
    ).toBeVisible();
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    expect(timeline().queryByRole('group', { name: '本句依据' })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toEqual([]);
  });

  it('shows empty navigation and disables story-only actions without a story', async () => {
    const api = readyProject(createEmptyDomainModel());
    api.story.read = vi.fn();
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
      chooseWorkbenchAction('展开伴随图');
    expect(await screen.findByText('暂无可绘制的对象。')).toBeVisible();
    expect(screen.queryByRole('group', { name: '画布工具' })).toBeNull();
    expect(await navigation().findByText('暂无故事')).toBeVisible();
    expect(api.story.read).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const palette = within(
      await screen.findByRole('dialog', { name: '快速命令' }),
    );
    expect(palette.queryByRole('option', { name: '故事工具' })).toBeNull();
    for (const name of ['对比故事变化点', '查看当前领域生命周期'])
      expect(palette.getByRole('option', { name })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    expect(
      palette.getByRole('option', { name: '收件箱 · 待确认与待讨论' }),
    ).toHaveAttribute('aria-disabled', 'false');
  });

  it('loads structural step previews by exact flow and step references', async () => {
    const api = readyProject();
    const rootPath = '/models/procurement';
    const opened = await api.projects.open(rootPath);
    if (!opened.success || !opened.snapshot) throw Error('missing workspace');
    const scope = { rootPath, revision: opened.snapshot.revision };
    const structural = opened.snapshot.flows?.find(
      (flow) => flow.source === 'structural',
    );
    if (!structural) throw Error('missing structural flow');
    const { flow } = await api.story.read({
      ...scope,
      flowId: structural.flowId,
    });
    const [step] = flow.steps;
    const input = { ...scope, flowId: flow.flowId, stepRef: step.ref };

    await expect(api.story.step(input)).resolves.toMatchObject({
      preview: { flowKind: 'primary' },
      triggers: expect.any(Array),
    });
    await expect(
      api.story.step({ ...input, stepRef: step.stepId }),
    ).rejects.toThrow('STEP_NOT_FOUND');
    await expect(
      api.story.step({ ...input, flowId: 'missing' }),
    ).rejects.toThrow('STEP_NOT_FOUND');
    await expect(
      api.story.simulate({ ...input, triggerId: 'missing' }),
    ).rejects.toThrow('TRIGGER_NOT_FOUND');
  });

  it('walks a structure with no authored story and simulates a missing confirmation without writing', async () => {
    const document = createDesktopFixture();
    const api = readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    expect(
      await within(screen.getByRole('region', { name: '业务故事' })).findByText(
        '自动推导流程（仅预览）',
      ),
    ).toBeVisible();
    if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
      chooseWorkbenchAction('展开伴随图');
    await screen.findByRole('complementary', { name: '伴随四色图' });
    await locateCanvasRequest();
    const receipt = await screen.findByRole('article', { name: '业务单据' });
    expect(receipt).toHaveTextContent('交付请求');
    expect(
      await screen.findByRole('group', { name: '画布工具' }),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole('button', {
        name: '如果违约或超时',
        expanded: false,
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /未收到履约确认/ }),
    );
    expect(
      await screen.findByRole('region', { name: '后续故事中断' }),
    ).toHaveTextContent('仅标出受影响环节');
    fireEvent.click(screen.getByRole('button', { name: '清除异常高亮' }));
    expect(screen.queryByRole('region', { name: '后续故事中断' })).toBeNull();
    expect(api.calls.persistence).toHaveLength(0);
    expect(document.stories).toEqual([]);
  });

  it('evaluates an overdue request without AI, scopes the regression to the trigger and opens the modeled branch', async () => {
    let document: DomainModelDocument = createDesktopStoryFixture();
    const [, requestStep, confirmationStep] = evidenceScene(
      document.stories[0]!,
    ).steps;
    confirmationStep.asOf = '2026-11-11T10:00:00Z';
    document = createModelSession({ document }).dispatch({
      operator: 'grow_fulfillment',
      input: {
        contractContextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
        breachOutcomes: [
          {
            requestRef: '9f790b4d-f91f-59f1-afa0-5408679f49dd',
            condition: '请求过期且未交付',
            breachRule: deliveryTimeoutRule,
            forkSource: {
              storyId: 'procurement',
              stepId: requestStep.id,
              asOf: '2026-11-12T09:00:00.000Z',
            },
            outcome: {
              kind: 'terminal',
              terminalRemedyKind: 'arbitration',
              handoff: {
                key: 'evidence.arbitration',
                name: 'Arbitration Referral',
                label: '仲裁移交',
              },
            },
          },
        ],
      },
    }).document;
    const api = readyProject(document);
    api.aiConfig.getStatus = async () =>
      aiConfigStatus({
        isConfigured: false,
        activeProviderId: null,
        activeModelId: null,
        activeModelName: null,
        thinkingLevel: 'off',
        availableModels: [],
      });
    render(
      <AiConfigurationProvider>
        <EditorScreen rootPath="/models/procurement" />
      </AiConfigurationProvider>,
    );
    await openCanvasFlowReview();
    const simulate = vi.spyOn(api.story, 'simulate');
    const save = vi
      .spyOn(api.story, 'saveCounterexample')
      .mockRejectedValueOnce(new Error('回归集暂不可写'));
    fireEvent.click(navigatorStep(2));
    const panel = openAlternatives();
    fireEvent.click(panel.getByRole('button', { name: '超时与违约' }));
    expect(panel.getByRole('combobox', { name: '履约申请' })).toHaveTextContent(
      '第 2 步 · 交付请求',
    );
    fireEvent.click(await panel.findByRole('button', { name: /^到期仍未/ }));
    expect(await panel.findByText('判定违约')).toBeVisible();
    expect(simulate).toHaveBeenCalledOnce();
    const scope = {
      rootPath: '/models/procurement',
      revision: 0,
      flowId: 'procurement',
      stepRef: 'procurement#' + requestStep.id,
    };
    expect(simulate).toHaveBeenCalledWith({
      ...scope,
      triggerId: expect.any(String),
    });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole('button', { name: '保存业务反例' }));
    const name = panel.getByRole('textbox', { name: '反例名称' });
    fireEvent.change(name, { target: { value: '期限内未交付' } });
    const submit = panel.getByRole('button', { name: '保存到业务回归集' });
    expect(submit).toBeDisabled();
    chooseOption(
      panel.getByRole('combobox', { name: '预期业务结果' }),
      '判定违约',
    );
    fireEvent.click(submit);
    expect(await panel.findByRole('alert')).toHaveTextContent('保存失败');
    expect(save).toHaveBeenCalledWith({
      ...scope,
      triggerId: simulate.mock.calls[0]![0].triggerId,
      name: '期限内未交付',
      expected: { kind: 'result', value: 'breached' },
    });
    expect(name).toHaveValue('期限内未交付');
    expect(panel.getByRole('button', { name: '重试保存' })).toBeEnabled();
    expectStep(2, /交付请求/);
    const branch = document.stories.find((s) => s.kind === 'breach_branch')!;
    fireEvent.click(
      panel.getByRole('button', { name: '查看分支「' + branch.title + '」' }),
    );
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('仲裁移交');
    expect(
      timeline().queryByRole('region', { name: '还有其他情况' }),
    ).toBeNull();
    expect(api.calls.persistence).toEqual([]);
  });

  it('limits missing credentials to the selected prefix and records the exact omission, not the current step', async () => {
    const model = createReadyChainStoryFixture();
    const api = readyProject(model);
    const verify = vi.spyOn(api.story, 'verify');
    const entityRef = evidenceScene(model.stories[0]!).steps[0]!.objectRef;
    const save = vi
      .spyOn(api.story, 'saveCounterexample')
      .mockResolvedValueOnce({
        id: '2c53c21a-d233-41ed-b83a-2de4d00176ca',
        name: '未签署协议',
        source: {
          kind: 'what_if',
          flowId: 'procurement',
          flowTitle: '采购履约流',
          stepRef: 'procurement#step-1',
          entityRef,
          entityLabel: '采购协议',
          triggerId: 'missing_evidence',
          category: 'missing_evidence',
          label: '凭证缺失',
          summary: '不提供采购协议',
        },
        input: { omit: [{ stepRef: 'procurement#step-1', entityRef }] },
        expected: {
          kind: 'omission',
          gaps: [
            {
              code: 'execution_failed',
              sceneId: 'procurement',
              stepId: 'procurement#step-2',
            },
          ],
        },
      });
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    fireEvent.click(navigatorStep(2));
    const panel = openAlternatives();
    expect(
      panel.getByRole('checkbox', { name: /第 2 步.*交付请求/ }),
    ).not.toBeChecked();
    expect(panel.queryByRole('checkbox', { name: /交付确认/ })).toBeNull();
    fireEvent.click(panel.getByRole('checkbox', { name: /第 1 步.*采购协议/ }));
    fireEvent.click(panel.getByRole('button', { name: '推演凭证缺失' }));
    expect(await panel.findByText(/已移除所选凭证/)).toBeVisible();
    const scope = {
      rootPath: '/models/procurement',
      revision: 0,
      flowId: 'procurement',
      omit: ['procurement#step-1'],
    };
    expect(verify).toHaveBeenCalledWith(scope);
    fireEvent.click(panel.getByRole('button', { name: '保存业务反例' }));
    fireEvent.change(panel.getByRole('textbox', { name: '反例名称' }), {
      target: { value: '未签署协议' },
    });
    fireEvent.click(panel.getByRole('button', { name: '保存到业务回归集' }));
    expect(await panel.findByText('已保存到业务回归集。')).toBeVisible();
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          ...scope,
          triggerId: 'missing_evidence',
          name: '未签署协议',
          stepRef: 'procurement#step-1',
          expected: {
            kind: 'omission',
            gaps: expect.arrayContaining([
              expect.objectContaining({
                stepId: expect.stringMatching(/step-2$/),
              }),
            ]),
          },
        }),
      ),
    );
    expectStep(2, /交付请求/);
    expect(api.calls.persistence).toEqual([]);
  });

  it('previews an open-ended exception for the selected request without simulating or writing it', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const modeling = spyModelingRequests(api);
    const simulate = vi.spyOn(api.story, 'simulate');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    fireEvent.click(navigatorStep(2));
    const panel = openAlternatives();
    fireEvent.click(panel.getByRole('button', { name: '补充分支' }));
    fireEvent.change(panel.getByRole('textbox', { name: '分支条件' }), {
      target: { value: '采购方主动撤单' },
    });
    fireEvent.change(panel.getByRole('textbox', { name: /谁要做什么/ }), {
      target: { value: '供货方停止交付。' },
    });
    fireEvent.click(panel.getByRole('button', { name: '预览分支' }));
    expect(panel.getByText(/发起.*交付请求.*采购方主动撤单/)).toBeVisible();
    expect(panel.getByText('供货方停止交付。')).toBeVisible();
    const submit = panel.getByRole('button', { name: '确认添加分支' });
    expect(submit).toBeDisabled();
    fireEvent.click(panel.getByRole('checkbox', { name: /允许本次修改模型/ }));
    expect(submit).toBeEnabled();
    fireEvent.click(navigatorStep(3));
    expect(
      timeline().queryByRole('region', { name: '还有其他情况' }),
    ).toBeNull();
    expect(simulate).not.toHaveBeenCalled();
    expect(modeling.starts).toEqual([]);
    expect(api.calls.persistence).toEqual([]);
  });

  it('asks about an unmodeled exception from the graph without applying a trigger or granting edit access', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const modeling = spyModelingRequests(api);
    const simulate = vi.spyOn(api.story, 'simulate');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    fireEvent.click(navigatorStep(2));
    if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
      chooseWorkbenchAction('展开伴随图');
    const current = within(
      await screen.findByRole('group', { name: '伴随图当前句' }),
    );
    fireEvent.click(current.getByRole('button', { name: '先讨论' }));
    const composer = screen.getByRole('textbox', { name: '业务场景' });
    expect(composer).toHaveFocus();
    expect((composer as HTMLTextAreaElement).value).toContain('交付请求');
    fireEvent.change(composer, { target: { value: '如果采购方主动撤单呢？' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      selection: { flowId: 'procurement', stepRef: 'procurement#step-2' },
      action: {
        kind: 'prompt',
        text: '如果采购方主动撤单呢？',
        business: true,
      },
    });
    expect(simulate).not.toHaveBeenCalled();
    expect(api.calls.persistence).toEqual([]);
  });
  it('keeps the canonical timeline usable with the companion graph folded', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    await drillIntoCanvasFlow();
    const node = container.querySelector(
      '[data-node-id="35f8cb1d-50ea-5a11-a3d0-20b967bfd12a"]',
    )!;
    fireEvent.click(node);
    const receipt = screen.getByRole('region', { name: '业务故事' });
    fireEvent.keyDown(node, { key: 'i', metaKey: true });
    expect(receipt).toBeVisible();
    expect(document.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    showBusiness();
    const details = screen.getByRole('region', { name: '业务故事' });
    expect(details).not.toHaveAttribute('inert');
    expect(
      await within(details).findByRole('article', { name: '本幕叙事' }),
    ).toBeVisible();
    const jump = within(details).getByRole('button', {
      name: '这里不对',
    });
    act(() => jump.focus());
    fireEvent.keyDown(jump, { key: 'Escape' });
    expect(document.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(
      container.querySelector(
        '[data-node-id="35f8cb1d-50ea-5a11-a3d0-20b967bfd12a"]',
      ),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('navigation', { name: '故事导航' })).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('reopens the collapsed current step and focuses it on a fresh command', async () => {
    const api = readyProject(createDesktopStoryFixture());
    render(<EditorScreen rootPath="/models/procurement" />);
    await selectCanvasFlow();
    const reading = await screen.findByLabelText('故事阅读区');
    const jump = async () => {
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
        target: { value: '交付请求' },
      });
      const results = within(
        await screen.findByRole('group', { name: '流程与步骤' }),
      );
      fireEvent.click(
        results.getByRole('option', { name: /交付请求 · 发起.*采购履约流/ }),
      );
      await waitFor(() =>
        expect(
          within(reading).getByRole('button', {
            name: /发起.*交付请求/,
            expanded: true,
          }),
        ).toHaveFocus(),
      );
    };
    await jump();
    const toggle = within(reading).getByRole('button', {
      name: /发起.*交付请求/,
      expanded: true,
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await jump();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(api.calls.persistence).toEqual([]);
  });

  it('reveals a command-palette target and reopens the companion graph at the pinned step', async () => {
    readyProject(createDesktopStoryFixture());
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await selectCanvasFlow();
    fireEvent.click(navigatorStep(2));
    expectStep(2, /交付请求/);
    const story = screen.getByRole('region', { name: '业务故事' });
    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    expect(story).toBeVisible();
    expect(document.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '交付确认' },
    });
    fireEvent.click(
      within(screen.getByRole('group', { name: '业务对象' })).getByRole(
        'option',
        { name: /交付确认/ },
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: '交付确认（履约确认）',
        }),
      ).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(story).toBeVisible();
    expectStep(2, /交付请求/);
  });

  it('opens the selected domain acceptance step and returns without running a request', async () => {
    const model = createCatalogModel();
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
    render(<EditorScreen rootPath="/models/catalog" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    const delivery = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    selectWorkbenchTab('Bruno 黑盒验收');
    const section = await delivery.findByText(/^Bruno 验收用例 ·/);
    if (!section.closest('details')?.open) fireEvent.click(section);
    chooseOption(
      await delivery.findByRole('combobox', { name: '验收流程' }),
      '出版',
    );
    const cases = within(
      await delivery.findByRole('list', { name: '验收用例' }),
    );
    const chapter =
      /正向 HTTP 请求 · 第 2 步 · add《thing\.chapter》 · POST \/publishers\/\{publisherId\}\/chapters · publish#add · 预期 HTTP 201/;
    fireEvent.click(cases.getByRole('button', { name: chapter }));
    fireEvent.click(delivery.getByRole('button', { name: '打开联调' }));
    const drawer = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(
      drawer.getByRole('combobox', { name: '联调步骤' }),
    ).toHaveTextContent(/^02 ·/);
    fireEvent.click(drawer.getByRole('button', { name: '返回 Bruno 验收' }));
    expect(
      await screen.findByRole('button', {
        name: chapter,
        pressed: true,
      }),
    ).toBeVisible();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('zooms from a fulfillment step to the supporting aggregate and restores the story cursor', async () => {
    const model = createDesktopStoryFixture();
    const support = createCatalogModel();
    const story = model.stories[0]!;
    const request = evidenceScene(story).steps[1]!;
    model.entities.push(...support.entities);
    model.relationships.push(...support.relationships, {
      type: 'relationship',
      id: 'request-catalog',
      kind: 'references',
      sourceRef: request.objectRef,
      targetRef: catalogIds.publisher,
      label: '引用出版方',
    });
    model.stories.push(...support.stories);
    readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await selectCanvasFlow();
    const stage = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    fireEvent.click(
      await stage.findByRole('button', { name: /发起.*交付请求/ }),
    );
    await selectStoryTool('查看当前领域生命周期');
    const zoom = within(
      await screen.findByRole('region', { name: '领域生命周期' }),
    );
    expect(
      zoom.getByRole('heading', { name: '弹性边界独立性契约' }),
    ).toBeVisible();
    expect(zoom.getByText(/交付请求 → party.publisher/)).toBeVisible();
    expect(zoom.getByText('Intro')).toBeVisible();
    expect(zoom.getByText('未声明边界隔离约束。')).toBeVisible();
    expect(screen.getByRole('region', { name: '领域聚合' })).toBeVisible();
    fireEvent.click(zoom.getByRole('button', { name: '商品采购' }));
    expect(
      zoom.getByRole('heading', { name: '商品采购 · 聚合生命周期' }),
    ).toBeVisible();
    fireEvent.click(zoom.getByRole('button', { name: '上一个边界' }));
    expect(
      zoom.getByRole('heading', { name: '目录 · 聚合生命周期' }),
    ).toBeVisible();
    fireEvent.click(zoom.getByRole('button', { name: '下一个边界' }));
    expect(
      zoom.getByRole('heading', { name: '商品采购 · 聚合生命周期' }),
    ).toBeVisible();
    fireEvent.click(zoom.getByRole('button', { name: /返回故事全景/ }));
    await screen.findByRole('region', { name: '故事时间线' });
    expectStep(2, /发起.*交付请求/);
  });

  it('compares authored stories in place and preserves the graph and story when returning', async () => {
    const model = createDesktopStoryFixture();
    const base = model.stories[0]!;
    const alternative = copyProcurementStory(
      base,
      'alternate-procurement',
      '第二个采购例子',
    );
    alternative.tags = [`variation:${base.id}`];
    evidenceScene(alternative).steps.splice(2);
    model.stories.push(alternative);
    readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    const graph = await screen.findByRole('complementary', {
      name: '伴随四色图',
    });
    await selectCanvasFlow();
    fireEvent.click(navigatorStep(1));
    await selectStoryTool('对比故事变化点');
    const comparison = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    expect(
      comparison.getByRole('combobox', { name: '选择对照故事' }),
    ).toHaveTextContent(alternative.title);
    expect(
      await comparison.findByRole('radio', { name: '单侧步骤 1' }),
    ).toBeVisible();
    const rows = comparison.getAllByRole('article');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const toggle = row.querySelector<HTMLElement>(
        '[data-variation-row-toggle]',
      )!;
      if (toggle.getAttribute('aria-expanded') === 'false')
        fireEvent.click(toggle);
    }
    const unmatched = comparison.getByText('无对应步骤').parentElement!;
    expect(
      within(unmatched).queryByRole('button', { name: /查看这一步/ }),
    ).toBeNull();
    fireEvent.click(
      within(rows[1]!).getByRole('button', {
        name: alternative.title + ' · 查看这一步',
      }),
    );
    expect(
      await screen.findByRole('heading', { name: alternative.title }),
    ).toBeVisible();
    expectStep(2, /交付请求/);
    expect(
      timeline().getByRole('group', { name: '流程分析' }),
    ).toHaveTextContent('共 2 步');
    fireEvent.click(
      await screen.findByRole('button', { name: '返回双例同屏对照' }),
    );
    expect(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    ).toBeVisible();
    expect(screen.getByRole('complementary', { name: '伴随四色图' })).toBe(
      graph,
    );
    fireEvent.click(screen.getByRole('button', { name: '返回故事全景' }));
    expect(
      await screen.findByRole('heading', { name: base.title }),
    ).toBeVisible();
    expectStep(1, /采购协议/);
    expect(
      timeline().getByRole('group', { name: '流程分析' }),
    ).toHaveTextContent('共 3 步');
    expect(screen.getByRole('complementary', { name: '伴随四色图' })).toBe(
      graph,
    );
  });

  it('retries a failed structural story read and restores the preview without creating an authored story', async () => {
    const api = readyProject(createDesktopFixture());
    const read = vi
      .spyOn(api.story, 'read')
      .mockRejectedValueOnce(new Error('故事正文暂不可用'));
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const banner = within(screen.getByRole('region', { name: '业务故事' }));
    expect(await banner.findByRole('alert')).toHaveTextContent(
      '故事正文暂不可用',
    );
    fireEvent.click(banner.getByRole('button', { name: '重新读取' }));
    expect(await banner.findByText('自动推导流程（仅预览）')).toBeVisible();
    expect(
      await banner.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    await waitFor(() => expect(banner.queryByRole('alert')).toBeNull());
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]).toEqual(read.mock.calls[0]);
    expect(api.calls.persistence).toEqual([]);
  });

  it('moves from both keyboard landing points, stops at the ends and leaves action controls alone', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const start = vi.spyOn(api.chainDebug, 'startSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    const user = userEvent.setup();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await screen.findByRole('complementary', { name: '伴随四色图' });
    chooseWorkbenchAction('收起伴随图');
    await openCanvasFlowReview();
    const toggle = activeStep();
    const reading = toggle.closest<HTMLElement>(
      '[data-workbench-story-reading]',
    )!;
    act(() => toggle.focus());
    await user.keyboard('{ArrowLeft}');
    expectStep(1, /采购协议/);
    await user.keyboard('{ArrowRight}');
    expectStep(2, /交付请求/);
    expect(activeStep()).toHaveFocus();
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('交付请求');
    act(() => reading.focus());
    await user.keyboard('{ArrowRight}');
    expectStep(3, /交付确认/);
    expect(activeStep()).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expectStep(3, /交付确认/);
    act(() => reading.focus());
    await user.keyboard('{ArrowLeft}');
    expectStep(2, /交付请求/);
    expect(activeStep()).toHaveFocus();
    const action = timeline().getByRole('button', { name: '这里不对' });
    act(() => action.focus());
    await user.keyboard('{ArrowLeft}');
    expect(action).toHaveFocus();
    expectStep(2, /交付请求/);
    expect(container.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    expect(start).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toEqual([]);
  });

  it('does not replace a newer selection or steal composer focus when a prefix verification resolves late', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const verify = api.story.verify;
    const gate = deferred<void>();
    const pending = vi
      .spyOn(api.story, 'verify')
      .mockImplementationOnce(async (input) => {
        await gate.promise;
        return verify(input);
      });
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    fireEvent.click(navigatorStep(2));
    fireEvent.click(timeline().getByRole('button', { name: '查看依据' }));
    expect(await timeline().findByText(/正在验证前 2 步/)).toBeVisible();
    expect(pending).toHaveBeenCalledWith(
      expect.objectContaining({ through: 'procurement#step-2' }),
    );
    await showEngineering();
    fireEvent.click(navigatorStep(3));
    const composer = screen.getByRole('textbox', { name: '业务场景' });
    act(() => composer.focus());
    await act(async () => {
      gate.resolve();
      await pending.mock.results[0]!.value;
    });
    expect(composer).toHaveFocus();
    expectStep(3, /交付确认/);
    expect(timeline().queryByRole('region', { name: '本步验证' })).toBeNull();
    expect(timeline().queryByRole('group', { name: '本句依据' })).toBeNull();
    expect(api.calls.persistence).toEqual([]);
  });

  it('returns from the glossary to the same step without running a request', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const start = vi.spyOn(api.chainDebug, 'startSession');
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    fireEvent.click(navigatorStep(2));
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await findGlossary();
    expect(screen.queryByRole('region', { name: '业务故事' })).toBeNull();
    fireEvent.keyDown(glossary, { key: '1', metaKey: true });
    await waitFor(() => expect(glossary).not.toBeInTheDocument());
    expectStep(2, /交付请求/);
    expect(
      timeline().getByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('交付请求');
    expect(start).not.toHaveBeenCalled();
    expect(api.calls.persistence).toEqual([]);
  });
});
