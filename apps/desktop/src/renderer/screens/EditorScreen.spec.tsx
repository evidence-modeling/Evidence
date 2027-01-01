import { chooseOption } from '@evidence/desktop-testing/select';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  composedStory,
  createDesktopStoryFixture,
} from '@evidence/desktop-testing/story';
import { issueScene } from '@evidence/model-core/testing';
import * as canvasInteraction from '@evidence/canvas-interaction';
import { createEmptyDomainModel } from '@evidence/schema';
import type { SensorReport } from '@evidence/model-core';
import {
  candidateRoute,
  forbiddenRoleDefense,
  liveDeliveryPreview,
  reviewNegativeAcceptanceFlow,
  reviewNetwork,
  reviewNetworkEdge,
  reviewRoute,
} from '@evidence/desktop-testing/liveDelivery';
import type { LiveDeliveryResult } from '@evidence/desktop-contracts/delivery';
import type {
  CallReceipt,
  ChainSnapshot,
} from '@evidence/desktop-contracts/chainDebug';
import { previewDelivery as livePreviewOf } from '@evidence/runtime';
import { openProcurementReview } from '../../../tests/fulfillmentReview';
import { EditorScreen } from './EditorScreen';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import {
  healthyReport,
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import { createDesktopFixture } from '@evidence/desktop-testing';
import {
  chooseWorkbenchAction,
  closeWorkbenchDialog,
  openWorkbenchMenu,
  selectWorkbenchTab,
  openChainWorkbench,
  commandPatch,
  createReadyChainStoryFixture,
  deferred,
  findGlossary,
  readyCanvas,
  readyEngineeringCanvas,
  readyProject,
  showBusiness,
  showEngineering,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';

function stubChainStep(
  story: ReturnType<typeof createDesktopStoryFixture>['stories'][number],
  stepIndex = 0,
) {
  const first = issueScene(story).steps[stepIndex]!;
  return {
    ref: `${story.id}#${first.id}`,
    routeId: `route.contract.${first.objectRef}`,
    contextRef: story.contextRef!,
    entityId: first.objectRef,
    roleRef: first.actorRef,
    allowedRoles: [],
    method: 'POST',
    path: '/contracts',
    url: 'http://stub.evidence.invalid/contracts',
    navigation: { kind: 'entry', path: '/contracts' },
    dependencies: [],
    callback: false,
    inputs: {},
    variables: {},
    caseIds: [],
    receipt: undefined,
  } satisfies ChainSnapshot['steps'][number];
}

const deliveryEntry = /^交付(?: · (?:模型检查通过|\d+ 项阻断))?$/;

async function openDeliveryFromToolbar(name: string | RegExp = deliveryEntry) {
  fireEvent.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog', { name: '交付中心' });
}

function findCompanionGraph() {
  return screen.findByRole('complementary', { name: '伴随四色图' });
}

function openCompanionGraph() {
  if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
    chooseWorkbenchAction('展开伴随图');
  return findCompanionGraph();
}

describe('EditorScreen', () => {
  const modelWithContextRole = () => {
    const doc = createDesktopFixture();
    doc.entities.push(
      {
        type: 'entity',
        category: 'role',
        kind: 'context',
        id: '52274570-9aa7-51d2-a06f-fa67cf76de6f',
        key: 'role.wallet',
        name: 'Escrow',
        label: '资金托管',
        contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
      },
      {
        type: 'entity',
        category: 'role',
        kind: 'evidence',
        id: 'e301632c-e502-525c-a955-e1bacf79d50e',
        key: 'role.slip',
        name: 'Escrow Voucher',
        label: '托管凭单',
        contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
      },
    );
    doc.relationships.push({
      type: 'relationship',
      id: '832f872c-3ff4-5930-ad4d-8f13212ad877',
      kind: 'plays_role',
      sourceRef: '52274570-9aa7-51d2-a06f-fa67cf76de6f',
      targetRef: 'e301632c-e502-525c-a955-e1bacf79d50e',
      label: '提供托管凭单',
    });
    return doc;
  };

  const preferReducedMotion = () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      addListener: () => undefined,
      removeListener: () => undefined,
    }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  };

  it('reads primary and breach flows on the canvas and retains focus when the drawer closes', async () => {
    preferReducedMotion();
    const doc = createDesktopStoryFixture();
    const main = doc.stories[0]!;
    const branch = {
      ...main,
      id: 'late',
      title: '逾期交付',
      kind: 'breach_branch' as const,
      forkedFrom: { storyId: main.id, stepId: 'step-2' },
      scenes: [
        {
          id: 'main',
          title: '逾期交付',
          steps: [{ ...issueScene(main).steps[2]!, activity: '记录逾期' }],
        },
      ],
    };
    doc.stories.push(branch);
    const api = readyProject(doc);
    const { container } = render(<EditorScreen rootPath="/models/flow" />);
    await readyEngineeringCanvas();
    const scope = screen.getByLabelText('业务边界');
    chooseOption(scope, /商品目录/);
    const drawer = within(screen.getByRole('navigation', { name: '故事导航' }));
    fireEvent.click(drawer.getByRole('button', { name: /01 签署/ }));
    await waitFor(() => expect(scope).toHaveTextContent('全部'));
    const canvas = container.querySelector<HTMLElement>(
      '[data-region="canvas-viewport"]',
    )!;
    const line = () =>
      canvas.querySelector(
        '[data-edge-id="relation.confirmation-references-request"]',
      )!;
    expect(canvas).toHaveAttribute('data-flow-id', main.id);
    expect(line()).toHaveAttribute('data-flow-role', 'primary');
    expect(
      within(canvas).getByRole('button', { name: '步骤 3' }),
    ).toBeVisible();
    chooseOption(scope, /商品采购/);
    fireEvent.click(drawer.getByRole('button', { name: '逾期交付' }));
    expect(canvas.querySelector('[data-node-id]')).toBeInTheDocument();
    expect(screen.getByLabelText('业务边界')).toHaveTextContent(/商品采购/);
    expect(line()).toHaveAttribute('data-flow-role', 'breach');
    expect(
      canvas.querySelector(
        '[data-edge-id="relation.delivery-references-contract"]',
      ),
    ).toHaveAttribute('data-flow-role', 'shared');
    expect(
      canvas.querySelector(
        '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
      ),
    ).toHaveTextContent('从第 2 步转入');
    expect(drawer.queryByText('流程步骤')).toBeNull();
    chooseWorkbenchAction('收起流程导航');
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull(),
    );
    const story = within(screen.getByRole('region', { name: '业务故事' }));
    const banner = await story.findByRole('heading', {
      name: '逾期交付',
      level: 1,
    });
    expect(banner).toHaveTextContent('逾期交付');
    const transport = story.getByRole('group', { name: '流程分析' });
    expect(transport).toHaveTextContent('共 3 步');
    fireEvent.click(story.getByRole('button', { name: /^记录逾期/ }));
    expect(story.getByRole('button', { name: /^记录逾期/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    fireEvent.keyDown(window, { key: '3', ctrlKey: true });
    const reopened = within(
      screen.getByRole('navigation', { name: '故事导航' }),
    );
    expect(
      reopened.getByRole('button', { name: '逾期交付', expanded: true }),
    ).toBeVisible();
    expect(
      reopened.getByRole('button', { current: 'step' }),
    ).toHaveAccessibleName(/03 记录逾期/);
    expect(reopened.queryByRole('button', { name: '拒绝交付' })).toBeNull();
    const node = canvas.querySelector(
      '[data-node-id="6f95bdde-3c9e-530c-a110-0eb3b699638a"]',
    )!;
    expect(node).not.toHaveTextContent('409');
    fireEvent.click(node);
    expect(transport).toHaveTextContent('共 3 步');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      await story.findByRole('heading', { name: '逾期交付', level: 1 }),
    ).toBeVisible();
    expect(node).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('removes a deleted flow and restores the story on undo', async () => {
    const doc = createDesktopStoryFixture();
    const api = readyProject(doc);
    const { container } = render(<EditorScreen rootPath="/models/flow-edit" />);
    await readyEngineeringCanvas();
    const drawer = within(screen.getByRole('navigation', { name: '故事导航' }));
    fireEvent.click(drawer.getByRole('button', { name: '采购履约流' }));
    expect(
      await screen.findByRole('heading', { name: '采购履约流', level: 1 }),
    ).toBeVisible();
    await act(async () => {
      api.agentMock.commitPatch(
        commandPatch(doc, {
          operator: 'delete_stories',
          input: { storyIds: [doc.stories[0]!.id], cascade: true },
        }),
      );
    });
    await waitFor(() =>
      expect(drawer.queryByRole('button', { name: '采购履约流' })).toBeNull(),
    );
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(
      await drawer.findByRole('button', { name: '采购履约流' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(
      container.querySelector('[data-flow-id="procurement"]'),
    ).not.toBeNull();
  });

  it('returns from the glossary to the fitted flow after an earlier quick search reveal', async () => {
    preferReducedMotion();
    const width = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockReturnValue(900);
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(600);
    onTestFinished(() => {
      width.mockRestore();
      height.mockRestore();
    });
    readyProject(createDesktopStoryFixture());
    const { container } = render(
      <EditorScreen rootPath="/models/flow-return" />,
    );
    await readyEngineeringCanvas();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '库存' },
    });
    fireEvent.click(screen.getByRole('option', { name: /库存/ }));
    await screen.findByText(/已定位.*库存/);
    fireEvent.click(
      within(screen.getByRole('navigation', { name: '故事导航' })).getByRole(
        'button',
        { name: '采购履约流' },
      ),
    );
    const camera = () =>
      container.querySelector<HTMLElement>('.react-flow__viewport')?.style
        .transform;
    const fitted = camera();
    expect(fitted).toMatch(/scale\(/);
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    await findGlossary();
    closeWorkbenchDialog('业务概念词典');
    expect(
      await screen.findByRole('heading', { name: '采购履约流', level: 1 }),
    ).toHaveTextContent('采购履约流');
    await waitFor(() => expect(camera()).toBe(fitted));
  });

  it('folds contracts on the canvas and reveals them through scope or search without writing', async () => {
    const doc = modelWithContextRole();
    doc.entities.push(
      {
        type: 'entity',
        category: 'context',
        kind: 'contract',
        id: '43c9fe2c-cf53-5cc3-ae8d-3957647a3d98',
        key: 'bank',
        name: 'Escrow Agreement',
        label: '托管合同',
      },
      {
        type: 'entity',
        category: 'evidence',
        kind: 'other_evidence',
        id: '073ca38f-11e4-5b94-a582-729c8cfea130',
        key: 'bank.receipt',
        name: 'Final Payment Receipt',
        label: '尾款到账回执',
        contextRef: '43c9fe2c-cf53-5cc3-ae8d-3957647a3d98',
      },
    );
    doc.relationships.push(
      {
        type: 'relationship',
        id: '6232c517-b11c-5025-a724-2067a5c8e3a1',
        kind: 'plays_role',
        sourceRef: '43c9fe2c-cf53-5cc3-ae8d-3957647a3d98',
        targetRef: '52274570-9aa7-51d2-a06f-fa67cf76de6f',
        label: '资金托管',
      },
      {
        type: 'relationship',
        id: 'receipt.plays',
        kind: 'plays_role',
        sourceRef: '073ca38f-11e4-5b94-a582-729c8cfea130',
        targetRef: 'e301632c-e502-525c-a955-e1bacf79d50e',
        label: '凭单',
      },
    );
    const api = readyProject(doc);
    const { container } = render(<EditorScreen rootPath="/models/fold" />);
    await readyCanvas();
    await openCompanionGraph();
    expect(
      screen.getByRole('button', { name: '收起合同：商品采购' }),
    ).toBeEnabled();
    const fold = () =>
      screen.getByRole('button', { name: '收起合同：托管合同' });
    expect(fold()).toHaveTextContent('收起合同');
    await readyEngineeringCanvas();
    expect(fold()).toHaveTextContent('收起合同');
    showBusiness();
    await findCompanionGraph();
    const receipt = () =>
      container.querySelector(
        '[data-node-id="073ca38f-11e4-5b94-a582-729c8cfea130"]',
      );
    fireEvent.click(fold());
    const expand = await screen.findByRole('button', {
      name: '展开上下文：托管合同',
    });
    expect(receipt()).toBeNull();
    await waitFor(() => expect(expand).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: '追溯：尾款到账回执' }));
    const origins = await screen.findByRole('list', {
      name: '已收起的关联对象',
    });
    fireEvent.click(
      within(origins).getByRole('button', { name: '展开并定位：尾款到账回执' }),
    );
    await waitFor(() => expect(receipt()).toBeInTheDocument());
    expect(
      container.querySelector('[data-edge-id="receipt.plays"]'),
    ).toBeInTheDocument();

    fireEvent.click(fold());
    expect(receipt()).toBeNull();
    const scope = screen.getByLabelText('业务边界');
    chooseOption(scope, '托管合同');
    await waitFor(() => expect(receipt()).toBeInTheDocument());
    expect(scope).toHaveTextContent('托管合同');
    expect(fold()).toBeEnabled();
    chooseOption(scope, '全部');
    fireEvent.click(fold());
    expect(receipt()).toBeNull();
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '尾款到账回执' },
    });
    fireEvent.click(
      within(screen.getByRole('group', { name: '业务对象' })).getByRole(
        'option',
        { name: /尾款到账回执/ },
      ),
    );
    await waitFor(() =>
      expect(receipt()).toHaveAttribute('aria-pressed', 'true'),
    );
    const toolbar = within(screen.getByRole('group', { name: '全局四色图' }));
    fireEvent.click(toolbar.getByRole('button', { name: '全部收起' }));
    await waitFor(() => expect(receipt()).toBeNull());
    expect(container.querySelectorAll('[data-context-id]')).toHaveLength(0);
    expect(screen.getByText('核心合同', { exact: true })).toBeVisible();
    expect(screen.getByText('支撑合同', { exact: true })).toBeVisible();
    expect(screen.getByText('领域对象', { exact: true })).toBeVisible();
    fireEvent.click(toolbar.getByRole('button', { name: '聚焦当前合同' }));
    await waitFor(() => expect(scope).toHaveTextContent(/商品采购|托管合同/));
    fireEvent.click(toolbar.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(scope).toHaveTextContent('全部'));
    expect(container.querySelectorAll('[data-context-id]')).toHaveLength(0);
    fireEvent.click(toolbar.getByRole('button', { name: '全部展开' }));
    await waitFor(() => expect(receipt()).toBeVisible());
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('searches business objects and scopes while layout is down and restores the selected target after retry', async () => {
    const place = vi.spyOn(canvasInteraction, 'computeFulfillmentLayout');
    onTestFinished(() => place.mockRestore());
    place.mockImplementation(() => {
      throw new Error('routing unavailable');
    });
    readyProject();
    render(<EditorScreen rootPath="/models/layout-retry" />);
    await showEngineering();
    await openCompanionGraph();
    await screen.findByText(/画布布局失败：routing unavailable/);
    expect(screen.queryByRole('group', { name: '画布工具' })).toBeNull();

    const scope = screen.getByLabelText('业务边界');
    chooseOption(scope, '商品采购');
    expect(scope).toHaveTextContent('商品采购');
    fireEvent.click(screen.getByRole('button', { name: '打开快速命令' }));
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '交付请求' },
    });
    const targets = within(
      await screen.findByRole('group', { name: '业务对象' }),
    );
    fireEvent.click(
      targets.getByRole('option', { name: /交付请求.*商品采购/ }),
    );
    await screen.findByText('已定位「交付请求」');
    expect(scope).toHaveTextContent('商品采购');

    place.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: '重试布局' }));
    const selected = await screen.findByRole('button', {
      name: '交付请求（履约请求）',
    });
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(scope).toHaveTextContent('商品采购');
  });

  it('keeps the selected object on the fulfillment canvas below 35% zoom', async () => {
    preferReducedMotion();
    readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    const node = container.querySelector(
      '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
    )!;
    fireEvent.click(node);
    const zoom = screen.getByRole('button', { name: /当前缩放/ });
    fireEvent.click(zoom);
    expect(zoom).toHaveTextContent('100%');
    const zoomOut = screen.getByRole('button', { name: '缩小' });
    await act(async () => {
      for (let step = 0; step < 6; step++) fireEvent.click(zoomOut);
    });
    expect(Number.parseInt(zoom.textContent!, 10)).toBeLessThan(35);
    expect(node).toBeInTheDocument();
    expect(node).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('业务边界')).toHaveTextContent('全部');
  });

  it('keeps the reading mode when zooming within a focused domain', async () => {
    preferReducedMotion();
    const api = readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();
    const companion = within(await openCompanionGraph());
    const workspace = container.firstElementChild;
    chooseOption(companion.getByLabelText('业务边界'), /商品目录/);
    expect(workspace).toHaveAttribute('data-workbench-lens', 'business');
    fireEvent.click(companion.getByRole('button', { name: /当前缩放/ }));
    fireEvent.click(companion.getByRole('button', { name: '放大' }));
    expect(workspace).toHaveAttribute('data-workbench-lens', 'business');

    await readyEngineeringCanvas();
    expect(workspace).toHaveAttribute('data-workbench-lens', 'engineering');
    fireEvent.click(companion.getByRole('button', { name: /当前缩放/ }));
    const zoomOut = companion.getByRole('button', { name: '缩小' });
    await act(async () => {
      fireEvent.click(zoomOut);
    });
    expect(workspace).toHaveAttribute('data-workbench-lens', 'engineering');
    fireEvent.click(zoomOut);
    expect(workspace).toHaveAttribute('data-workbench-lens', 'engineering');
    expect(companion.getByLabelText('业务边界')).toHaveTextContent(/商品目录/);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps graph geometry, selection and camera when toggling the glossary', async () => {
    preferReducedMotion();
    const api = readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    await openCompanionGraph();
    const confirmationPosition = () =>
      container.querySelector<HTMLElement>(
        '.react-flow__node[data-id="6f95bdde-3c9e-530c-a110-0eb3b699638a"]',
      )!.style.transform;
    const initialPosition = confirmationPosition();
    expect(initialPosition).toContain('translate(');
    const world = () =>
      container.querySelector('.react-flow__viewport') as HTMLElement;
    fireEvent.keyDown(world(), { key: '0', metaKey: true });
    await waitFor(() => expect(world().style.transform).toContain('scale(1)'));
    fireEvent.click(
      container.querySelector(
        '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
      )!,
    );
    expect(screen.queryByRole('button', { name: /拓扑图/ })).toBeNull();
    await waitFor(() =>
      expect(
        container.querySelector(
          '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
        ),
      ).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(world().style.transform).toContain('scale(1)');
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    await findGlossary();
    closeWorkbenchDialog('业务概念词典');
    await waitFor(() => expect(world().style.transform).toContain('scale(1)'));
    expect(confirmationPosition()).toBe(initialPosition);
    expect(
      container.querySelector(
        '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
      ),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('returns from delivery and dispatches a global acceptance intent', async () => {
    const api = readyProject();
    const modeling = spyModelingRequests(api);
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
    await readyCanvas();
    await openDeliveryFromToolbar();
    selectWorkbenchTab('Bruno 黑盒验收');
    const hub = within(screen.getByRole('dialog', { name: '交付中心' }));
    fireEvent.click(
      await hub.findByRole('button', { name: 'AI 生成验收场景' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('button', { name: '更多工作台操作' }),
    ).toBeVisible();
    expect(
      await screen.findByRole('region', { name: '画布 AI 对话' }),
    ).toBeVisible();
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'W',
      action: { kind: 'prompt', text: expect.stringContaining('端到端主流程') },
    });
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps keyboard focus on the selected lens without moving the story', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    const lenses = within(
      await screen.findByRole('radiogroup', { name: '工作台视角' }),
    );
    const business = lenses.getByRole('radio', { name: '业务视角' });
    const engineering = lenses.getByRole('radio', { name: '工程视角' });
    business.focus();
    fireEvent.keyDown(business, { key: 'ArrowRight' });
    expect(engineering).toBeChecked();
    expect(engineering).toHaveFocus();
    fireEvent.keyDown(engineering, { key: 'D', code: 'KeyD', shiftKey: true });
    expect(business).toBeChecked();
    expect(business).toHaveFocus();
    fireEvent.click(business);
    expect(business).toBeChecked();
  });

  it('uses the saved startup mode and keeps in-session mode switches independent', async () => {
    const api = readyProject();
    await api.settings.updateAppPreferences({ canvasLens: 'engineering' });
    const editor = <EditorScreen rootPath="/models/procurement" />;
    const { container, unmount } = render(editor);
    expect(
      await screen.findByRole('radio', { name: '工程视角', checked: true }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: '打开快速命令' })).toBeVisible();
    const graph = container.querySelector<HTMLElement>(
      '[data-region="canvas-viewport"]',
    );
    expect(graph).toHaveClass('bg-background');
    showBusiness();
    expect(container.firstElementChild).toHaveAttribute(
      'data-workbench-lens',
      'business',
    );
    expect(screen.queryByRole('region', { name: '链式联调' })).toBeNull();
    expect(
      screen.getByRole('complementary', { name: '伴随四色图' }),
    ).toContainElement(graph);
    unmount();
    render(editor);
    expect(
      await screen.findByRole('radio', { name: '工程视角', checked: true }),
    ).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('opens delivery directly and preserves the selected object', async () => {
    const api = readyProject(createDesktopStoryFixture());
    render(<EditorScreen rootPath="/models/workspace" />);
    await readyEngineeringCanvas();
    const selected = screen.getByRole('button', {
      name: '交付请求（履约请求）',
    });
    fireEvent.click(selected);
    fireEvent.keyDown(window, { code: 'KeyD', altKey: true });
    const hub = screen.getByRole('dialog', { name: '交付中心' });
    fireEvent.keyDown(hub, { key: 'e', metaKey: true });
    expect(hub).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '更多工作台操作' }),
    ).toBeVisible();
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps the visible delivery preview during refresh and clears it on a runtime disconnect while mounted', async () => {
    const api = readyProject();
    const preview = vi.spyOn(api.projects, 'deliveryLivePreview');
    preview.mockResolvedValueOnce({
      success: true,
      analysis: liveDeliveryPreview(0),
    });
    let finishRefresh!: (result: LiveDeliveryResult) => void;
    preview.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
    const start = vi.spyOn(api.chainDebug, 'startSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const panel = await openDeliveryFromToolbar();
    const delivery = within(panel);
    await waitFor(() =>
      expect(delivery.getByRole('button', { name: '查看 JSON' })).toBeEnabled(),
    );
    const changes = delivery.getByRole('tab', { name: '会话变更' });
    fireEvent.mouseDown(changes, { button: 0 });
    const previous = await delivery.findByText('会话增量变更');
    const recheck = delivery.getByRole('button', { name: '重新检查' });
    fireEvent.click(recheck);
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(previous).toBeVisible();
    expect(changes).toHaveAttribute('aria-selected', 'true');
    expect(delivery.getByText(/当前显示上一次投影/)).toBeVisible();

    act(() => api.disconnectRuntime());
    expect(panel).toBeVisible();
    expect(previous).not.toBeInTheDocument();
    expect(delivery.getByRole('alert')).toHaveTextContent('CLI 连接中断');
    await act(async () =>
      finishRefresh({ success: true, analysis: liveDeliveryPreview(0) }),
    );
    expect(delivery.queryByText('会话增量变更')).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(api.calls.persistence).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    closeWorkbenchDialog('交付中心');
    const reloaded = createDesktopFixture();
    const contract = reloaded.entities.find(
      ({ id }) => id === '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
    )!;
    contract.label = '磁盘上的新采购协议';
    api.setReloadResult({
      success: true,
      project: projectSummary(),
      document: reloaded,
      persistenceId: 'recovered',
      issues: [],
    });
    preview.mockResolvedValueOnce({
      success: true,
      analysis: liveDeliveryPreview(0),
    });
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    fireEvent.click(
      await screen.findByRole('button', { name: '放弃修改并重新加载' }),
    );
    await waitFor(() =>
      expect(screen.queryByText('CLI 连接中断')).not.toBeInTheDocument(),
    );
    const recovered = within(await openDeliveryFromToolbar());
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3));
    expect(await recovered.findByText('模型变化 0')).toBeVisible();
    expect(recovered.getByText('无业务对象、规则或故事变更。')).toBeVisible();
    const locator = { rootPath: '/models/procurement', revision: 0 };
    expect(preview.mock.calls).toEqual([[locator], [locator], [locator]]);
    expect(api.calls.persistence).toEqual([]);
  });

  it.each(['modeling', 'example'] as const)(
    'guides a zero-prefix story through its %s gap without starting a session',
    async (category) => {
      const document = createReadyChainStoryFixture();
      const story = document.stories[0]!;
      const first = issueScene(story).steps[0]!;
      delete first.asOf;
      if (category === 'modeling')
        document.relationships = document.relationships.filter(
          ({ targetRef }) => targetRef !== first.actorRef,
        );
      const api = readyProject(document);
      const modeling = spyModelingRequests(api);
      vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
        async (input) => ({
          success: true,
          analysis: await livePreviewOf({
            ...api.agentMock.liveModel()!,
            ...input,
          }),
        }),
      );
      const start = vi.spyOn(api.chainDebug, 'startSession');
      render(
        <AiConfigurationProvider>
          <EditorScreen rootPath="/models/procurement" />
        </AiConfigurationProvider>,
      );
      await readyCanvas();
      fireEvent.keyDown(window, { key: 'D', shiftKey: true });
      const drawer = await openChainWorkbench();
      await waitFor(() =>
        expect(
          drawer.getByRole('combobox', { name: '联调业务流' }),
        ).toHaveTextContent('0/3 待补齐'),
      );
      expect(drawer.getByRole('tabpanel', { name: '正向联调' })).toBeVisible();
      expect(drawer.getByRole('status')).toHaveTextContent('已编译 0 / 3 步');
      expect(
        drawer.getByRole('button', { name: /配置联调环境/ }),
      ).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      if (category === 'modeling') {
        expect(
          await drawer.findByRole('button', { name: '聚焦第 1 步规范缺口' }),
        ).toBeVisible();
      } else {
        fireEvent.click(
          await drawer.findByRole('button', {
            name: '补全前 1 步模拟单据',
          }),
        );
        await waitFor(() => expect(modeling.starts).toHaveLength(1));
        expect(modeling.starts[0]).toMatchObject({
          mode: 'W',
          action: {
            kind: 'prompt',
            text: expect.stringContaining('模拟演练数据'),
          },
        });
      }
      expect(start).not.toHaveBeenCalled();
    },
  );

  it('inspects a step past the frontier and runs the previous compiled step on demand', async () => {
    const document = createReadyChainStoryFixture();
    const story = document.stories[0]!;
    delete issueScene(story).steps[1]!.asOf;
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
    const step = stubChainStep(story);
    const start = vi.spyOn(api.chainDebug, 'startSession').mockResolvedValue({
      flowId: story.id,
      steps: [step],
      caseReceipts: {},
    });
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    const drawer = await openChainWorkbench();
    expect(await drawer.findByLabelText('请求 URL')).toBeVisible();
    fireEvent.click(drawer.getByRole('button', { name: '下一步' }));
    expect(
      await drawer.findByText('已编译 1 / 3 步，当前步骤位于验收前沿之后'),
    ).toBeVisible();
    expect(drawer.getByRole('button', { name: '重置会话' })).toBeEnabled();
    fireEvent.keyDown(drawer.getByRole('tab', { name: '正向联调' }), {
      key: 'Enter',
    });
    fireEvent.click(drawer.getByRole('button', { name: '聚焦前沿第 2 步' }));
    expect(
      drawer.getByRole('tabpanel', { name: '正向联调' }),
    ).toHaveTextContent('补齐验收前沿');
    fireEvent.click(drawer.getByRole('button', { name: '切到前沿前一步联调' }));
    const forward = within(drawer.getByRole('tabpanel', { name: '正向联调' }));
    fireEvent.keyDown(
      await forward.findByRole('button', { name: '运行当前步骤' }),
      {
        key: 'Enter',
        metaKey: true,
      },
    );
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ stepRef: step.ref }),
      ),
    );
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('opens the repeated story step from its finding and respects the acceptance frontier', async () => {
    const document = createReadyChainStoryFixture();
    const story = document.stories[0]!;
    delete issueScene(story).steps[1]!.asOf;
    const root = {
      ...story,
      id: 'settlement',
      title: '结算',
      prerequisites: [
        { storyId: story.id, alias: 'sub1' },
        { storyId: story.id, alias: 'sub2' },
      ],
      scenes: [
        { id: 'main', title: '结算', steps: [issueScene(story).steps[0]!] },
      ],
    };
    const flowId = 'checkout';
    document.stories.push(root, composedStory(flowId, '采购结算故事', root));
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
    const start = vi.spyOn(api.chainDebug, 'startSession').mockResolvedValue({
      flowId,
      steps: [
        {
          ...stubChainStep(story),
          ref: `sub1#${issueScene(story).steps[0]!.id}`,
        },
      ],
      caseReceipts: {},
    });
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const delivery = within(await openDeliveryFromToolbar());
    const finding =
      await delivery.findByText(/「采购结算故事」第 5 步 缺少演练时间/);
    const row = within(finding.closest('li')!);
    fireEvent.click(row.getByRole('button', { name: '联调此步' }));
    const chain = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(chain.getByRole('combobox', { name: '联调步骤' })).toHaveTextContent(
      '05 · 交付请求',
    );
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ flowId }));
    expect(
      await chain.findByText('补齐验收前沿后，才能联调当前步骤。'),
    ).toBeVisible();
    expect(chain.queryByRole('button', { name: '运行当前步骤' })).toBeNull();
    expect(chain.queryByRole('button', { name: '返回 Bruno 验收' })).toBeNull();
    fireEvent.keyDown(chain.getByRole('tab', { name: '正向联调' }), {
      key: 'Enter',
      metaKey: true,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('withholds finding debug during a refresh, without a route, and in a disk conflict', async () => {
    const document = createReadyChainStoryFixture();
    const story = document.stories[0]!;
    delete issueScene(story).steps[1]!.asOf;
    const api = readyProject(document);
    let unbound = false;
    const refreshing = deferred<void>();
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => {
        if (unbound) await refreshing.promise;
        const analysis = await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        });
        if (!unbound) return { success: true, analysis };
        return {
          success: true,
          analysis: {
            ...analysis,
            storyFlows: analysis.storyFlows.map((flow) =>
              flow.storyId === story.id
                ? {
                    ...flow,
                    steps: flow.steps.map((step) =>
                      step.sequence === 2 ? { ...step, routeId: null } : step,
                    ),
                  }
                : flow,
            ),
          },
        };
      },
    );
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const delivery = within(await openDeliveryFromToolbar());
    const finding = /「采购履约流」第 2 步 缺少演练时间/;
    const action = { name: '联调此步' };
    const row = async () =>
      within((await delivery.findByText(finding)).closest('li')!);
    expect((await row()).getByRole('button', action)).toBeVisible();
    const recheck = delivery.getByRole('button', { name: '重新检查' });
    unbound = true;
    fireEvent.click(recheck);
    await waitFor(() =>
      expect(delivery.queryByRole('button', action)).toBeNull(),
    );
    refreshing.resolve();
    await waitFor(() => expect(recheck).toBeEnabled());
    expect((await row()).queryByRole('button', action)).toBeNull();
    expect(
      (await row()).getByRole('button', { name: /定位第 2 步/ }),
    ).toBeVisible();
    unbound = false;
    fireEvent.click(recheck);
    await waitFor(() =>
      expect(delivery.getByRole('button', action)).toBeVisible(),
    );
    act(() =>
      api.emitPersistenceStatus({
        persistenceId: 'editor',
        revision: 0,
        kind: 'conflict',
        error: '外部源文件已更新',
      }),
    );
    expect(delivery.queryByRole('button', action)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps an unknown chain result visible when the editor loses its CLI during a POST', async () => {
    const document = createReadyChainStoryFixture();
    const api = readyProject(document);
    const story = document.stories[0]!;
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    vi.spyOn(api.chainDebug, 'startSession').mockResolvedValue({
      flowId: story.id,
      steps: [stubChainStep(story)],
      caseReceipts: {},
    });
    let disconnect!: () => void;
    const invoke = vi.spyOn(api.chainDebug, 'invoke').mockImplementation(
      () =>
        new Promise((_, reject) => {
          disconnect = () => reject(Error('CLI_DISCONNECTED'));
        }),
    );
    const stop = vi.spyOn(api.chainDebug, 'stopSession');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    const drawer = await openChainWorkbench();
    fireEvent.click(
      await drawer.findByRole('button', { name: '运行当前步骤' }),
    );
    expect(invoke).toHaveBeenCalledOnce();
    await act(async () => {
      api.disconnectRuntime();
      disconnect();
    });
    expect(await drawer.findByRole('alert')).toHaveTextContent(
      /执行结果未知.*核对后端记录/,
    );
    expect(drawer.queryByRole('button', { name: '重新连接' })).toBeNull();
    expect(drawer.queryByRole('button', { name: '运行当前步骤' })).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('keeps the attached chain session and AI draft when switching between them', async () => {
    const document = createReadyChainStoryFixture();
    const api = readyProject(document);
    const story = document.stories[0]!;
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const start = vi.spyOn(api.chainDebug, 'startSession').mockResolvedValue({
      flowId: story.id,
      steps: [stubChainStep(story)],
      caseReceipts: {},
    });
    const stop = vi.spyOn(api.chainDebug, 'stopSession');
    const invoke = vi.spyOn(api.chainDebug, 'invoke');
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    await showEngineering();
    const input = screen.getByRole('textbox', { name: '业务场景' });
    fireEvent.change(input, { target: { value: '待补充的意图' } });
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    const drawer = await openChainWorkbench();
    await drawer.findByLabelText('请求 URL');
    fireEvent.keyDown(drawer.getByRole('button', { name: '关闭' }), {
      key: '/',
    });
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('待补充的意图');
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    await openChainWorkbench();
    expect(screen.queryByRole('region', { name: '画布 AI 对话' })).toBeNull();
    expect(input).toHaveValue('待补充的意图');
    expect(start).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('switches and edits the chain target from the right drawer', async () => {
    const document = createReadyChainStoryFixture();
    const api = readyProject(document);
    const story = document.stories[0]!;
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    api.chainDebug.startSession = vi.fn(async () => ({
      flowId: story.id,
      steps: [stubChainStep(story)],
      caseReceipts: {},
    }));
    api.chainDebug.stopSession = vi.fn(async () => undefined);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    const drawer = await openChainWorkbench();
    await drawer.findByLabelText('请求 URL');
    const openConfig = async (target: string) => {
      const environment = await drawer.findByRole('button', {
        name: `配置联调环境：${target}`,
      });
      const dialog = drawer.getByRole<HTMLDialogElement>('dialog', {
        hidden: true,
      });
      dialog.showModal = () => {
        dialog.open = true;
      };
      dialog.close = () => {
        dialog.open = false;
      };
      fireEvent.click(environment);
      expect(
        drawer.getByRole('dialog', { name: '联调环境配置' }),
      ).toBeVisible();
      return within(dialog);
    };
    let config = await openConfig('内置 Stub');
    expect(config.getByRole('radio', { name: '内置 Stub' })).toBeChecked();
    fireEvent.click(config.getByRole('radio', { name: '真实后端' }));
    const baseUrl = () => config.getByLabelText('基础 URL');
    const mapping = () => config.getByLabelText(/上下文映射/);
    const save = () => config.getByRole('button', { name: '保存环境配置' });
    fireEvent.change(baseUrl(), {
      target: { value: 'https://test.example/?secret=1' },
    });
    fireEvent.click(save());
    expect(config.getByRole('alert')).toHaveTextContent('请输入不带凭证');
    expect(api.chainDebug.startSession).toHaveBeenCalledTimes(1);

    const url = 'https://test.example/api';
    const stubMap = { [document.stories[0]!.contextRef!]: null };
    fireEvent.change(baseUrl(), { target: { value: url } });
    fireEvent.change(mapping(), { target: { value: JSON.stringify(stubMap) } });
    fireEvent.click(save());
    await waitFor(() =>
      expect(api.chainDebug.startSession).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: { mode: 'backend', baseUrl: url, stubMap },
        }),
      ),
    );
    expect(
      await drawer.findByText(/^实际目标 .*内置 Stub \/contracts$/),
    ).toBeVisible();
    config = await openConfig(url);
    expect(config.getByRole('radio', { name: '真实后端' })).toBeChecked();
    expect(baseUrl()).toHaveValue(url);
    expect(mapping()).toHaveValue(JSON.stringify(stubMap, null, 2));
    const updatedUrl = 'https://other-test.example';
    fireEvent.change(baseUrl(), { target: { value: updatedUrl } });
    fireEvent.click(config.getByRole('button', { name: '取消' }));
    config = await openConfig(url);
    expect(baseUrl()).toHaveValue(url);
    fireEvent.change(baseUrl(), { target: { value: updatedUrl } });
    fireEvent.click(save());

    config = await openConfig(updatedUrl);
    fireEvent.click(config.getByRole('radio', { name: '内置 Stub' }));
    fireEvent.click(save());
    expect(
      await drawer.findByRole('button', { name: '配置联调环境：内置 Stub' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(api.chainDebug.startSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ target: { mode: 'stub' } }),
      ),
    );
  });

  it('runs a ready node and runs a negative case from its separate tab', async () => {
    const document = createReadyChainStoryFixture();
    const api = readyProject(document);
    const story = document.stories[0]!;
    const request = issueScene(story).steps[1]!;
    const stepRef = `${story.id}#${request.id}`;
    const routeId = `route.request.${request.objectRef}`;
    const defense = {
      ...forbiddenRoleDefense,
      occurrence: {
        ...forbiddenRoleDefense.occurrence,
        routeId,
        path: '/requests',
      },
      derivation: {
        ...forbiddenRoleDefense.derivation,
        sourceFlowId: story.id,
        sourceStepRef: stepRef,
      },
    };
    const caseId = defense.id;
    let compiledRequest: { method: string; path: string } | undefined;
    const receipt: CallReceipt = {
      id: 'demo/1',
      flow: story.id,
      tier: 'happy',
      name: stepRef,
      method: 'POST',
      url: 'http://stub.evidence.invalid/requests',
      status: 201,
      expectedStatus: 201,
      passed: true,
      skipped: false,
      errored: false,
      durationMs: 5,
      assertions: [
        { path: 'status', expected: 201, actual: 201, passed: true },
      ],
      captures: { requestId: 'req-1' },
      navigation: [],
      body: { id: 'response-1' },
    };
    const snapshot: ChainSnapshot = {
      flowId: story.id,
      steps: [
        {
          ref: stepRef,
          routeId,
          entityId: request.objectRef,
          contextRef: story.contextRef!,
          roleRef: request.actorRef,
          allowedRoles: [{ ref: request.actorRef, label: '卖方' }],
          method: 'POST',
          path: '/requests',
          url: receipt.url,
          navigation: { kind: 'entry', path: '/requests' },
          dependencies: [],
          callback: false,
          inputs: {},
          variables: {},
          caseIds: [caseId],
          receipt: undefined,
        },
      ],
      caseReceipts: {},
    };
    const currentSnapshot = () => ({
      ...snapshot,
      steps: snapshot.steps.map((step) => ({
        ...step,
        path: compiledRequest?.path ?? step.path,
      })),
    });
    api.chainDebug.startSession = vi.fn(async () => currentSnapshot());
    api.chainDebug.stopSession = vi.fn(async () => undefined);
    api.chainDebug.resetSession = vi.fn(async () => currentSnapshot());
    const negativeReceipt = {
      ...receipt,
      flow: caseId,
      name: defense.occurrence.occurrenceId,
      status: 500,
      expectedStatus: 403,
      passed: false,
    };
    api.chainDebug.invoke = vi.fn(async (input) =>
      input.caseId
        ? {
            receipt: negativeReceipt,
            snapshot: {
              ...currentSnapshot(),
              caseReceipts: { [caseId]: negativeReceipt },
            },
          }
        : {
            receipt,
            snapshot: {
              ...currentSnapshot(),
              steps: [{ ...currentSnapshot().steps[0]!, receipt }],
            },
          },
    );
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => {
        const analysis = await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        });
        const requestStep = analysis.acceptanceFlows
          .find(({ id }) => id === story.id)
          ?.steps.find(({ ref }) => ref === stepRef);
        if (!requestStep?.occurrence)
          throw new Error('Missing compiled request');
        compiledRequest = requestStep;
        const { occurrence: sourceOccurrence, path } = requestStep;
        const previewDefense = {
          ...defense,
          occurrence: { ...defense.occurrence, path },
          sourceOccurrence,
        };
        return {
          success: true,
          analysis: {
            ...analysis,
            acceptanceFlows: [
              ...analysis.acceptanceFlows,
              reviewNegativeAcceptanceFlow(analysis, previewDefense),
            ],
            reviewRoutes: [
              ...analysis.reviewRoutes.filter(({ id }) => id !== routeId),
              reviewRoute(routeId, 'request', {
                entityRef: request.objectRef,
                path,
                summary: '提交交付请求',
                allowedPartyRoleRefs: [request.actorRef],
                allowedCallbackRoleRefs: [issueScene(story).steps[2]!.actorRef],
                fields: [
                  {
                    name: 'quantity',
                    label: '交付数量',
                    required: true,
                    reason: 'caller',
                    valueType: 'int',
                    meaning: '',
                  },
                ],
                derived: [
                  {
                    name: 'total',
                    label: '总额',
                    required: true,
                    reason: 'derived',
                    valueType: 'int',
                    meaning: '',
                    ruleRef: 'derive.total',
                  },
                ],
              }),
            ],
            preview: {
              ...analysis.preview,
              negativeDefenses: { [routeId]: [previewDefense] },
            },
          },
        };
      },
    );
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    const drawer = await openChainWorkbench();
    chooseOption(
      drawer.getByRole('combobox', { name: '联调步骤' }),
      /交付请求/,
    );
    const canvas = within(
      container.querySelector<HTMLElement>('[data-region="canvas-viewport"]')!,
    );
    const node = await canvas.findByRole('button', {
      name: '交付请求（履约请求）',
    });
    const card = node.closest<HTMLElement>('[data-node-id]')!;
    const openStep = await within(card.parentElement!).findByRole('button', {
      name: '查看联调',
    });
    expect(card).toHaveAttribute('data-chain-status', 'ready');
    fireEvent.click(openStep);
    expect(api.chainDebug.invoke).not.toHaveBeenCalled();
    expect(
      screen.getByRole('complementary', { name: '伴随四色图' }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /导出 \.bru/ })).toBeNull();
    fireEvent.click(
      await drawer.findByRole('button', { name: '运行当前步骤' }),
    );
    expect(await drawer.findByText('201 · 5 ms')).toBeVisible();
    const divider = drawer.getByRole('separator', {
      name: '调整请求和响应面板高度',
    });
    divider.focus();
    fireEvent.keyDown(divider, { key: 'ArrowDown' });
    expect(divider).not.toHaveAttribute('aria-valuetext', '请求 45%，响应 55%');
    fireEvent.doubleClick(divider);
    expect(divider).toHaveAttribute('aria-valuetext', '请求 45%，响应 55%');
    chooseWorkbenchAction('收起伴随图');
    await waitFor(() =>
      expect(
        screen.queryByRole('complementary', { name: '伴随四色图' }),
      ).toBeNull(),
    );
    expect(drawer.getByText('201 · 5 ms')).toBeVisible();
    expect(api.chainDebug.startSession).toHaveBeenCalledTimes(1);
    expect(api.chainDebug.stopSession).not.toHaveBeenCalled();
    await openCompanionGraph();
    expect(drawer.getByRole('tabpanel', { name: '响应体' })).toHaveTextContent(
      'response-1',
    );
    fireEvent.keyDown(drawer.getByRole('tab', { name: /断言与漂移/ }), {
      key: 'Enter',
    });
    expect(drawer.getByRole('list', { name: '断言结果' })).toHaveTextContent(
      'status：预期 201，实际 201',
    );
    fireEvent.keyDown(drawer.getByRole('tab', { name: /捕获变量/ }), {
      key: 'Enter',
    });
    expect(drawer.getByRole('table', { name: '已捕获变量' })).toHaveTextContent(
      'req-1',
    );
    fireEvent.keyDown(drawer.getByRole('tab', { name: '负向用例 (1)' }), {
      key: 'Enter',
    });
    expect(drawer.queryByRole('tabpanel', { name: '正向联调' })).toBeNull();
    fireEvent.click(drawer.getByRole('button', { name: '运行筛选结果 (1)' }));
    expect(await drawer.findByText('500 · 5 ms')).toBeVisible();
    expect(
      drawer.getByRole('status', { name: '负向用例统计' }),
    ).toHaveTextContent('失败 1');
    expect(api.chainDebug.invoke).toHaveBeenLastCalledWith(
      expect.objectContaining({ caseId, stepRef }),
    );
    fireEvent.click(drawer.getByRole('button', { name: '重置会话' }));
    await waitFor(() => expect(drawer.queryByText('500 · 5 ms')).toBeNull());
    expect(api.chainDebug.resetSession).toHaveBeenCalledWith(
      vi.mocked(api.chainDebug.startSession).mock.calls[0]![0].id,
    );
    fireEvent.keyDown(drawer.getByRole('tab', { name: '正向联调' }), {
      key: 'Enter',
    });
    expect(drawer.getByText('尚未运行')).toBeVisible();
    fireEvent.click(drawer.getByRole('button', { name: '查看中央契约 ↗' }));
    const storyStage = within(screen.getByRole('region', { name: '业务故事' }));
    fireEvent.mouseDown(storyStage.getByRole('tab', { name: '权限与履约' }), {
      button: 0,
    });
    const contract = within(
      await storyStage.findByRole('region', { name: '权限与暴露面' }),
    );
    expect(
      contract.getByText('调用角色：').nextElementSibling,
    ).toHaveTextContent(
      document.entities.find(({ id }) => id === request.actorRef)!.label,
    );
    expect(
      contract.getByText('回调委托角色：').nextElementSibling,
    ).toHaveTextContent(
      document.entities.find(
        ({ id }) => id === issueScene(story).steps[2]!.actorRef,
      )!.label,
    );
    fireEvent.mouseDown(storyStage.getByRole('tab', { name: '字段来源' }), {
      button: 0,
    });
    const fields = within(
      storyStage.getByRole('region', { name: '字段契约与来源锁' }),
    );
    expect(fields.getByText('quantity').closest('tr')).toHaveTextContent(
      '请求传入',
    );
    expect(fields.getByText('total').closest('tr')).toHaveTextContent(
      '规则计算',
    );
    showBusiness();
    await waitFor(() =>
      expect(api.chainDebug.stopSession).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByRole('region', { name: '链式联调' })).toBeNull();
    const runCount = vi.mocked(api.chainDebug.invoke).mock.calls.length;
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    const delivery = await screen.findByRole('dialog', { name: '交付中心' });
    selectWorkbenchTab('Bruno 黑盒验收');
    const pane = within(delivery);
    expect(compiledRequest).toBeDefined();
    const acceptanceList = () =>
      within(screen.getByRole('list', { name: '验收用例' }));
    const section = pane.getByText(/^Bruno 验收用例 ·/);
    if (!section.closest('details')?.open) fireEvent.click(section);
    chooseOption(pane.getByRole('combobox', { name: '验收流程' }), story.title);
    fireEvent.click(await pane.findByRole('radio', { name: /^正向 ·/ }));
    const requestRow = acceptanceList().getByText(
      `${compiledRequest!.method} ${compiledRequest!.path}`,
    );
    fireEvent.click(requestRow);
    fireEvent.click(pane.getByRole('button', { name: '打开联调' }));
    const positive = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(
      await positive.findByRole('tab', { name: '正向联调', selected: true }),
    ).toBeVisible();
    expect(api.chainDebug.invoke).toHaveBeenCalledTimes(runCount);
    fireEvent.click(positive.getByRole('button', { name: '返回 Bruno 验收' }));
    const restored = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    fireEvent.click(restored.getByRole('radio', { name: /^反例 ·/ }));
    const negative = { name: /无权角色尝试调用/ };
    fireEvent.click(acceptanceList().getByRole('button', negative));
    fireEvent.click(restored.getByRole('button', { name: '查看详情' }));
    fireEvent.click(restored.getByRole('button', { name: '打开联调' }));
    const reopened = within(
      await screen.findByRole('dialog', { name: '链式联调' }),
    );
    expect(
      await reopened.findByRole('tab', {
        name: '负向用例 (1)',
        selected: true,
      }),
    ).toBeVisible();
    expect(api.chainDebug.invoke).toHaveBeenCalledTimes(runCount);
    fireEvent.click(reopened.getByRole('button', { name: '运行筛选结果 (1)' }));
    await waitFor(() =>
      expect(api.chainDebug.invoke).toHaveBeenLastCalledWith(
        expect.objectContaining({ caseId, stepRef }),
      ),
    );
    expect(await reopened.findByText('失败 1')).toBeVisible();
    fireEvent.click(reopened.getByRole('button', { name: '返回 Bruno 验收' }));
    const returned = within(
      await screen.findByRole('dialog', { name: '交付中心' }),
    );
    expect(
      returned.getByRole('tab', { name: 'Bruno 黑盒验收', selected: true }),
    ).toBeVisible();
    expect(acceptanceList().getByRole('button', negative)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(returned.getByRole('radio', { name: /^反例 ·/ })).toBeChecked();
    expect(returned.getByLabelText('预期 ProblemDetails')).toBeVisible();
    expect(
      returned.getByRole('region', { name: '执行回执' }),
    ).toHaveTextContent('本地模拟回执 · 断言未通过 · HTTP 500');
    expect(api.chainDebug.invoke).toHaveBeenCalledTimes(runCount + 1);
  });

  it.each([
    { entry: 'canvas', outcome: 'passed' },
    { entry: 'drawer', outcome: 'failed' },
    { entry: 'drawer', outcome: 'missing link' },
  ])(
    'runs a locked step from the $entry and handles $outcome',
    async ({ entry, outcome }) => {
      const document = createReadyChainStoryFixture();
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
      const story = document.stories[0]!;
      const { steps } = issueScene(story);
      const [contract, request, confirmation] = steps;
      const alternateRole = request!.actorRef;
      const origin = 'http://stub.evidence.invalid';
      const makeStep = (
        modelStep: (typeof steps)[number],
        path: string,
        overrides: Partial<ChainSnapshot['steps'][number]> = {},
      ): ChainSnapshot['steps'][number] => ({
        ref: `${story.id}#${modelStep.id}`,
        routeId: `route.${modelStep.objectRef}`,
        contextRef: story.contextRef!,
        entityId: modelStep.objectRef,
        roleRef: modelStep.actorRef,
        allowedRoles: [{ ref: modelStep.actorRef, label: '默认角色' }],
        method: 'POST',
        path,
        url: `${origin}${path}`,
        navigation: { kind: 'entry', path },
        dependencies: [],
        callback: false,
        inputs: {},
        variables: {},
        caseIds: [],
        receipt: undefined,
        ...overrides,
      });
      const root = makeStep(contract!, '/contracts', {
        dependencies: ['seed'],
      });
      const audit = makeStep(contract!, '/audit', { ref: `${story.id}#audit` });
      const unrelated = makeStep(contract!, '/unrelated', {
        ref: `${story.id}#unrelated`,
      });
      const upstream = makeStep(request!, '/requests', {
        dependencies: [root.ref],
        navigation: {
          kind: 'follow-hal',
          fromStepRef: root.ref,
          rel: 'request',
        },
      });
      const target = makeStep(
        confirmation!,
        '/requests/{requestId}/confirmations',
        {
          variables: {
            requestId: {
              capture: 'request',
              ref: upstream.ref,
              path: '$.id',
              value: 'req-7',
            },
            warehouseId: {
              capture: 'warehouse',
              ref: 'seed',
              path: '$.warehouseId',
              value: 'warehouse-2',
            },
          },
          allowedRoles: [
            { ref: confirmation!.actorRef, label: '默认角色' },
            { ref: alternateRole, label: '备选角色' },
          ],
          dependencies: [audit.ref, upstream.ref],
          navigation: {
            kind: 'follow-hal',
            fromStepRef: upstream.ref,
            rel: 'confirm',
          },
          url: undefined,
        },
      );
      const later = makeStep(confirmation!, '/later', {
        ref: `${story.id}#later`,
        dependencies: [target.ref],
        navigation: { kind: 'follow-location', fromStepRef: target.ref },
        url: undefined,
      });
      const receiptOf = (step: typeof root, passed = true): CallReceipt => ({
        id: step.ref,
        flow: story.id,
        tier: 'happy',
        name: step.ref,
        method: step.method,
        url: `${origin}${step.path}`,
        status: passed ? 201 : 500,
        expectedStatus: 201,
        passed,
        skipped: false,
        errored: false,
        durationMs: 5,
        assertions: passed
          ? []
          : [
              { path: 'status', expected: 201, actual: 500, passed: false },
              {
                path: 'response.schema',
                expected: true,
                actual: false,
                passed: false,
              },
            ],
        ...(!passed && {
          driftIssues: [
            {
              type: 'type_mismatch',
              path: '/id',
              message: 'expected an id',
              keyword: 'type',
            },
          ],
        }),
        captures: {},
        navigation: [],
        body:
          step.ref === upstream.ref
            ? { private: 'upstream-response' }
            : undefined,
      });
      let snapshot: ChainSnapshot = {
        flowId: story.id,
        steps: [
          { ...root, receipt: receiptOf(root), writeAttempted: true },
          audit,
          unrelated,
          upstream,
          target,
          later,
        ],
        caseReceipts: {},
      };
      const initialSnapshot = snapshot;
      api.chainDebug.startSession = vi.fn(async () => snapshot);
      api.chainDebug.stopSession = vi.fn(async () => undefined);
      api.chainDebug.resetSession = vi.fn(
        async () => (snapshot = initialSnapshot),
      );
      const invoke = vi.fn<typeof api.chainDebug.invoke>(
        async ({ stepRef, roleRef }) => {
          const invoked = snapshot.steps.find(({ ref }) => stepRef === ref)!;
          expect(invoked.url).toBeDefined();
          const receipt = receiptOf(
            invoked,
            stepRef !== upstream.ref || outcome !== 'failed',
          );
          snapshot = {
            ...snapshot,
            steps: snapshot.steps.map((step) => {
              if (step.ref === stepRef)
                return {
                  ...step,
                  roleRef: roleRef ?? step.roleRef,
                  receipt,
                  writeAttempted: true,
                };
              if (
                stepRef === upstream.ref &&
                step.ref === target.ref &&
                outcome === 'passed'
              )
                return { ...step, url: `${origin}${step.path}` };
              return step;
            }),
          };
          return { receipt, snapshot };
        },
      );
      api.chainDebug.invoke = invoke;
      const { container } = render(
        <EditorScreen rootPath="/models/procurement" />,
      );
      await readyEngineeringCanvas();
      const canvas = within(
        container.querySelector<HTMLElement>(
          '[data-region="canvas-viewport"]',
        )!,
      );
      const drawer = await openChainWorkbench();
      await drawer.findByLabelText('请求 URL');
      chooseOption(
        drawer.getByRole('combobox', { name: '联调步骤' }),
        /交付确认/,
      );
      if (entry === 'canvas') {
        const node = canvas
          .getByRole('button', { name: '交付确认（履约确认）' })
          .closest<HTMLElement>('[data-node-id]')!;
        fireEvent.click(
          await within(node.parentElement!).findByRole('button', {
            name: '查看联调',
          }),
        );
        expect(invoke).not.toHaveBeenCalled();
      }
      expect(
        drawer.getByRole('button', { name: /来源接口：POST 交付请求/ }),
      ).toHaveAccessibleName(/等待上游链接/);
      const run = drawer.getByRole('button', { name: '运行至此' });
      expect(run).toBeEnabled();
      fireEvent.click(run);

      const invokedRefs = () =>
        invoke.mock.calls.map(([{ stepRef }]) => stepRef);
      if (outcome === 'passed') {
        expect(await drawer.findByText('201 · 5 ms')).toBeVisible();
        expect(invokedRefs()).toEqual([audit.ref, upstream.ref, target.ref]);
        fireEvent.click(
          drawer.getByRole('button', { name: '当前身份：默认角色' }),
        );
        chooseOption(
          drawer.getByRole('combobox', { name: '调用身份' }),
          '备选角色',
        );
        expect(drawer.getByText('上次回执 · 执行身份：默认角色')).toBeVisible();
        expect(drawer.getByTitle('当前身份：备选角色')).toBeVisible();
        fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
        fireEvent.keyDown(drawer.getByRole('combobox', { name: '调用身份' }), {
          key: 'Enter',
          ctrlKey: true,
        });
        expect(invokedRefs()).toEqual([audit.ref, upstream.ref, target.ref]);
        fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
        const rerun = drawer.getByRole('button', { name: '重跑当前步骤' });
        rerun.focus();
        fireEvent.keyDown(rerun, { key: 'Enter', ctrlKey: true });
        await waitFor(() =>
          expect(
            drawer.getByRole('button', { name: '重跑当前步骤' }),
          ).toBeEnabled(),
        );
        expect(invokedRefs()).toEqual([
          audit.ref,
          upstream.ref,
          target.ref,
          target.ref,
        ]);
        expect(invoke).toHaveBeenLastCalledWith(
          expect.objectContaining({
            stepRef: target.ref,
            roleRef: alternateRole,
          }),
        );
        expect(drawer.getByText('执行身份：备选角色')).toBeVisible();
        expect(drawer.queryByText(/上次回执/)).toBeNull();
        expect(drawer.getByLabelText('请求 URL')).toHaveTextContent(
          '/requests/req-7/confirmations',
        );
        fireEvent.keyDown(drawer.getByRole('tab', { name: '变量 (2)' }), {
          key: 'Enter',
        });
        const variables = within(
          drawer.getByRole('table', { name: '请求变量' }),
        );
        expect(
          variables.getByRole('row', { name: /requestId/ }),
        ).toHaveTextContent('上游接口捕获');
        expect(
          variables.getByRole('row', { name: /warehouseId/ }),
        ).toHaveTextContent('领域种子');
        expect(drawer.queryByText(/upstream-response/)).toBeNull();
        fireEvent.click(
          variables.getByRole('button', { name: 'POST 交付请求' }),
        );
        expect(
          drawer.getByRole('tabpanel', { name: '响应体' }),
        ).toHaveTextContent('upstream-response');
        chooseOption(
          drawer.getByRole('combobox', { name: '联调步骤' }),
          /交付确认/,
        );
        fireEvent.click(
          drawer.getByRole('button', { name: /来源接口：POST 交付请求/ }),
        );
        expect(drawer.getByLabelText('请求 URL')).toHaveTextContent(
          '/requests',
        );
        chooseOption(
          drawer.getByRole('combobox', { name: '联调步骤' }),
          /交付确认/,
        );
        fireEvent.click(drawer.getByRole('button', { name: '重置会话' }));
        await waitFor(() =>
          expect(
            drawer.getByRole('button', { name: '当前身份：默认角色' }),
          ).toBeVisible(),
        );
        expect(drawer.getByText('尚未运行')).toBeVisible();
        fireEvent.click(
          drawer.getByRole('button', { name: /来源接口：POST 交付请求/ }),
        );
        expect(drawer.getByLabelText('请求 URL')).toHaveTextContent(
          '/requests',
        );
        fireEvent.click(drawer.getByRole('button', { name: '关闭' }));
        const reopened = await openChainWorkbench();
        expect(await reopened.findByLabelText('请求 URL')).toHaveTextContent(
          '/requests',
        );
      } else {
        if (outcome === 'failed') {
          const receipts = await drawer.findByRole('tabpanel', {
            name: '步骤回执',
          });
          expect(receipts).toHaveTextContent('前置失败');
          expect(within(receipts).getByRole('table')).toHaveTextContent(
            '500 · 5 ms',
          );
          expect(
            within(receipts).getByRole('radio', { name: '阻断 1' }),
          ).toBeChecked();
          for (const [name, paths] of [
            ['全部 4', ['/contracts', '/audit', '/requests', target.path]],
            ['通过 2', ['/contracts', '/audit']],
            ['未运行 1', [target.path]],
            ['阻断 1', ['/requests']],
          ] as const) {
            fireEvent.click(within(receipts).getByRole('radio', { name }));
            expect(
              within(within(receipts).getByRole('table'))
                .getAllByRole('button')
                .map((row) => row.textContent),
            ).toEqual(paths.map((path) => `POST ${path}`));
          }
          expect(drawer.getByText('OpenAPI 3.1 · 1 项漂移')).toBeVisible();
          fireEvent.keyDown(
            drawer.getByRole('tab', { name: /断言与漂移\s*0\/2/ }),
            { key: 'Enter' },
          );
          expect(
            drawer.getByRole('list', { name: 'OpenAPI 漂移' }),
          ).toHaveTextContent('expected an id');
          expect(
            drawer.getByRole('list', { name: '断言结果' }),
          ).toHaveTextContent('status：预期 201，实际 500');
          expect(drawer.getByLabelText('请求 URL')).toHaveTextContent(
            '/requests',
          );
        } else {
          expect(
            await drawer.findByRole('tabpanel', { name: '步骤回执' }),
          ).toHaveTextContent('预检阻断 · 未发现可用的上游链接');
        }
        expect(invokedRefs()).toEqual([audit.ref, upstream.ref]);
        if (outcome === 'failed') {
          fireEvent.keyDown(drawer.getByRole('tab', { name: '步骤回执' }), {
            key: 'Enter',
          });
          fireEvent.click(drawer.getByRole('button', { name: '重跑原目标' }));
          expect(await drawer.findByText(/沿用回执/)).toBeVisible();
          expect(invokedRefs()).toEqual([audit.ref, upstream.ref]);
          fireEvent.click(drawer.getByRole('button', { name: '重跑当前步骤' }));
          await waitFor(() =>
            expect(invoke).toHaveBeenLastCalledWith({
              id: expect.any(String),
              stepRef: upstream.ref,
            }),
          );
          expect(invokedRefs()).toEqual([
            audit.ref,
            upstream.ref,
            upstream.ref,
          ]);
        }
      }
    },
  );

  describe('retrying an archived chain report', () => {
    const retry = { name: '重跑原目标' };

    async function runToFailure({ failNextPreview = false } = {}) {
      const document = createReadyChainStoryFixture();
      const api = readyProject(document);
      const story = document.stories[0]!;
      const upstream = stubChainStep(story);
      const target = {
        ...stubChainStep(story, 1),
        path: '/requests',
        url: 'http://stub.evidence.invalid/requests',
        dependencies: [upstream.ref],
      };
      const initialSnapshot: ChainSnapshot = {
        flowId: story.id,
        steps: [upstream, target],
        caseReceipts: {},
      };
      let snapshot = initialSnapshot;
      let revision = 0;
      const start = vi.fn<typeof api.chainDebug.startSession>(async (input) => {
        revision = input.revision;
        return snapshot;
      });
      api.chainDebug.startSession = start;
      vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
        async (input) =>
          input.revision === 1 && failNextPreview
            ? { success: false, revision: 1, error: '联调投影失败' }
            : {
                success: true,
                analysis: await livePreviewOf({
                  ...api.agentMock.liveModel()!,
                  ...input,
                }),
              },
      );
      const invoke = vi.fn<typeof api.chainDebug.invoke>(
        async ({ stepRef }) => {
          const step = snapshot.steps.find(({ ref }) => ref === stepRef)!;
          const passed = revision > 0;
          const receipt: CallReceipt = {
            id: stepRef,
            name: stepRef,
            flow: story.id,
            tier: 'happy',
            method: step.method,
            url: step.url!,
            status: passed ? 201 : 500,
            expectedStatus: 201,
            passed,
            skipped: false,
            errored: false,
            durationMs: 5,
            assertions: [],
            captures: {},
            navigation: [],
            body: undefined,
          };
          snapshot = {
            ...snapshot,
            steps: snapshot.steps.map((item) =>
              item.ref === stepRef
                ? { ...item, receipt, writeAttempted: true }
                : item,
            ),
          };
          return { receipt, snapshot };
        },
      );
      api.chainDebug.invoke = invoke;
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      fireEvent.keyDown(window, { key: 'D', shiftKey: true });
      const drawer = await openChainWorkbench();
      await drawer.findByLabelText('请求 URL');
      chooseOption(
        drawer.getByRole('combobox', { name: '联调步骤' }),
        /交付请求/,
      );
      fireEvent.click(drawer.getByRole('button', { name: '运行当前步骤' }));
      await drawer.findByRole('button', retry);

      const edit = async (steps = initialSnapshot.steps) => {
        snapshot = { ...initialSnapshot, steps };
        const nextRevision = api.calls.persistence.length + 1;
        await act(async () =>
          api.agentMock.commitPatch(
            commandPatch(api.agentMock.liveModel()!.document, {
              operator: 'update_model_manifest',
              input: { name: '修复 ' + nextRevision },
            }),
          ),
        );
        expect(api.calls.persistence.at(-1)?.revision).toBe(nextRevision);
        return nextRevision;
      };
      const checked = (revision: number, report = healthyReport()) =>
        act(() =>
          api.emitArtifactStatus({
            persistenceId: 'editor',
            revision,
            sourceDigest: 'disk',
            delivery: { kind: 'synced', directory: 'api', issues: [] },
            acceptance: { kind: 'empty' },
            sensors: { kind: 'checked', report },
          }),
        );
      const expectArchived = () => {
        const receipts = drawer.getByRole('tabpanel', { name: '步骤回执' });
        expect(receipts).toHaveTextContent(
          '原目标 POST /requests · 投影版本 0',
        );
        expect(receipts).toHaveTextContent('500 · 5 ms');
        expect(drawer.queryByRole('button', retry)).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(1);
      };
      return {
        drawer,
        edit,
        checked,
        expectArchived,
        invoke,
        upstream,
        target,
        start,
      };
    }

    it('waits for a successful current projection and check, then retries the original target on click', async () => {
      const {
        drawer,
        edit,
        checked,
        expectArchived,
        invoke,
        upstream,
        target,
        start,
      } = await runToFailure({ failNextPreview: true });
      checked(await edit());
      expect(await drawer.findByRole('alert')).toHaveTextContent(
        '联调投影失败',
      );
      expectArchived();

      const revision = await edit();
      await drawer.findByLabelText('请求 URL');
      expect(start).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision }),
      );
      expectArchived();
      checked(revision, healthyReport({ passed: false }));
      expectArchived();
      checked(revision, healthyReport({ unavailableSensors: ['check_fm'] }));
      expectArchived();

      checked(revision);
      expect(drawer.getByLabelText('请求 URL')).toHaveTextContent('/contracts');
      expect(invoke).toHaveBeenCalledTimes(1);
      fireEvent.click(await drawer.findByRole('button', retry));
      expect(await drawer.findByText('模拟通过')).toBeVisible();
      expect(invoke.mock.calls.map(([{ stepRef }]) => stepRef)).toEqual([
        upstream.ref,
        upstream.ref,
        target.ref,
      ]);
    });

    it.each(['deleted', 'entity', 'method', 'path'] as const)(
      'keeps the report without retry when its target changes (%s)',
      async (change) => {
        const {
          drawer,
          edit,
          checked,
          expectArchived,
          upstream,
          target,
          start,
        } = await runToFailure();
        const replacement = {
          entity: { ...target, entityId: upstream.entityId },
          method: { ...target, method: 'PUT' as const },
          path: { ...target, path: '/replacement' },
        };
        const revision = await edit(
          change === 'deleted' ? [upstream] : [upstream, replacement[change]],
        );
        checked(revision);
        await drawer.findByLabelText('请求 URL');
        expect(start).toHaveBeenLastCalledWith(
          expect.objectContaining({ revision }),
        );
        expectArchived();
      },
    );
  });

  it('explains a missing project path instead of rendering an empty canvas', async () => {
    installDesktopApi();

    render(<EditorScreen rootPath="" />);

    expect(await screen.findByText(/缺少项目路径/)).toBeInTheDocument();
  });

  it('opens drawable domains without stories and starts an empty model with the graph closed', async () => {
    const domain = createDesktopFixture().entities.find(
      (entity) => entity.category === 'context' && entity.kind === 'domain',
    )!;
    const document = createEmptyDomainModel();
    document.entities.push(domain);
    const api = readyProject(document);
    const { unmount } = render(<EditorScreen rootPath="/models/domain-only" />);
    const graph = await findCompanionGraph();
    await waitFor(() =>
      expect(
        graph.querySelector(`[data-context-id="${domain.id}"]`),
      ).toBeVisible(),
    );
    expect(screen.queryByRole('list', { name: '故事步骤' })).toBeNull();
    expect(api.calls.persistence).toEqual([]);
    unmount();
    readyProject(createEmptyDomainModel());
    const { container } = render(<EditorScreen rootPath="/models/empty" />);
    await screen.findByRole('banner', { name: '工作台顶栏' });
    expect(container.querySelector('#workbench-canvas')).toHaveAttribute(
      'data-state',
      'closed',
    );
    expect(container.querySelector('[data-node-id]')).toBeNull();
  });

  it('loads the source tree and draws the interactive canvas', async () => {
    const api = readyProject();

    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );

    expect(await readyCanvas()).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '故事导航' })).toBeVisible();
    expect(
      await screen.findByRole('group', { name: '画布工具' }),
    ).toBeVisible();
    const intent = within(screen.getByRole('region', { name: 'AI 指令' }));
    expect(
      intent.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: '画布 AI 对话' })).toBeNull();

    expect(await readyEngineeringCanvas()).toBeInTheDocument();
    expect(
      container.querySelector(
        '[data-node-id="35f8cb1d-50ea-5a11-a3d0-20b967bfd12a"]',
      ),
    ).toBeVisible();
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(screen.getByRole('navigation', { name: '故事导航' })).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('opens preflight from the only top-bar delivery action in business view', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const top = within(screen.getByRole('banner', { name: '工作台顶栏' }));
    const trigger = top.getByRole('button', { name: deliveryEntry });
    trigger.focus();
    fireEvent.click(trigger);
    const delivery = await screen.findByRole('dialog', { name: '交付中心' });
    expect(
      within(delivery).getByRole('region', { name: '交付前检查' }),
    ).toBeVisible();
    closeWorkbenchDialog('交付中心');
    await waitFor(() => expect(trigger).toHaveFocus());
    const menu = openWorkbenchMenu();
    expect(menu.queryByRole('menuitem', { name: deliveryEntry })).toBeNull();
  });

  it('opens a rule-counterexample authoring prompt from a coverage finding', async () => {
    const model = createDesktopStoryFixture();
    const request = issueScene(model.stories[0]!).steps[1]!;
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
    render(<EditorScreen rootPath="/models/procurement" />);
    await openProcurementReview();
    act(() =>
      api.emitArtifactStatus({
        persistenceId: 'editor',
        revision: 0,
        sourceDigest: 'disk',
        delivery: { kind: 'running' },
        acceptance: { kind: 'empty' },
        sensors: {
          kind: 'checked',
          report: healthyReport({
            infoCount: 1,
            issues: [
              {
                issueId: 'deadline',
                severity: 'info',
                source: 'audit_negative_coverage',
                code: 'NEGATIVE_GUARD_UNCOVERED',
                targetNodeId: request.objectRef,
                title: '交付规则缺少拒收反例',
                message: '用正向故事步骤验证 CEL 拒收。',
                suggestion: '补充规则反例',
                negativeCoverage: { ruleRef: 'rule.delivery-guard' },
              },
            ],
          }),
        },
      }),
    );
    const review = await showStoryDetails();
    fireEvent.click(
      await review.findByRole('button', { name: /发起交付请求/ }),
    );
    const suggestion = await review.findByRole('button', { name: /诊断建议/ });
    expect(suggestion.closest('[data-story-step]')).toHaveAttribute(
      'data-story-step',
      '2',
    );
    fireEvent.change(screen.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '还在整理交付条件' },
    });
    fireEvent.click(suggestion);
    const details = within(
      await screen.findByRole('dialog', { name: '本步诊断建议' }),
    );
    const diagnostics = within(
      details.getByRole('list', { name: '本步交付诊断' }),
    );
    fireEvent.click(
      diagnostics.getByRole('button', { name: '预填修复规则的请求' }),
    );
    const draft =
      await screen.findByPlaceholderText('继续讲，或者告诉我哪里不对…');
    expect(draft).toHaveValue('还在整理交付条件');
    fireEvent.click(await screen.findByRole('button', { name: '替换原文' }));
    expect((draft as HTMLTextAreaElement).value).toContain(
      'rule.delivery-guard',
    );
    await act(async () => {
      fireEvent.change(draft, { target: { value: '我的修复建议' } });
      fireEvent.click(review.getByRole('button', { name: /签署采购协议/ }));
    });
    expect(draft).toHaveValue('我的修复建议');
    expect(screen.queryByRole('button', { name: '退出审阅' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: '模型检查' })).toBeNull();
  });

  it('collapses and reopens the companion graph while keeping the story', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    const story = await readyCanvas();
    const canvas = await openCompanionGraph();
    chooseWorkbenchAction('收起伴随图');
    await waitFor(() => expect(canvas).toHaveAttribute('data-state', 'closed'));
    expect(canvas).toHaveAttribute('inert');
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    expect(story).toBeVisible();
    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    expect(canvas).toBeVisible();
    expect(story).toBeVisible();
  });

  it.each([1180, 1440])(
    'restores the enlarged graph before focusing story search at %ipx',
    async (width) => {
      vi.stubGlobal('innerWidth', width);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      readyProject();
      render(<EditorScreen rootPath="/models/procurement" />);
      const graph = within(await findCompanionGraph());
      const expand = graph.getByRole('button', { name: '放大伴随图' });
      expand.focus();
      fireEvent.click(expand);
      expect(
        screen.queryByRole('separator', { name: /调整.*宽度/ }),
      ).toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(expand).toHaveFocus();
      fireEvent.click(expand);
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      fireEvent.click(
        await screen.findByRole('option', { name: /搜索流程、步骤或字段/ }),
      );
      const field = await screen.findByRole('searchbox', {
        name: '搜索故事、角色或凭证…',
      });
      await waitFor(() => expect(field).toHaveFocus());
      expect(expand).toBeVisible();
    },
  );

  it('resizes both workbench separators and restores responsive defaults', async () => {
    vi.stubGlobal('innerWidth', 1440);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    const left = screen.getByRole('separator', { name: '调整流程导航宽度' });
    const right = screen.getByRole('separator', { name: '调整伴随图宽度' });
    const widths = () => ({
      left: Number(left.getAttribute('aria-valuenow')),
      right: Number(right.getAttribute('aria-valuenow')),
    });
    const resizeWindow = (width: number) => {
      vi.stubGlobal('innerWidth', width);
      fireEvent.resize(window);
    };
    const wide = widths();
    resizeWindow(1180);
    const narrow = widths();
    expect(narrow.left).toBeLessThan(wide.left);
    expect(narrow.right).toBeLessThan(wide.right);

    resizeWindow(1440);
    const adjusted = { left: wide.left - 12, right: wide.right - 12 };
    fireEvent.keyDown(left, { key: 'ArrowLeft' });
    expect(widths()).toEqual({ left: adjusted.left, right: wide.right });
    fireEvent.keyDown(right, { key: 'ArrowRight' });
    expect(widths()).toEqual(adjusted);
    resizeWindow(1180);
    expect(widths()).toEqual(adjusted);
    fireEvent.doubleClick(left);
    expect(widths()).toEqual({ left: narrow.left, right: adjusted.right });
    fireEvent.keyDown(right, { key: 'Home' });
    expect(widths()).toEqual(narrow);
  });

  it('preserves a collapsed companion graph when switching both lenses', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyEngineeringCanvas();
    const canvas = await findCompanionGraph();
    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    showBusiness();
    expect(canvas).toHaveAttribute('data-state', 'closed');
    expect(canvas).toHaveAttribute('inert');
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
    await showEngineering();
    expect(screen.getByRole('region', { name: '业务故事' })).toBeVisible();
    expect(canvas).toHaveAttribute('data-state', 'closed');
  });

  it('returns focus to the chain opener without clearing canvas selection', async () => {
    readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyEngineeringCanvas();
    const node = container.querySelector<HTMLElement>(
      '[data-node-id="35f8cb1d-50ea-5a11-a3d0-20b967bfd12a"]',
    )!;
    fireEvent.click(node);
    const opener = screen.getByRole('button', {
      name: '打开快速命令',
    });
    opener.focus();
    const chain = await openChainWorkbench();
    const close = chain.getByRole('button', { name: '关闭' });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(opener).toHaveFocus());
    expect(node).toHaveAttribute('aria-pressed', 'true');
  });

  it('toggles the glossary with Mod+1 and the flow navigator with Mod+3', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();

    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await findGlossary();
    fireEvent.keyDown(glossary, { key: '1', metaKey: true });
    expect(glossary).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: '3', metaKey: true });
    expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull();
    fireEvent.keyDown(window, { key: '3', metaKey: true });
    expect(screen.getByRole('navigation', { name: '故事导航' })).toBeVisible();
  });

  it('keeps scope and view mode out of the document and undo history', async () => {
    const api = readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();
    await openCompanionGraph();
    chooseOption(screen.getByLabelText('业务边界'), /商品目录/);
    await readyEngineeringCanvas();
    const world = container.querySelector(
      '.react-flow__viewport',
    ) as HTMLElement;
    const beforeKeys = world.style.transform;
    fireEvent.keyDown(screen.getByLabelText('业务边界'), { key: '+' });
    expect(world.style.transform).toBe(beforeKeys);
    await waitFor(() =>
      expect(
        container.querySelector(
          '[data-node-id="5afa0590-beb3-53e9-a423-4578e2f61936"]',
        ),
      ).toHaveStyle({ height: '64px' }),
    );
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(await screen.findByRole('option', { name: /撤销/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull(),
    );
    expect(api.calls.persistence).toHaveLength(0);
    expect(api.calls.flushPersistence).toHaveLength(0);
    expect(screen.getByText('已保存')).toBeVisible();
  });

  it('resets scope when quick search selects an out-of-scope object', async () => {
    readyProject();
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();
    await openCompanionGraph();
    chooseOption(screen.getByLabelText('业务边界'), /商品目录/);
    expect(
      container.querySelector(
        '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
      ),
    ).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '交付请求' },
    });
    fireEvent.click(
      within(screen.getByRole('group', { name: '业务对象' })).getByRole(
        'option',
        { name: /交付请求/ },
      ),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('业务边界')).toHaveTextContent('全部'),
    );
    expect(
      container.querySelector(
        '[data-node-id="9f790b4d-f91f-59f1-afa0-5408679f49dd"]',
      ),
    ).not.toHaveAttribute('aria-disabled');
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    expect(screen.getByRole('group', { name: '对象操作' })).toHaveTextContent(
      '交付请求',
    );
  });

  it('has no save button and offers a keyboard flush without rewriting a clean model', async () => {
    const api = readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    expect(screen.queryByRole('button', { name: '保存模型' })).toBeNull();
    fireEvent.keyDown(window, { key: 's', metaKey: true });
    await waitFor(() => expect(api.calls.flushPersistence).toEqual(['editor']));
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('opens command navigation from the header', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();

    fireEvent.click(screen.getByRole('button', { name: '打开快速命令' }));
    expect(
      await screen.findByRole('dialog', { name: '快速命令' }),
    ).toBeInTheDocument();
  });

  it('opens the delivery hub from its chord', async () => {
    const api = installDesktopApi({
      openResult: {
        success: true,
        project: projectSummary({ name: '桌面端夹具（Desktop Fixture）' }),
        document: createDesktopFixture(),
        issues: [],
      },
      deliveryPreviewResult: {
        success: true,
        preview: {
          modelId: 'desktop-fixture',
          modelName: '桌面端夹具',
          contexts: [
            {
              id: 'e0d0675e-06b3-5915-af89-0107287723fe',
              name: '商品采购',
              kind: 'fulfillment',
              supplies: [],
              consumes: [],
              notes: '合同上下文。',
              routeCount: 4,
              routePrefixes: ['/product-procurements'],
              routes: [],
            },
          ],
          links: [],
          limitations: [],
        },
      },
    });

    const project = api.projects;
    const originalPreview = project.deliveryLivePreview;
    const preview = vi
      .spyOn(project, 'deliveryLivePreview')
      .mockImplementation(async (input) => {
        const result = await originalPreview(input);
        return result.success
          ? {
              success: true,
              analysis: {
                ...result.analysis,
                contractFlows: [
                  {
                    contextId: 'e0d0675e-06b3-5915-af89-0107287723fe',
                    contractRef: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
                    label: '商品采购',
                    isEntry: true,
                    preContractContextIds: [],
                    dependsOnContextIds: [],
                  },
                ],
                candidateRoutes: [
                  candidateRoute(
                    reviewRoute('sign', 'sign', { summary: '签署采购协议' }),
                  ),
                ],
                reviewRoutes: [
                  reviewRoute(
                    'route.sign.35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
                    'sign',
                    {
                      entityRef: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
                      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
                      contractRef: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',

                      summary: '签署采购协议',
                    },
                  ),
                ],
              },
            }
          : result;
      });
    render(<EditorScreen rootPath="/models/procurement" />);

    await readyCanvas();
    fireEvent.keyDown(window, { key: 'e', metaKey: true });

    const hub = await screen.findByRole('dialog', { name: '交付中心' });
    expect(
      within(hub).getByRole('region', { name: '交付前检查' }),
    ).toBeVisible();
    selectWorkbenchTab('OpenAPI 3.1 契约');
    expect(
      await within(hub).findByRole('region', { name: '故事与接口' }),
    ).toHaveTextContent('签署采购协议');
    expect(
      within(hub).getByRole('tab', {
        name: 'OpenAPI 3.1 契约',
        selected: true,
      }),
    ).toBeVisible();
    expect(preview).toHaveBeenCalledExactlyOnceWith({
      rootPath: '/models/procurement',
      revision: 0,
    });
    expect(
      within(hub).getByRole('combobox', { name: '上下文边界' }),
    ).toBeVisible();
    expect(
      within(
        within(hub).getByRole('tablist', { name: '交付视图' }),
      ).getAllByRole('tab'),
    ).toHaveLength(3);
    expect(
      within(hub).getByRole('button', { name: '复制 OpenAPI' }),
    ).toBeEnabled();
    expect(api.calls.deliveryLivePreview).toContain('/models/procurement');
    expect(
      within(hub).queryByRole('button', { name: '导出当前草稿' }),
    ).toBeNull();
    closeWorkbenchDialog('交付中心');
    expect(screen.queryByRole('dialog', { name: '交付中心' })).toBeNull();
    expect(screen.getByText('已保存')).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true });
    const palette = await screen.findByRole('dialog', { name: '快速命令' });
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: '交付' },
    });
    fireEvent.click(
      within(palette).getByRole('option', { name: /打开交付中心/ }),
    );
    const reopened = await screen.findByRole('dialog', {
      name: '交付中心',
    });
    fireEvent.keyDown(reopened, { code: 'Digit2', altKey: true });
    closeWorkbenchDialog('交付中心');
    expect(
      screen.getByRole('button', { name: '更多工作台操作' }),
    ).toBeInTheDocument();
  });

  it.each([true, false])(
    'returns to preflight and rechecks the confirmed revision (linked step: %s)',
    async (linked) => {
      const model = createDesktopStoryFixture();
      const story = model.stories[0]!;
      const first = issueScene(story).steps[0]!;
      const summary = '短缺时允许部分签收吗？';
      model.assumptions = [
        {
          type: 'assumption',
          id: 'delivery-choice',
          category: 'evidence_sufficiency',
          status: 'ai_assumed',
          impact: 'high',
          summary,
          currentChoice: '允许按实收数量部分签收。',
          rationale: '合同尚未明确。',
          alternatives: [
            { id: 'reject', label: '整单拒收', businessEffect: '重新配送。' },
          ],
          targetRefs: [
            linked
              ? { storyId: story.id, stepId: first.id }
              : { storyId: story.id, entityIds: [first.actorRef] },
          ],
        },
      ];
      const api = readyProject(model);
      const check = vi
        .spyOn(api.agent, 'triggerSensors')
        .mockImplementation(async ({ revision }) =>
          healthyReport({ documentRevision: revision }),
        );
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      const delivery = await openDeliveryFromToolbar();
      const review = await within(delivery).findByRole('button', {
        name: '查看并确认业务口径',
      });
      await waitFor(() => expect(review).toBeEnabled());
      fireEvent.click(review);
      const decision = linked
        ? await screen.findByRole('article', { name: summary })
        : await screen.findByRole('dialog', { name: '查看并确认业务口径' });
      expect(decision).toHaveTextContent('允许按实收数量部分签收。');
      expect(api.calls.persistence).toHaveLength(0);
      fireEvent.click(
        within(decision).getByRole('button', { name: '确认业务口径' }),
      );
      const back = await screen.findByRole('button', {
        name: '返回交付并重新检查',
      });
      await waitFor(() => expect(back).toBeEnabled());
      expect(back.closest('details:not([open])')).toBeNull();
      fireEvent.click(back);
      await waitFor(() =>
        expect(check).toHaveBeenCalledWith(
          expect.objectContaining({ revision: 1 }),
        ),
      );
      const checks = await screen.findByRole('region', { name: '交付前检查' });
      expect(checks).not.toHaveTextContent(summary);
      expect(
        within(checks).getByRole('button', {
          name: '交付前检查',
          expanded: true,
        }),
      ).toBeVisible();
    },
  );

  it('returns to delivery without sending or losing input if route recovery cannot be staged', async () => {
    const api = readyProject();
    const requests = spyModelingRequests(api);
    const cut = candidateRoute(reviewRoute('cut', 'request'), false);
    const downstream = candidateRoute(
      reviewRoute('downstream', 'confirm', { entityRef: 'removed-entity' }),
    );
    const analysis = liveDeliveryPreview(0);
    const network = {
      ...reviewNetwork([cut, downstream]),
      prunedEdges: [
        {
          ...reviewNetworkEdge(cut.id, downstream.id, 'ev:confirm'),
          brokenByOverlay: true,
        },
      ],
    };
    vi.spyOn(api.projects, 'deliveryLivePreview').mockResolvedValue({
      success: true,
      analysis: { ...analysis, preview: { ...analysis.preview, network } },
    });
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const input = screen.getByRole('textbox', { name: '业务场景' });
    fireEvent.change(input, { target: { value: '用户的原文' } });
    const dialog = await openDeliveryFromToolbar();
    const recover = { name: '预填恢复上游路由的请求' };
    fireEvent.click(await within(dialog).findByRole('button', recover));
    expect(await screen.findByText(/未能预填请求/)).toHaveTextContent(
      '请求未发送，模型未修改。',
    );
    expect(input).toHaveValue('用户的原文');
    fireEvent.click(screen.getByRole('button', { name: '返回交付' }));
    expect(await screen.findByRole('button', recover)).toBeVisible();
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });
  it('preserves the original request when returning to preflight from bulk repair', async () => {
    const api = readyProject();
    const missingConfirmation: SensorReport['issues'][number] = {
      issueId: 'confirmation',
      severity: 'block',
      source: 'check_fm',
      code: 'FM_INCONSISTENT',
      message: '采购协议缺少确认端',
    };
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async ({ revision }) => ({
        success: true,
        analysis: liveDeliveryPreview(revision),
      }),
    );
    const requests = spyModelingRequests(api);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const input = screen.getByRole('textbox', { name: '业务场景' });
    fireEvent.change(input, { target: { value: '用户的原文' } });
    act(() =>
      api.emitArtifactStatus({
        persistenceId: 'editor',
        revision: 0,
        sourceDigest: 'disk',
        delivery: { kind: 'running' },
        acceptance: { kind: 'empty' },
        sensors: {
          kind: 'checked',
          report: healthyReport({
            passed: false,
            blockCount: 1,
            issues: [missingConfirmation],
          }),
        },
      }),
    );
    const dialog = await openDeliveryFromToolbar('交付 · 1 项阻断');
    fireEvent.click(
      await within(dialog).findByRole('button', {
        name: '预填全部阻断的修复请求',
      }),
    );
    const stage = within(await screen.findByRole('main'));
    expect(await stage.findByText('请求尚未发送，模型未修改。')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: '保留原文' }));
    expect(input).toHaveValue('用户的原文');
    fireEvent.click(screen.getByRole('button', { name: '返回交付' }));
    expect(
      await screen.findByRole('region', { name: '阻断交付' }),
    ).toHaveTextContent(missingConfirmation.message);
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });
  it('regenerates both failed delivery products once, separately from rechecking the model', async () => {
    const api = readyProject();
    const schedule = deferred<void>();
    const request = api.projects.request;
    const retry = vi.fn();
    api.projects.request = async (handle, method, params) => {
      if (method !== 'workspace.regenerate')
        return request(handle, method, params);
      retry(handle, params);
      await schedule.promise;
      return {
        sessionId: handle,
        operationId: params?.operationId,
        revision: 0,
      };
    };
    const failed = {
      kind: 'failed',
      error: '无法写入 OpenAPI 文件。',
    } as const;
    const status = {
      persistenceId: 'editor',
      revision: 0,
      sourceDigest: 'test',
      delivery: failed,
      acceptance: failed,
      sensors: {
        kind: 'checked',
        report: healthyReport({ documentRevision: 0 }),
      },
    } as const;
    vi.spyOn(api.projects, 'readArtifactStatus').mockResolvedValue(status);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const hub = within(await openDeliveryFromToolbar());
    const checks = within(hub.getByRole('region', { name: '交付前检查' }));
    expect(await checks.findByText('交付产物生成失败')).toBeVisible();
    expect(checks.getByText(failed.error)).toBeVisible();
    const check = checks.getByRole('button', { name: '重新检查' });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    await waitFor(() => expect(api.calls.triggerSensors).toHaveLength(1));
    await waitFor(() => expect(check).toBeEnabled());
    expect(retry).not.toHaveBeenCalled();
    const regenerate = checks.getByRole('button', {
      name: '重新生成交付产物',
    });
    fireEvent.click(regenerate);
    fireEvent.click(regenerate);
    expect(retry).toHaveBeenCalledExactlyOnceWith('editor', {
      expectedRevision: 0,
      operationId: expect.any(String),
    });
    expect(
      await checks.findByRole('button', { name: '正在生成…' }),
    ).toBeDisabled();
    expect(checks.queryByText(failed.error)).toBeNull();
    await act(async () => schedule.resolve());
    expect(checks.getByRole('status')).toHaveTextContent('正在生成');
    expect(hub.queryByText(/交付产物已更新/)).toBeNull();
    act(() =>
      api.emitArtifactStatus({
        ...status,
        delivery: { kind: 'running' },
        acceptance: { kind: 'running' },
        sensors: { kind: 'running' },
      }),
    );
    await waitFor(() => expect(check).toBeDisabled());
    act(() =>
      api.emitArtifactStatus({
        ...status,
        delivery: { kind: 'synced', directory: '/release', issues: [] },
        acceptance: { kind: 'synced', flows: 2 },
      }),
    );
    expect(await hub.findByText(/交付产物已更新/)).toBeVisible();
    expect(
      checks.queryByRole('button', { name: '重新生成交付产物' }),
    ).toBeNull();
    expect(checks.queryByText('交付产物生成失败')).toBeNull();
    expect(api.calls.triggerSensors).toHaveLength(1);
    expect(api.calls.flushPersistence).toEqual([]);
  });

  it('shows a write failure and offers a retry without claiming success', async () => {
    const api = readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    act(() =>
      api.emitPersistenceStatus({
        persistenceId: 'editor',
        revision: 0,
        kind: 'failed',
        error: '磁盘不可写。',
      }),
    );
    expect(screen.getByText('保存失败')).toHaveAttribute(
      'title',
      '磁盘不可写。',
    );
    expect(screen.queryByText('已保存')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    await waitFor(() => expect(api.calls.flushPersistence).toEqual(['editor']));
  });

  it('surfaces an unreadable model tree and reopens the original project after repair', async () => {
    const api = readyProject();
    const detail = 'model.json 无法解析。';
    const open = vi
      .spyOn(api.projects, 'open')
      .mockResolvedValueOnce({ success: false, error: detail });
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    render(<EditorScreen rootPath="/models/broken" />);

    expect(await screen.findByText('无法打开项目')).toBeVisible();
    fireEvent.click(screen.getByText('错误详情'));
    expect(screen.getByText(detail)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '复制详情' }));
    expect(await screen.findByText('已复制错误详情')).toBeVisible();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(detail);
    fireEvent.click(screen.getByRole('button', { name: '返回首页' }));
    expect(api.calls.openDashboard).toBe(1);
    expect(open).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重新打开' }));
    await screen.findByRole('region', { name: 'AI 指令' });
    expect(open).toHaveBeenNthCalledWith(2, '/models/broken');
    expect(screen.queryByText('无法打开项目')).toBeNull();
  });

  it('retries failed model sync from the business toolbar without reopening or saving', async () => {
    const api = readyProject(createDesktopStoryFixture());
    const read = vi
      .spyOn(api.projects, 'readPersistenceStatus')
      .mockRejectedValueOnce(Error('状态不可用'))
      .mockRejectedValueOnce(Error('同步仍不可用'));
    render(<EditorScreen rootPath="/models/procurement" />);
    const retry = await screen.findByRole('button', { name: '重试同步' });
    expect(screen.getByText('同步失败')).toHaveAttribute('title', '状态不可用');
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.getByText('同步失败')).toHaveAttribute(
        'title',
        '同步仍不可用',
      ),
    );
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('同步失败')).toBeNull());
    expect(read).toHaveBeenLastCalledWith('editor');
    expect(api.calls.open).toEqual(['/models/procurement']);
    expect(api.calls.flushPersistence).toEqual([]);
  });
});

describe('EditorScreen sensors', () => {
  const contractId = '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a';
  const missingConfirmation: SensorReport['issues'][number] = {
    issueId: 'check_fm:FM_INCONSISTENT:1',
    severity: 'block',
    source: 'check_fm',
    code: 'FM_INCONSISTENT',
    message: '采购协议缺少确认端',
    targetNodeId: `${contractId}#signed_at`,
    suggestion: '补齐履约配对。',
  };

  it('shares current route and diagnostic bindings across glossary and list without checking on navigation', async () => {
    const viewport = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(220);
    onTestFinished(() => viewport.mockRestore());
    const api = readyProject();
    const initial = deferred<LiveDeliveryResult>();
    const next = deferred<LiveDeliveryResult>();
    const latest = deferred<SensorReport | null>();
    const preview = vi
      .spyOn(api.projects, 'deliveryLivePreview')
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(next.promise);
    const read = vi
      .spyOn(api.agent, 'latestReport')
      .mockReturnValue(latest.promise);
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = within(await findGlossary());
    const dictionary = glossary.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(dictionary, { target: { value: '采购协议' } });
    fireEvent.keyDown(dictionary, { key: 'Enter' });
    fireEvent.click(glossary.getByRole('button', { name: '工程信息' }));
    expect(glossary.getByText('接口绑定待确认')).toBeVisible();
    expect(glossary.getByText('正在计算诊断…')).toBeVisible();
    expect(glossary.getByText('待检查')).toBeVisible();
    expect(glossary.queryByText('通过')).toBeNull();

    await act(async () => latest.resolve(null));
    expect(await glossary.findByText('当前版本尚无诊断结果。')).toBeVisible();
    const disk = {
      persistenceId: 'editor',
      revision: 0,
      sourceDigest: 'source',
      delivery: { kind: 'running' },
      acceptance: { kind: 'empty' },
    } as const;
    act(() =>
      api.emitArtifactStatus({
        ...disk,
        sensors: { kind: 'failed', error: '检查器中断' },
      }),
    );
    expect(await glossary.findByText('诊断失败：检查器中断')).toBeVisible();
    act(() =>
      api.agentMock.emitReport(
        healthyReport({
          documentRevision: 0,
          unavailableSensors: ['audit_api'],
          passed: false,
          blockCount: 1,
          issues: [missingConfirmation],
        }),
      ),
    );
    expect(
      await glossary.findByText('部分检查未能完成，请重新检查。'),
    ).toBeVisible();
    expect(glossary.getByText('阻断')).toBeVisible();
    fireEvent.click(glossary.getByRole('button', { name: '检查详情' }));
    expect(glossary.getByText(missingConfirmation.message)).toBeVisible();
    fireEvent.click(glossary.getByRole('radio', { name: '列表' }));
    const list = glossary.getByRole('searchbox', { name: '搜索列表' });
    fireEvent.change(list, { target: { value: '采购协议' } });
    const rowOf = async (name: string) =>
      within((await glossary.findByRole('button', { name })).closest('tr')!);
    expect((await rowOf('采购协议')).getByText('阻断')).toBeVisible();
    fireEvent.change(list, { target: { value: '交付请求' } });
    const unexamined = await rowOf('交付请求');
    expect(unexamined.getByText('待检查')).toBeVisible();
    expect(unexamined.queryByText('通过')).toBeNull();
    fireEvent.click(glossary.getByRole('radio', { name: '词典' }));

    await act(async () =>
      initial.resolve({
        success: true,
        analysis: {
          ...liveDeliveryPreview(0),
          reviewRoutes: [
            reviewRoute('q3-contract', 'read', {
              entityRef: contractId,
              path: '/q3-contract',
            }),
          ],
        },
      }),
    );
    act(() => api.agentMock.emitReport(healthyReport({ documentRevision: 0 })));
    expect(await glossary.findByText('/q3-contract')).toBeVisible();
    expect(await glossary.findByText('通过')).toBeVisible();
    fireEvent.click(glossary.getByRole('radio', { name: '列表' }));
    fireEvent.change(glossary.getByRole('searchbox', { name: '搜索列表' }), {
      target: { value: '采购协议' },
    });
    const row = await rowOf('采购协议');
    expect(row.getByText('通过')).toBeVisible();
    expect(row.getByText('GET /q3-contract')).toBeVisible();

    await act(async () =>
      api.agentMock.commitPatch(
        commandPatch(api.agentMock.liveModel()!.document, {
          operator: 'update_model_manifest',
          input: { name: '当前版本' },
        }),
      ),
    );
    expect(await row.findByText('待检查')).toBeVisible();
    expect(
      glossary.getByText('正在确认接口绑定，当前状态未知。'),
    ).toBeVisible();
    expect(row.queryByText('GET /q3-contract')).toBeNull();
    const revision = api.agentMock.liveModel()!.revision;
    await act(async () =>
      next.resolve({ success: true, analysis: liveDeliveryPreview(revision) }),
    );
    expect(await row.findByText('未绑定')).toBeVisible();
    fireEvent.click(glossary.getByRole('radio', { name: '词典' }));
    expect(await glossary.findByText('未绑定接口')).toBeVisible();
    expect(glossary.getByText('待检查')).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
    expect(preview.mock.calls.map(([input]) => input.revision)).toEqual([
      0,
      revision,
    ]);
    expect(api.calls.triggerSensors).toEqual([]);
    expect(api.calls.persistence).toHaveLength(1);
  });

  it('labels a passed model check only for the current saved revision', async () => {
    const api = readyProject();
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    let finish!: (report: ReturnType<typeof healthyReport>) => void;
    vi.spyOn(api.agent, 'triggerSensors').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const preflight = () =>
      within(screen.getByRole('region', { name: '交付前检查' }));
    const reopen = async () => {
      closeWorkbenchDialog('交付中心');
      await openDeliveryFromToolbar('交付');
    };
    const runCheck = async () => {
      const recheck = preflight().getByRole('button', { name: '重新检查' });
      await waitFor(() => expect(recheck).toBeEnabled());
      fireEvent.click(recheck);
      expect(await preflight().findByText('正在检查模型…')).toBeVisible();
    };
    await openDeliveryFromToolbar('交付');
    await runCheck();
    await reopen();
    expect(preflight().getByText('正在检查模型…')).toBeVisible();
    await act(async () => finish(healthyReport({ documentRevision: 99 })));
    await reopen();
    await runCheck();
    await act(async () =>
      finish(
        healthyReport({
          documentRevision: 0,
          passed: false,
          unavailableSensors: ['check_fm'],
        }),
      ),
    );
    await reopen();
    expect(
      await preflight().findByText('部分检查未能完成，请重新检查。'),
    ).toBeVisible();
    await runCheck();
    await act(async () => finish(healthyReport({ documentRevision: 0 })));
    closeWorkbenchDialog('交付中心');
    const passed = '交付 · 模型检查通过';
    expect(await screen.findByRole('button', { name: passed })).toBeVisible();
    act(() =>
      api.emitPersistenceStatus({
        persistenceId: 'editor',
        revision: 0,
        kind: 'conflict',
        error: '外部源文件已更新',
      }),
    );
    expect(screen.getByRole('button', { name: '交付' })).toBeVisible();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it.each(['complete', 'partial'] as const)(
    'shows a %s persisted verdict in delivery and jumps to its confirmed blocker',
    async (coverage) => {
      const api = readyProject();
      vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
        async (input) => ({
          success: true,
          analysis: await livePreviewOf({
            ...api.agentMock.liveModel()!,
            ...input,
          }),
        }),
      );
      const report = healthyReport({
        passed: false,
        blockCount: 1,
        isStageGateReady: false,
        issues: [missingConfirmation],
        unavailableSensors: coverage === 'partial' ? ['audit_api'] : [],
      });
      render(<EditorScreen rootPath="/models/procurement" />);
      await readyCanvas();
      act(() =>
        api.emitArtifactStatus({
          persistenceId: 'editor',
          revision: 0,
          sourceDigest: 'disk',
          delivery: { kind: 'running' },
          acceptance: { kind: 'empty' },
          sensors: { kind: 'checked', report },
        }),
      );
      expect(
        document.querySelector('[data-workbench-lens="business"]'),
      ).toBeTruthy();
      const diagnostics = await screen.findByRole('button', {
        name: '交付 · 1 项阻断',
      });
      if (coverage === 'partial') {
        expect(
          screen.queryByRole('button', { name: '交付 · 模型检查通过' }),
        ).toBeNull();
      }
      expect(api.calls.triggerSensors).toEqual([]);
      fireEvent.click(diagnostics);
      const preflight = within(
        await screen.findByRole('region', { name: '交付前检查' }),
      );
      expect(
        preflight.getByRole('region', { name: '阻断交付' }),
      ).toHaveTextContent(missingConfirmation.message);
      if (coverage === 'partial') {
        expect(
          preflight.getByText('部分检查未能完成，请重新检查。'),
        ).toBeVisible();
      }

      fireEvent.click(
        await within(
          screen.getByRole('region', { name: '阻断交付' }),
        ).findByRole('button', { name: '在工程视角定位' }),
      );

      expect(
        await screen.findByRole('group', { name: '对象操作' }),
      ).toHaveTextContent('采购协议');
      expect(
        document.querySelector('[data-workbench-lens="engineering"]'),
      ).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('locates the original relationship from a finding while routing is unavailable', async () => {
    const place = vi.spyOn(canvasInteraction, 'computeFulfillmentLayout');
    onTestFinished(() => place.mockRestore());
    place.mockImplementation(() => {
      throw new Error('routing unavailable');
    });
    const api = readyProject();
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await livePreviewOf({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    const report = healthyReport({
      passed: false,
      blockCount: 1,
      isStageGateReady: false,
      issues: [
        {
          ...missingConfirmation,
          message: '请检查交付请求与采购合同的引用关系',
          targetNodeId: 'relation.delivery-references-contract',
        },
      ],
    });
    render(<EditorScreen rootPath="/models/edge-finding" />);
    await readyCanvas();
    await openCompanionGraph();
    await screen.findByText(/画布布局失败：routing unavailable/);
    act(() =>
      api.emitArtifactStatus({
        persistenceId: 'editor',
        revision: 0,
        sourceDigest: 'disk',
        delivery: { kind: 'running' },
        acceptance: { kind: 'empty' },
        sensors: { kind: 'checked', report },
      }),
    );
    await openDeliveryFromToolbar('交付 · 1 项阻断');
    const blockers = within(
      await screen.findByRole('region', { name: '阻断交付' }),
    );
    fireEvent.click(
      await blockers.findByRole('button', { name: '在工程视角定位' }),
    );
    expect(
      await screen.findByRole('group', { name: '关系操作' }),
    ).toHaveTextContent('交付请求依据采购合同');
  });

  it('shows a committed model change in the glossary and removes it after undo', async () => {
    const api = readyProject();

    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    await openCompanionGraph();

    chooseOption(screen.getByLabelText('业务边界'), /商品采购/);
    await act(async () =>
      api.agentMock.commitPatch(
        commandPatch(
          createDesktopFixture(),
          {
            operator: 'upsert_entities',
            input: {
              entities: [
                {
                  category: 'participant',
                  kind: 'party',
                  key: 'party.auditor',
                  contextRef: 'c972e527-0f1b-5bbd-a650-05566aeecf0b',
                  name: 'Auditor',
                  label: '审计员',
                },
              ],
            },
          },
          '新增审计员参与方',
        ),
      ),
    );

    expect(api.calls.persistence).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = within(await findGlossary());
    const lookup = glossary.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(lookup, { target: { value: '审计员' } });
    fireEvent.keyDown(lookup, { key: 'Enter' });
    expect(glossary.getByRole('heading', { name: '审计员' })).toBeVisible();
    closeWorkbenchDialog('业务概念词典');
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await act(async () => undefined);
    expect(api.calls.persistence).toHaveLength(2);
    expect(api.calls.persistence.at(-1)?.document).toEqual(
      createDesktopFixture(),
    );
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const reopened = within(await findGlossary());
    const query = reopened.getByRole('searchbox', { name: '搜索词典' });
    fireEvent.change(query, { target: { value: '审计员' } });
    fireEvent.keyDown(query, { key: 'Enter' });
    expect(reopened.queryByRole('heading', { name: '审计员' })).toBeNull();
    expect(reopened.getByRole('button', { name: '清空筛选' })).toBeVisible();
  });

  it('keeps the active glossary or delivery hub when the model changes', async () => {
    const api = readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const commitChange = async (name: string) => {
      await act(async () =>
        api.agentMock.commitPatch(
          commandPatch(api.agentMock.liveModel()!.document, {
            operator: 'update_model_manifest',
            input: { name },
          }),
        ),
      );
    };
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const glossary = await findGlossary();
    const search = within(glossary).getByRole('searchbox', {
      name: '搜索词典',
    });
    fireEvent.change(search, { target: { value: '采购协议' } });
    await commitChange('词典期间修改');
    expect(glossary).toBeVisible();
    expect(search).toHaveValue('采购协议');
    closeWorkbenchDialog('业务概念词典');
    const delivery = await openDeliveryFromToolbar();
    await commitChange('交付期间修改');
    expect(delivery).toBeVisible();
    expect(api.calls.persistence).toHaveLength(2);
    expect(api.calls.persistence.at(-1)?.document.manifest.name).toBe(
      '交付期间修改',
    );
  });

  it('opens command search on Cmd+K and can focus the canvas composer from it', async () => {
    readyProject();

    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();

    fireEvent.keyDown(window, { key: 'K', metaKey: true });

    expect(
      await screen.findByRole('dialog', { name: '快速命令' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /聚焦 AI 输入框/ }));

    await waitFor(() =>
      expect(
        screen.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      ).toHaveFocus(),
    );
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
  });

  it('focuses navigation search through the command and dismisses temporary panes one at a time', async () => {
    const workspaceWidth = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('@container/workspace') ? 390 : 0;
      });
    onTestFinished(() => {
      workspaceWidth.mockRestore();
    });
    readyProject(createDesktopStoryFixture());
    const { container } = render(
      <EditorScreen rootPath="/models/procurement" />,
    );
    await readyCanvas();

    expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull();
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.click(
      await screen.findByRole('option', { name: /搜索流程、步骤或字段/ }),
    );
    const search = await screen.findByRole('searchbox', {
      name: '搜索故事、角色或凭证…',
    });
    await waitFor(() => expect(search).toHaveFocus());
    fireEvent.change(search, { target: { value: '采购' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(
      screen.getByRole('button', { name: '更多工作台操作' }),
    ).toHaveFocus();

    chooseWorkbenchAction('展开流程导航');
    const closeNav = await screen.findByRole('button', {
      name: '关闭临时导航',
    });
    await waitFor(() => expect(closeNav).toHaveFocus());
    await openCompanionGraph();
    expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull();
    const closeGraph = screen.getByRole('button', { name: '关闭临时伴随图' });
    await waitFor(() => expect(closeGraph).toHaveFocus());
    expect(container.querySelector('#workbench-story')).toHaveAttribute(
      'inert',
    );
    fireEvent.click(screen.getByRole('button', { name: '关闭临时侧栏' }));
    expect(
      screen.getByRole('button', { name: '更多工作台操作' }),
    ).toHaveFocus();
    expect(container.querySelector('#workbench-story')).not.toHaveAttribute(
      'inert',
    );

    await showEngineering();
    chooseWorkbenchAction('展开流程导航');
    const rail = await screen.findByRole('navigation', { name: '故事导航' });
    const title = within(rail).getByRole('button', { name: /01 签署/ });
    act(() => title.focus());
    fireEvent.click(title);
    expect(screen.queryByRole('navigation', { name: '故事导航' })).toBeNull();
    const heading = await screen.findByRole('heading', {
      name: '采购履约流',
      level: 1,
    });
    await waitFor(() =>
      expect(
        heading
          .closest('[data-workbench-story-reading]')
          ?.contains(document.activeElement),
      ).toBe(true),
    );
  });

  it('opens the current story comments from quick commands and returns focus on close', async () => {
    readyProject(createDesktopStoryFixture());
    render(<EditorScreen rootPath="/models/procurement" />);
    await openProcurementReview();
    await screen.findByRole('heading', { name: '采购履约流', level: 1 });
    const trigger = screen.getByRole('button', { name: '打开快速命令' });
    trigger.focus();
    fireEvent.click(trigger);
    const input = await screen.findByLabelText('搜索命令或业务对象');
    fireEvent.change(input, { target: { value: '修改意见' } });
    const option = await screen.findByRole('option', { name: '修改意见' });
    await waitFor(() =>
      expect(option).toHaveAttribute('aria-disabled', 'false'),
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    const comments = await screen.findByRole('dialog', { name: '修改意见' });
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
    await waitFor(() =>
      expect(comments).toContainElement(document.activeElement as HTMLElement),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('hands the palette focus to delivery and restores the original trigger', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    const trigger = screen.getByRole('button', { name: '打开快速命令' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole('option', { name: /打开交付中心/ }),
    );
    const delivery = await screen.findByRole('dialog', { name: '交付中心' });
    expect(screen.queryByRole('dialog', { name: '快速命令' })).toBeNull();
    await waitFor(() =>
      expect(delivery).toContainElement(document.activeElement as HTMLElement),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('jumps to a business object from the command hub', async () => {
    readyProject();

    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();

    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    fireEvent.change(await screen.findByLabelText('搜索命令或业务对象'), {
      target: { value: '采购协议' },
    });
    fireEvent.click(
      within(screen.getByRole('group', { name: '业务对象' })).getByRole(
        'option',
        { name: /采购协议/ },
      ),
    );
    fireEvent.keyDown(window, { key: 'D', shiftKey: true });
    expect(
      await screen.findByRole('group', { name: '对象操作' }),
    ).toHaveTextContent('采购协议');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('finds the single glossary command by its old alias and opens the glossary and chain surfaces', async () => {
    readyProject();
    render(<EditorScreen rootPath="/models/procurement" />);
    await readyCanvas();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const palette = within(
      await screen.findByRole('dialog', { name: '快速命令' }),
    );
    const popular = palette.getAllByRole('option').slice(0, 5);
    for (const [index, title] of [
      '切换业务视角与工程视角',
      '处理下一项待确认',
      '打开概念词典',
      '打开交付中心',
      '重新检查模型',
    ].entries())
      expect(popular[index]).toHaveTextContent(title);
    expect(
      palette.queryByRole('option', {
        name: /业务旅程|打开主流程|模型检查面板/,
      }),
    ).toBeNull();
    const query = palette.getByLabelText('搜索命令或业务对象');
    fireEvent.change(query, { target: { value: '台账' } });
    expect(
      palette.getAllByRole('option', { name: /打开概念词典/ }),
    ).toHaveLength(1);
    fireEvent.keyDown(query, { key: 'Enter' });
    const glossary = await findGlossary();
    fireEvent.keyDown(glossary, { code: 'Digit1', altKey: true });
    expect(glossary).toBeVisible();
    fireEvent.keyDown(glossary, { key: '1', metaKey: true });
    expect(glossary).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.click(
      await screen.findByRole('option', { name: /打开链式联调/ }),
    );
    expect(
      await screen.findByRole('dialog', { name: '链式联调' }),
    ).toBeVisible();
  });
});
