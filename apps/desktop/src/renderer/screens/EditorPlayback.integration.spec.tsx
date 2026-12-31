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
  createDesktopStoryFixture,
  deliveryTimeoutRule,
  storySnapshot,
} from '@evidence/desktop-testing/story';
import {
  resolveStoryTraces,
  upsertStoryComposition,
} from '@evidence/model-core';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import { createEmptyDomainModel } from '@evidence/schema';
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
  createReadyChainStoryFixture,
  deferred,
  drillIntoCanvasFlow,
  expandNavigatorGroup,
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
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';

async function showEntireStory() {
  const graph = within(
    screen.getByRole('complementary', { name: '伴随四色图' }),
  );
  await graph.findByRole('radio', { name: '整个故事', checked: true });
}

async function locateCanvasRequest() {
  await showEntireStory();
  const canvas = within(
    screen.getByRole('complementary', { name: '伴随四色图' }),
  );
  fireEvent.click(canvas.getByRole('button', { name: /^交付请求（/ }));
  const action = canvas.getByRole('button', { name: '定位关联故事' });
  if (action.hasAttribute('aria-haspopup')) {
    fireEvent.keyDown(action, { key: 'Enter' });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /第 2 步 交付请求/ }),
    );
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

describe('Editor playback', () => {
  it('opens the business timeline and retells in place without opening the canvas', async () => {
    readyProject(createDesktopStoryFixture());
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    expect(
      await screen.findByRole('heading', { name: '还没有业务故事' }),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: '业务故事复述' })).toBeNull();
    await openCanvasFlowReview();
    const retelling = within(
      await screen.findByRole('region', { name: '业务故事复述' }),
    );
    const story = within(screen.getByRole('region', { name: '业务故事' }));
    const receipt = await story.findByRole('article', { name: '业务单据' });
    expect(receipt).toBeVisible();
    expect(story.queryByRole('button', { name: '详细过程' })).toBeNull();
    fireEvent.click(retelling.getByRole('button', { name: '从头讲一遍' }));
    expect(story.getByRole('article', { name: '业务单据' })).toBe(receipt);
    expect(story.getByRole('article', { name: '本幕叙事' })).toBeVisible();
    expect(container.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
  });

  it('starts explicitly scoped sample completion while hiding the engineering gap', async () => {
    const model = createDesktopStoryFixture();
    const flow = model.stories[0]!;
    const step = flow.steps[0]!;
    delete step.asOf;
    const receipt = model.entities.find(({ id }) => id === step.workObjectRef)!;
    receipt.attributes = receipt.attributes?.filter(
      ({ timeRole }) => !timeRole,
    );
    const api = readyProject(model);
    const modeling = spyModelingRequests(api);
    withDeliveryAnalysis(api);
    render(
      <AiConfigurationProvider>
        <EditorScreen rootPath="/models/procurement" />
      </AiConfigurationProvider>,
    );
    await openCanvasFlowReview();
    await screen.findByRole('region', { name: '业务故事复述' });
    expect(
      screen.queryByRole('button', { name: '澄清第 1 步规范缺口' }),
    ).toBeNull();
    const sampleCompletion = await screen.findByRole('button', {
      name: /^补全前 1 步示例单据/,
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

  it.each([1, 3, 7])(
    'preserves the selected branch and its open facts across %i lens round trips',
    async (roundTrips) => {
      const doc = createDesktopStoryFixture({ withFixture: true });
      const [primary] = doc.stories;
      doc.stories.push({
        type: 'story',
        id: 'late-delivery',
        kind: 'breach_branch',
        title: '逾期交付',
        primaryContextRef: primary.primaryContextRef,
        forkedFrom: { storyId: primary.id, stepId: primary.steps[1]!.id },
        steps: [{ ...primary.steps[2]!, sequence: 1 }],
      });
      const api = readyProject(doc);
      const read = vi.spyOn(api.story, 'read');
      render(<EditorScreen rootPath="/models/procurement" />);
      await openCanvasFlowReview(/逾期交付/);
      await screen.findByRole('region', { name: '业务故事复述' });
      const drawer = within(
        await screen.findByRole('region', { name: '业务故事' }),
      );
      expect(drawer.getByRole('heading', { name: '逾期交付' })).toBeVisible();
      expect(
        await drawer.findByRole('article', { name: '业务单据' }),
      ).toBeVisible();
      const facts = drawer
        .getByText('此前已完成的步骤', { exact: false })
        .closest('details');
      expect(facts).not.toHaveAttribute('open');
      fireEvent.click(drawer.getByText('此前已完成的步骤'));
      await act(async () => fireEvent(facts!, new Event('toggle')));
      expect(facts).toHaveAttribute('open');
      for (let index = 0; index < roundTrips; index++) {
        fireEvent.keyDown(window, { key: 'D', shiftKey: true });
        expect(
          drawer
            .getAllByRole('region', { name: '工程契约 X 光' })
            .every((region) => region.checkVisibility?.() ?? true),
        ).toBe(true);
        expect(
          drawer.getByRole('region', { name: '字段契约与来源锁' }),
        ).toBeVisible();
        showBusiness();
        const restored = within(
          screen.getByRole('region', { name: '业务故事' }),
        );
        expect(
          restored.getByRole('heading', { name: '逾期交付' }),
        ).toBeVisible();
        expect(
          restored.getByRole('article', { name: '业务单据' }),
        ).toBeVisible();
        expect(
          restored.getByText('此前已完成的步骤').closest('details'),
        ).toHaveAttribute('open');
      }
      await waitFor(() =>
        expect(read).toHaveBeenCalledWith(
          expect.objectContaining({ flowId: 'late-delivery' }),
        ),
      );
      fireEvent.keyDown(window, { key: 'D', shiftKey: true });
      const chain = await openChainWorkbench();
      expect(chain.getByRole('tab', { name: '正向联调' })).toBeVisible();
      fireEvent.keyDown(chain.getByRole('tab', { name: '正向联调' }), {
        key: 'Escape',
      });
      expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
      expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
      showBusiness();
      expect(
        screen.getByRole('button', { name: '流程上下文与走查历史' }),
      ).toBeVisible();
      expect(
        screen.getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('交付确认');
      expect(screen.getByRole('group', { name: '故事演练' })).toHaveTextContent(
        '01 / 01',
      );
      if (roundTrips === 1) {
        fireEvent.keyDown(window, { key: 'D', shiftKey: true });
        const reading = drawer.getByLabelText('故事阅读区');
        reading.scrollTop = 130;
        fireEvent.scroll(reading);
        await selectCanvasFlow();
        showBusiness();
        fireEvent.click(
          screen.getByRole('button', { name: '流程上下文与走查历史' }),
        );
        fireEvent.click(screen.getByRole('button', { name: '后退 (Alt+[)' }));
        await drawer.findByRole('region', { name: '工程契约 X 光' });
        expect(drawer.getByRole('heading', { name: '逾期交付' })).toBeVisible();
        expect(reading.scrollTop).toBe(130);
        fireEvent.click(
          screen.getByRole('button', { name: '流程上下文与走查历史' }),
        );
        expect(
          screen.getByRole('button', { name: '前进 (Alt+])' }),
        ).toBeEnabled();
      }
    },
  );

  it('shows scenes and What-If in the story rail without a canvas callout when stepping or clicking nodes', async () => {
    const doc = createDesktopStoryFixture({ withFixture: true });
    const api = readyProject(doc);
    api.story.read = vi.fn(async ({ flowId }) =>
      storySnapshot(
        resolveStoryTraces(api.agentMock.liveModel()!.document),
        flowId,
      ),
    );
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await showEngineering();
    const drawer = within(
      screen.getByRole('complementary', { name: '业务流' }),
    );
    expandNavigatorGroup('履约故事');
    expect(drawer.queryByText('流程步骤')).toBeNull();
    expect(drawer.queryByRole('button', { name: '播放模拟' })).toBeNull();
    await openCanvasFlowReview();
    await screen.findByRole('region', { name: '业务故事复述' });
    expect(
      await screen.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    chooseWorkbenchAction('展开伴随图');
    const graph = await screen.findByRole('complementary', {
      name: '伴随四色图',
    });
    const viewport = graph.querySelector<HTMLElement>(
      '[data-region="canvas-viewport"]',
    )!;
    const canvas = within(viewport);
    expect(canvas.queryByRole('region', { name: '当前步叙事' })).toBeNull();
    const review = screen.getByRole('region', { name: '业务故事' });
    expect(review.querySelectorAll('[data-story-step]')).toHaveLength(3);
    await locateCanvasRequest();
    expect(review.querySelector('[aria-current="step"]')).toHaveAttribute(
      'data-story-step',
      '2',
    );
    expect(canvas.queryByRole('region', { name: '当前步叙事' })).toBeNull();
    expect(canvas.queryByRole('button', { name: '推演此步' })).toBeNull();
    const story = within(screen.getByRole('region', { name: '业务故事' }));
    expect(story.getByRole('article', { name: '业务单据' })).toHaveTextContent(
      '交付请求',
    );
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
    await act(async () => undefined);
    fireEvent.click(
      story.getByRole('button', {
        name: '如果违约或超时',
        expanded: false,
      }),
    );
    expect(
      story.getByRole('heading', { name: '如果违约或超时' }),
    ).toBeVisible();
    const confirmation = screen.getByRole('button', { name: /^交付确认（/ });
    fireEvent.click(confirmation);
    fireEvent.click(canvas.getByRole('button', { name: '定位关联故事' }));

    for (let click = 0; click < 2; click += 1) {
      fireEvent.click(confirmation);
      expect(confirmation).toHaveAttribute('aria-pressed', 'true');
      expect(
        screen.getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('交付确认');
    }
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    expect(
      within(screen.getByRole('group', { name: '对象操作' })).getByText(
        '交付确认',
      ),
    ).toBeVisible();
    expect(
      story.getByRole('region', { name: '字段契约与来源锁' }),
    ).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    showBusiness();
    expect(screen.getByRole('article', { name: '业务单据' })).toHaveTextContent(
      '交付确认',
    );
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    expect(
      story.getByRole('region', { name: '字段契约与来源锁' }),
    ).toBeVisible();
    showBusiness();
    fireEvent.click(confirmation);
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(canvas.queryByRole('region', { name: '当前步叙事' })).toBeNull();
    expect(container.querySelector('[data-region="canvas-viewport"]')).toBe(
      viewport,
    );
    expect(api.story.read).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole('button', { name: '流程上下文与走查历史' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '返回业务流全景' }));
    expect(screen.getByRole('group', { name: '故事演练' })).toHaveTextContent(
      '00 / 03',
    );
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(viewport).toHaveAttribute('data-flow-id', 'procurement');
  });

  it('opens a journey in the review sidebar at the overview and synchronizes its selected act', async () => {
    const document = createDesktopStoryFixture();
    const source = document.stories[0]!;
    const root = {
      ...source,
      id: 'settlement',
      title: '结算',
      prerequisites: [
        { storyId: source.id, alias: 'sub1' },
        { storyId: source.id, alias: 'sub2' },
      ],
      steps: [source.steps[0]!],
    };
    document.stories.push(root);
    upsertStoryComposition(document, {
      type: 'journey',
      id: 'checkout',
      title: '采购结算旅程',
      rootStoryId: root.id,
      prerequisiteBindings: [],
      roleBindings: [],
    });
    readyProject(document);
    render(<EditorScreen rootPath="/models/procurement" />);
    await showEngineering();
    const drawer = await screen.findByRole('complementary', { name: '业务流' });
    const left = within(drawer);
    const sources = within(left.getByRole('region', { name: '业务故事导航' }));
    expect(sources.queryByRole('tree')).toBeNull();
    const journey = sources.getByRole('button', { name: '采购结算旅程' });
    expect(journey).toBeVisible();
    expandNavigatorGroup('履约故事');
    const fulfillment = left.getByRole('region', { name: '履约故事' });
    expect(fulfillment).toBeVisible();
    const details = within(
      within(fulfillment).getByRole('region', { name: '履约详情导航' }),
    );
    expect(details.queryByRole('button', { name: /采购结算旅程/ })).toBeNull();
    const tree = details.getByRole('tree', { name: '履约详情列表' });
    expect(journey.compareDocumentPosition(tree)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    if (journey.getAttribute('aria-expanded') === 'false')
      fireEvent.click(journey);
    fireEvent.click(await screen.findByRole('button', { name: '装配旅程' }));
    const acts = within(await sources.findByRole('list', { name: '装配分幕' }));
    expect(
      sources.getByRole('button', { name: '采购结算旅程' }),
    ).toHaveAttribute('aria-expanded', 'true');
    const first = acts.getByRole('button', { name: /^1\..*sub1/ });
    const second = acts.getByRole('button', { name: /^2\..*sub2/ });
    const last = acts.getByRole('button', { name: /^3\..*结算/ });
    expect(first).toHaveAttribute('aria-current', 'true');
    expect(second).not.toHaveAttribute('aria-current');
    expect(last).not.toHaveAttribute('aria-current');
    expect(acts.queryByRole('list')).toBeNull();
    expect(
      await within(screen.getByRole('group', { name: '故事演练' })).findByText(
        '01 / 07',
      ),
    ).toBeVisible();

    const reading = screen.getByLabelText('故事阅读区');
    reading.scrollTop = 64;
    fireEvent.scroll(reading);
    fireEvent.click(second);
    expect(second).toHaveAttribute('aria-current', 'true');
    expect(last).not.toHaveAttribute('aria-current');
    const transport = within(screen.getByRole('group', { name: '故事演练' }));
    expect(
      within(screen.getByRole('region', { name: '业务故事' })).getByText(
        /幕 2 · sub2/,
      ),
    ).toBeVisible();
    expect(transport.getByText('04 / 07')).toBeVisible();
    const right = within(screen.getByRole('region', { name: '业务故事' }));
    expect(right.getByRole('heading', { name: /sub2/ })).toBeVisible();
    reading.scrollTop = 490;
    fireEvent.scroll(reading);
    const history = (name: string) => {
      fireEvent.click(
        right.getByRole('button', { name: '流程上下文与走查历史' }),
      );
      fireEvent.click(screen.getByRole('button', { name }));
    };
    const contractAt = (sequence: number) =>
      reading.querySelector(
        `[data-story-step="${sequence}"] [data-engineering-contract]`,
      );
    history('后退 (Alt+[)');
    await waitFor(() => expect(contractAt(1)).toHaveFocus());
    expect(reading.scrollTop).toBe(64);
    expect(first).toHaveAttribute('aria-current', 'true');
    history('前进 (Alt+])');
    await waitFor(() => expect(contractAt(4)).toHaveFocus());
    expect(reading.scrollTop).toBe(490);

    fireEvent.click(screen.getByRole('button', { name: '折叠全部' }));
    expect(journey).toHaveAttribute('aria-expanded', 'false');
    expect(sources.queryByRole('list', { name: '装配分幕' })).toBeNull();
    expect(left.queryByRole('treeitem')).toBeNull();
    fireEvent.click(left.getByRole('button', { name: '筛选故事' }));
    chooseOption(left.getByRole('combobox', { name: '流程类型' }), '业务故事');
    expect(left.queryByRole('region', { name: '履约详情导航' })).toBeNull();
    expect(left.queryByRole('region', { name: '履约故事' })).toBeNull();
    expect(left.getByRole('region', { name: '业务故事导航' })).toBeVisible();
    expect(sources.getByRole('button', { name: '采购结算旅程' })).toBeVisible();
    expect(transport.getByText('04 / 07')).toBeVisible();

    chooseWorkbenchAction('收起流程导航');
    await waitFor(() =>
      expect(
        screen.queryByRole('complementary', { name: '业务流' }),
      ).toBeNull(),
    );
    chooseWorkbenchAction('展开流程导航');
    expect(
      await screen.findByRole('complementary', { name: '业务流' }),
    ).toBeVisible();
    expect(transport.getByText('04 / 07')).toBeVisible();
    showBusiness();
    expect(
      await right.findByRole('article', { name: '业务单据' }),
    ).toBeVisible();
  });

  it('shares the engineering rail flow with the review sidebar and follows its pinned step', async () => {
    const document = createReadyChainStoryFixture();
    const primary = document.stories[0]!;
    const branch = {
      ...primary,
      id: 'late',
      title: '逾期交付',
      kind: 'breach_branch' as const,
      forkedFrom: { storyId: primary.id, stepId: primary.steps[1]!.id },
      steps: [{ ...primary.steps[2]!, sequence: 1 }],
    };
    document.stories.push(branch);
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
    api.chainDebug.startSession = vi.fn(
      async ({ flowId }): Promise<ChainSnapshot> => ({
        flowId,
        caseReceipts: {},
        steps: document.stories
          .find(({ id }) => id === flowId)!
          .steps.map((step) => ({
            ref: `${flowId}#${step.id}`,
            routeId: step.id,
            contextRef: primary.primaryContextRef,
            entityId: step.workObjectRef,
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
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    const left = within(screen.getByRole('complementary', { name: '业务流' }));
    expandNavigatorGroup('履约故事');
    const right = await openChainWorkbench();
    const select = await right.findByRole('combobox', { name: '联调业务流' });
    expect(select).toHaveTextContent(`${primary.title}3/3 就绪`);
    chooseOption(select, /逾期交付.*就绪/);
    expect(left.getByRole('treeitem', { name: /逾期交付/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await waitFor(() =>
      expect(api.chainDebug.startSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ flowId: branch.id }),
      ),
    );
    fireEvent.click(left.getByRole('treeitem', { name: /采购履约流/ }));
    expect(select).toHaveTextContent(primary.title);
    const stepToggle = (sequence: number) =>
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector<HTMLElement>(
          `[data-story-step="${sequence}"] [data-story-step-toggle]`,
        )!;
    // The rail updates immediately. Wait for the newly selected story's steps.
    await waitFor(() => expect(stepToggle(3)).toBeVisible());
    fireEvent.click(stepToggle(3));
    expect(await right.findByLabelText('请求 URL')).toHaveTextContent(
      `/${primary.steps[2]!.id}`,
    );
    fireEvent.click(stepToggle(2));
    expect(right.getByLabelText('请求 URL')).toHaveTextContent(
      `/${primary.steps[1]!.id}`,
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
    const stage = within(storyRegion);
    fireEvent.click(await stage.findByRole('button', { name: '下一步' }));
    const tools = stage.getByRole('button', { name: '故事工具' });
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
    await waitFor(() => expect(tools).toHaveFocus());
  });

  it('returns from chain debug to the pinned central contract and Escape never exits the flow', async () => {
    const api = readyProject(createDesktopStoryFixture());
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await selectCanvasFlow();
    await screen.findByRole('heading', { name: '采购履约流' });
    await locateCanvasRequest();
    await showEngineering();
    const stage = within(screen.getByRole('region', { name: '业务故事' }));
    await stage.findByRole('region', { name: '字段契约与来源锁' });
    const step = screen
      .getByRole('region', { name: '业务故事' })
      .querySelector('[data-story-step="2"]') as HTMLElement;
    const central = within(step).getByRole('region', { name: '工程契约 X 光' });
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
    expect(chain.getAllByRole('tab')).toHaveLength(2);
    fireEvent.click(chain.getByRole('button', { name: '查看中央契约 ↗' }));
    await waitFor(() => expect(central).toHaveFocus());
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
    showBusiness();
    const story = await screen.findByRole('region', { name: '业务故事' });
    expect(
      screen.getByRole('button', { name: '流程上下文与走查历史' }),
    ).toBeVisible();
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
    expect(
      screen.getByRole('button', { name: '流程上下文与走查历史' }),
    ).toBeVisible();
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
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
    api.story.read = vi.fn(async ({ flowId }) =>
      storySnapshot(
        resolveStoryTraces(api.agentMock.liveModel()!.document),
        flowId,
      ),
    );
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    await drillIntoCanvasFlow();
    await screen.findByRole('region', { name: '工程契约 X 光' });
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    await showEntireStory();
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
    expect(screen.queryByRole('button', { name: '如果违约或超时' })).toBeNull();
    expect(screen.queryByRole('region', { name: '如果违约或超时' })).toBeNull();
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
    const alternate = structuredClone(primary);
    alternate.id = 'zz-other-procurement';
    alternate.title = '另一条采购履约流';
    alternate.steps[0]!.narration = '另一条采购流从签署采购协议开始。';
    alternate.steps[1]!.narration = '另一条采购流现在发起交付请求。';
    alternate.steps = alternate.steps.map((step) => ({
      ...step,
      basedOn: step.basedOn.map((ref) => ref.replace(primary.id, alternate.id)),
    }));
    document.stories.push(alternate);
    const api = readyProject(document);
    const pending = deferred<LiveDeliveryResult>();
    const preview = vi
      .spyOn(api.projects, 'deliveryLivePreview')
      .mockReturnValue(pending.promise);
    const read = vi.spyOn(api.story, 'read');
    const step = vi.spyOn(api.story, 'step');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    const primaryName = / · 采购履约流(?: ·|$)/;
    await openCanvasFlowReview(primaryName);
    const stage = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    expect(
      await stage.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    await waitFor(() => expect(preview).toHaveBeenCalled());

    await selectCanvasFlow(/另一条采购履约流/);
    expect(
      await stage.findByText(alternate.steps[0]!.narration!),
    ).toBeVisible();
    expect(
      stage.getByRole('progressbar', { name: '正在分析流程' }),
    ).toBeVisible();
    fireEvent.click(stage.getByRole('button', { name: '下一步' }));
    expect(
      await stage.findByText(alternate.steps[1]!.narration!),
    ).toBeVisible();
    expect(stage.getByText('02 / 03')).toBeVisible();
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: alternate.id,
          stepRef: `${alternate.id}#${alternate.steps[1]!.id}`,
        }),
      ),
    );

    await act(async () =>
      pending.resolve({
        success: false,
        revision: api.agentMock.liveModel()!.revision,
        error: '交付分析失败',
      }),
    );
    expect(await stage.findByText('流程分析失败')).toBeVisible();
    expect(stage.getByText(alternate.steps[1]!.narration!)).toBeVisible();
    const navigation = await selectCanvasFlow(primaryName);
    expect(
      navigation.getByRole('treeitem', { name: primaryName }),
    ).toHaveAttribute('aria-selected', 'true');
    showBusiness();
    await screen.findByRole('region', { name: '业务故事复述' });
    expect(
      await stage.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    expect(read.mock.calls.map(([{ flowId }]) => flowId)).toEqual([
      primary.id,
      alternate.id,
    ]);
    expect(invoke).not.toHaveBeenCalled();
    expect(api.calls.persistence).toEqual([]);
  });

  it('shows an empty flow drawer only for an empty canvas', async () => {
    const api = readyProject(createEmptyDomainModel());
    api.story.read = vi.fn();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    expect(await screen.findByText('暂无业务流')).toBeVisible();
    expect(api.story.read).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const palette = within(
      await screen.findByRole('dialog', { name: '快速命令' }),
    );
    for (const name of ['故事工具', '修改意见', '假设违约或超时'])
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
    chooseWorkbenchAction('展开伴随图');
    await screen.findByRole('complementary', { name: '伴随四色图' });
    await locateCanvasRequest();
    const receipt = await screen.findByRole('article', { name: '业务单据' });
    expect(receipt).toHaveTextContent('交付请求');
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

  it('evaluates an overdue request offline and can play its previously modeled branch', async () => {
    let document = createDesktopStoryFixture();
    const [, requestStep, confirmationStep] = document.stories[0]!.steps;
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
    const sandbox = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    await sandbox.findByRole('article', { name: '业务单据' });
    chooseWorkbenchAction('展开伴随图');
    await screen.findByRole('complementary', { name: '伴随四色图' });
    const next = screen.getByRole('button', { name: '下一步' });
    fireEvent.click(next);
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[data-story-step="2"]'),
    ).toHaveAttribute('aria-current', 'step');
    fireEvent.click(
      await screen.findByRole('button', {
        name: '如果违约或超时',
        expanded: false,
      }),
    );
    fireEvent.click(await sandbox.findByRole('button', { name: /^到期仍未/ }));
    expect(
      sandbox.queryByRole('button', { name: '和 AI 一起续写异常分支' }),
    ).toBeNull();
    expect(
      sandbox.getByRole('region', { name: '已约定的异常处置' }),
    ).toHaveTextContent('请求过期且未交付');
    expect(
      sandbox.getByRole('button', { name: '查看分支「仲裁移交」' }),
    ).toBeEnabled();
    expect(
      await sandbox.findByRole('region', { name: '后续故事中断' }),
    ).toHaveTextContent('第 3 步 · 交付确认');
    fireEvent.click(screen.getByRole('radio', { name: '当前步骤' }));
    expect(
      screen.getByRole('button', { name: '定位第 3 步：交付确认' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: /^交付请求（/ }),
    ).toHaveTextContent('触发违约');
    expect(next).toBeDisabled();
    expect(api.calls.persistence).toHaveLength(0);
    expect(sandbox.queryByRole('button', { name: /手动登记/ })).toBeNull();
    expect(sandbox.getByRole('button', { name: '配置 AI' })).toBeEnabled();
    fireEvent.click(
      sandbox.getByRole('button', { name: '查看分支「仲裁移交」' }),
    );
    await waitFor(() =>
      expect(
        sandbox.getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('仲裁移交'),
    );
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[aria-current="step"]'),
    ).toHaveTextContent('仲裁移交');
    fireEvent.click(
      await screen.findByRole('button', { name: '流程上下文与走查历史' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回《采购履约流》' }),
    );
    await waitFor(() =>
      expect(
        sandbox.getByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('交付请求'),
    );
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[aria-current="step"]'),
    ).toHaveAttribute('data-story-step', '2');
  });

  it('sends an open-ended exception with the current request and no deterministic trigger', async () => {
    const document = createDesktopStoryFixture();
    const request = document.stories[0]!.steps[1]!;
    const api = readyProject(document);
    const modeling = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const story = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    await story.findByRole('article', { name: '业务单据' });
    chooseWorkbenchAction('展开伴随图');
    await screen.findByRole('complementary', { name: '伴随四色图' });
    fireEvent.click(story.getByRole('button', { name: '下一步' }));
    fireEvent.click(
      await story.findByRole('button', {
        name: '如果违约或超时',
        expanded: false,
      }),
    );
    expect(
      await screen.findByRole('button', { name: /^到期仍未/, pressed: false }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: '移除对话对象' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: '和 AI 一起续写异常分支' }),
    );
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(screen.getByRole('button', { name: /^交付请求（/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const input = screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    expect(input).toHaveFocus();
    expect((input as HTMLTextAreaElement).value).toContain('续写异常分支');
    fireEvent.change(input, { target: { value: '如果采购方主动撤单呢？' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      selection: {
        flowId: 'procurement',
        stepRef: `procurement#${request.id}`,
      },
      action: {
        kind: 'prompt',
        text: '如果采购方主动撤单呢？',
        business: true,
      },
    });
    expect(request.workObjectRef).toBeTruthy();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('plays on the stage with the companion graph folded', async () => {
    const api = readyProject(createDesktopStoryFixture());
    api.story.read = vi.fn(async ({ flowId }) =>
      storySnapshot(undefined, flowId),
    );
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
    await screen.findByRole('region', { name: '业务故事复述' });
    const details = screen.getByRole('region', { name: '业务故事' });
    expect(details).not.toHaveAttribute('inert');
    expect(
      await within(details).findByRole('article', { name: '本幕叙事' }),
    ).toBeVisible();
    const jump = within(details).getByRole('button', {
      name: '添加修改意见',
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
    expect(screen.getByRole('navigation', { name: '业务故事' })).toBeVisible();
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
        results.getByRole('option', { name: /2\. 交付请求 · 发起/ }),
      );
      await waitFor(() =>
        expect(reading.querySelector('[data-story-step="2"]')).toHaveFocus(),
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
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByRole('group', { name: '故事演练' })).toHaveTextContent(
      '02 / 03',
    );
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
    expect(screen.getByRole('group', { name: '故事演练' })).toHaveTextContent(
      '02 / 03',
    );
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
    const request = story.steps[1]!;
    model.entities.push(...support.entities);
    model.relationships.push(...support.relationships, {
      type: 'relationship',
      id: 'request-catalog',
      kind: 'references',
      sourceRef: request.workObjectRef,
      targetRef: catalogIds.publisher,
      label: '引用出版方',
    });
    model.domainStories = support.domainStories;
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
    await selectStoryTool('聚合生命周期');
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
    fireEvent.click(zoom.getByRole('button', { name: /返回全景履约故事/ }));
    expect(
      stage.getByRole('button', { name: /发起.*交付请求/, expanded: true }),
    ).toBeVisible();
  });

  it('compares authored stories in place and preserves the graph and story when returning', async () => {
    const model = createDesktopStoryFixture();
    const base = model.stories[0]!;
    const alternative = structuredClone(base);
    alternative.id = 'alternate-procurement';
    alternative.title = '第二个采购例子';
    alternative.tags = [`variation:${base.id}`];
    alternative.steps = alternative.steps.slice(0, 2).map((step) => ({
      ...step,
      basedOn: step.basedOn.map((ref) => ref.replace(base.id, alternative.id)),
    }));
    model.stories.push(alternative);
    readyProject(model);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    const graph = await screen.findByRole('complementary', {
      name: '伴随四色图',
    });
    await selectCanvasFlow();
    fireEvent.click(await screen.findByRole('button', { name: '对比变化点' }));
    const comparison = within(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    );
    expect(comparison.getByRole('combobox')).toHaveTextContent(
      alternative.title,
    );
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
    await within(screen.getByRole('group', { name: '故事演练' })).findByText(
      '02 / 02',
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '返回双例同屏对照' }),
    );
    expect(
      await screen.findByRole('region', { name: '双例同屏对照' }),
    ).toBeVisible();
    expect(screen.getByRole('complementary', { name: '伴随四色图' })).toBe(
      graph,
    );
    fireEvent.click(screen.getByRole('button', { name: '返回全景履约故事' }));
    expect(
      await screen.findByRole('heading', { name: base.title }),
    ).toBeVisible();
    await within(screen.getByRole('group', { name: '故事演练' })).findByText(
      '01 / 03',
    );
    expect(screen.getByRole('complementary', { name: '伴随四色图' })).toBe(
      graph,
    );
  });

  it('retries a failed story on the stage and restores the current document in the rail', async () => {
    const api = readyProject(createDesktopStoryFixture());
    withDeliveryAnalysis(api);
    const read = api.story.read;
    api.story.read = vi
      .fn(read)
      .mockRejectedValueOnce(new Error('故事正文暂不可用'));
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const banner = within(screen.getByRole('region', { name: '业务故事' }));
    expect(await banner.findByRole('alert')).toHaveTextContent(
      '故事正文暂不可用',
    );
    fireEvent.click(banner.getByRole('button', { name: '重新读取' }));
    await banner.findByRole('region', { name: '业务故事复述' });
    expect(
      await banner.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    expect(banner.queryByRole('alert')).toBeNull();
    expect(api.story.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['playback button', '{ArrowRight}', 1, 1],
    ['playback button', '{ArrowLeft}', 1, 1],
    ['playback button', '{ArrowLeft}', 2, 2],
    ['playback button', '{Escape}', 1, 1],
    ['playback button', '{Alt>}[BracketLeft]{/Alt}', 1, 1],
    ['playback button', '{Alt>}[BracketRight]{/Alt}', 1, 1],
    ['playback button', '{Enter}', 1, 1],
    ['story reading area', '{ArrowLeft}', 1, 1],
    ['story reading area', '{Alt>}[BracketLeft]{/Alt}', 1, 1],
    ['story reading area', '{Alt>}[BracketRight]{/Alt}', 1, 1],
    ['story reading area', '{ArrowRight}', 1, 2],
    ['story reading area', '{ArrowLeft}', 2, 1],
  ] as const)(
    'pauses keyboard-started rehearsal in the %s with %s at step %i',
    async (focus, key, initialStep, expectedStep) => {
      const api = readyProject(createDesktopStoryFixture());
      api.story.read = vi.fn(async ({ flowId }) =>
        storySnapshot(undefined, flowId),
      );
      const step = vi.spyOn(api.story, 'step');
      const startSession = vi.spyOn(api.chainDebug, 'startSession');
      const invoke = vi.spyOn(api.chainDebug, 'invoke');
      const { container } = render(
        <EditorScreen rootPath="/models/procurement" />,
      );
      await openCanvasFlowReview();
      const story = within(
        await screen.findByRole('region', { name: '业务故事' }),
      );
      expect(
        await story.findByRole('article', { name: '业务单据' }),
      ).toHaveTextContent('采购协议');
      const group = screen.getByRole('group', { name: '故事演练' });
      const transport = within(group);
      expect(transport.getByRole('button', { name: '上一步' })).toBeDisabled();
      const next = transport.getByRole('button', { name: '下一步' });
      expect(next).toBeEnabled();
      if (initialStep === 2) {
        fireEvent.click(next);
        await waitFor(() =>
          expect(
            screen.getByRole('article', { name: '业务单据' }),
          ).toHaveTextContent('交付请求'),
        );
      }
      expect(transport.getByText(`0${initialStep} / 03`)).toBeVisible();
      const play = transport.getByRole('button', { name: '开始演练' });
      const context = story.getByRole('button', {
        name: '流程上下文与走查历史',
      });
      const reading = group.closest<HTMLElement>(
        '[data-workbench-story-reading]',
      )!;
      const canvas = container.querySelector('#workbench-canvas');
      expect(canvas).toHaveAttribute('data-state', 'closed');
      const originalStepRequests = step.mock.calls.length;
      const expectedRef = storySnapshot().flow.steps[expectedStep - 1]!.ref;
      const alreadyRead = step.mock.calls.some(
        ([request]) => request.stepRef === expectedRef,
      );
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const press = async (keys: string) => {
          const input = user.keyboard(keys);
          // Testing Library drains pending updates with a zero-delay timer.
          await vi.advanceTimersByTimeAsync(10);
          await input;
        };
        act(() => context.focus());
        await press('{Tab}');
        expect(play).toHaveFocus();
        await press('{Enter}');
        expect(transport.getByRole('button', { name: '暂停演练' })).toBe(play);
        expect(play).toHaveFocus();

        if (focus === 'story reading area') {
          act(() => reading.focus());
          expect(reading).toHaveFocus();
          expect(transport.getByRole('button', { name: '暂停演练' })).toBe(
            play,
          );
        }
        await press(key);
        expect(transport.getByText(`0${expectedStep} / 03`)).toBeVisible();
        expect(transport.getByRole('button', { name: '开始演练' })).toBe(play);
        if (key === '{Escape}') {
          expect(canvas).toHaveAttribute('data-state', 'closed');
          expect(canvas).toHaveAttribute('inert');
          expect(
            screen.queryByRole('complementary', { name: '伴随四色图' }),
          ).toBeNull();
          expect(play).toHaveFocus();
        } else if (focus === 'playback button') expect(play).toHaveFocus();

        await act(async () => vi.advanceTimersByTimeAsync(3801));
        expect(transport.getByText(`0${expectedStep} / 03`)).toBeVisible();
        expect(
          transport.getByRole('button', { name: '开始演练' }),
        ).toBeEnabled();
        expect(
          step.mock.calls
            .slice(originalStepRequests)
            .map(([request]) => request.stepRef),
        ).toEqual(alreadyRead ? [] : [expectedRef]);
        expect(
          screen.getByRole('article', { name: '业务单据' }),
        ).toHaveTextContent(expectedStep === 1 ? '采购协议' : '交付请求');
        expect(startSession).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
        expect(api.calls.persistence).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('pauses title rehearsal for lens changes and ignores a late step after AI focus', async () => {
    const api = readyProject(createDesktopStoryFixture());
    api.story.read = vi.fn(async ({ flowId }) =>
      storySnapshot(undefined, flowId),
    );
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    const startSession = vi.spyOn(api.chainDebug, 'startSession');
    const step = api.story.step;
    let release: (() => void) | undefined;
    api.story.step = vi.fn(async (input) => {
      if (input.stepRef === storySnapshot().flow.steps[1]!.ref)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return step(input);
    });
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    await screen.findByRole('region', { name: '业务故事复述' });
    const transport = () =>
      within(screen.getByRole('group', { name: '故事演练' }));
    expect(transport().getByText('01 / 03')).toBeVisible();
    const projectionCalls = vi.mocked(api.story.read).mock.calls.length;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(transport().getByRole('button', { name: '开始演练' }));
      fireEvent.keyDown(window, { key: 'D', shiftKey: true });
      await act(async () => vi.advanceTimersByTimeAsync(3800));
      expect(transport().getByText('01 / 03')).toBeVisible();
      fireEvent.click(transport().getByRole('button', { name: '开始演练' }));
      await act(async () => vi.advanceTimersByTimeAsync(3800));
      expect(transport().getByText('02 / 03')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(7600));
      expect(transport().getByText('02 / 03')).toBeVisible();
      expect(
        transport().getByRole('button', { name: '暂停演练' }),
      ).toBeEnabled();
      fireEvent.focusIn(document.querySelector('[data-canvas-composer]')!);
      expect(
        transport().getByRole('button', { name: '开始演练' }),
      ).toBeEnabled();
      await act(async () => release?.());
      await act(async () => vi.advanceTimersByTimeAsync(3800));
      expect(transport().getByText('02 / 03')).toBeVisible();
      fireEvent.click(transport().getByRole('button', { name: '开始演练' }));
      await act(async () => vi.advanceTimersByTimeAsync(3800));
      expect(transport().getByText('03 / 03')).toBeVisible();
      expect(
        transport().getByRole('button', { name: '下一步' }),
      ).toBeDisabled();
      fireEvent.click(transport().getByRole('button', { name: '重新演练' }));
      expect(transport().getByText('01 / 03')).toBeVisible();
      fireEvent.click(transport().getByRole('button', { name: '暂停演练' }));
      await act(async () => vi.advanceTimersByTimeAsync(7600));
      expect(transport().getByText('01 / 03')).toBeVisible();
      expect(api.story.read).toHaveBeenCalledTimes(projectionCalls);
      expect(startSession).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
      expect(api.calls.persistence).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses rehearsal for the glossary and leaves the focused step paused on return', async () => {
    const api = readyProject(createDesktopStoryFixture());
    api.story.read = vi.fn(async ({ flowId }) =>
      storySnapshot(undefined, flowId),
    );
    render(<EditorScreen rootPath="/models/procurement" />);
    await openCanvasFlowReview();
    const story = within(
      await screen.findByRole('region', { name: '业务故事' }),
    );
    await story.findByRole('article', { name: '业务单据' });
    fireEvent.click(story.getByRole('button', { name: '下一步' }));
    const play = story.getByRole('button', { name: '开始演练' });
    await waitFor(() => expect(play).toBeEnabled());
    fireEvent.click(play);
    expect(screen.getByRole('button', { name: '暂停演练' })).toBeEnabled();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await findGlossary();
    expect(screen.queryByRole('region', { name: '业务故事' })).toBeNull();
    fireEvent.keyDown(glossary, { key: '1', metaKey: true });
    await waitFor(() => expect(glossary).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '开始演练' })).toBeEnabled();
    expect(
      await screen.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('交付请求');
    expect(api.story.read).toHaveBeenCalledTimes(1);
  });
});
