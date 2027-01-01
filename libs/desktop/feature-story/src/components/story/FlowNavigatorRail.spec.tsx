import { chooseOption } from '@evidence/desktop-testing/select';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  createDesktopStoryFixture,
  storyFlow,
} from '@evidence/desktop-testing/story';
import {
  createDomainGraph,
  createWorkspaceSearchRecords,
  type FlowPrefixProgress,
  issuanceFacts,
  selectStoryPlans,
  type IssuanceProgram,
} from '@evidence/model-core';
import { buildStorySearchIndex } from '../../model/storySearch';
import { flowReviewPreview } from '@evidence/desktop-testing/liveDelivery';
import type { Story } from '@evidence/schema';
import { FlowNavigatorRail } from './FlowNavigatorRail';

function showFilters() {
  fireEvent.click(
    screen.getByRole('button', { name: '筛选故事', expanded: false }),
  );
}

describe('FlowNavigatorRail', () => {
  it('shows branches at their resolved parent sequences and dispatches flow, preview and step selections', () => {
    const doc = createDesktopStoryFixture();
    const main = issuanceFacts(doc)[0]!;
    const branch: IssuanceProgram = {
      ...main,
      id: 'late',
      title: '逾期交货',
      kind: 'breach_branch',
      forkedFrom: { storyId: main.id, stepId: 'step-2' },
      steps: [{ ...main.steps[2]!, activity: '赔付' }],
    };
    const onSelectFlow = vi.fn(),
      onPreviewStep = vi.fn();
    const refundFlow = flowReviewPreview().storyFlows.find(
      ({ storyId }) => storyId === branch.id,
    )!;
    const props = {
      engineering: true,
      stories: [branch, main],
      selectedStoryId: null,
      onSelectFlow,
      onPreviewStep,
      coverage: [{ ...refundFlow, steps: refundFlow.steps.slice(0, 3) }],
      flowProgress: new Map([
        [
          branch.id,
          { compiledCount: 3, totalCount: 3, modelingReadyPrefixLength: 3 },
        ],
      ]),
    };
    const { rerender } = render(<FlowNavigatorRail {...props} />);
    const root = screen.getByRole('navigation', { name: '故事导航' });
    const tree = within(root).getByRole('tree');
    const items = within(tree).getAllByRole('treeitem');
    expect(items[0]).toHaveTextContent(main.title);
    expect(items.map((item) => item.getAttribute('aria-level'))).toEqual([
      '1',
      '2',
    ]);
    expect(
      within(root).getByRole('heading', { name: '故事导航' }),
    ).toBeVisible();
    expect(root.querySelector('details, summary')).toBeNull();
    for (const name of [main.title, branch.title]) {
      const button = within(tree).getByRole('treeitem', {
        name: new RegExp(name),
      });
      expect(button.querySelector('svg')).toBeInTheDocument();
      expect(button.children.length).toBeLessThanOrEqual(3);
    }
    const branchButton = within(tree).getByRole('treeitem', {
      name: '违约 · 逾期交货 · HTTP 绑定 3/3 · 已编译 3/3',
    });
    expect(branchButton).not.toHaveTextContent('HTTP 绑定');
    expect(branchButton).toHaveAttribute(
      'title',
      expect.stringContaining('自第 2 步转入'),
    );
    expect(branchButton).not.toHaveTextContent('自第 2 步转入');
    fireEvent.click(branchButton);
    expect(onSelectFlow).toHaveBeenCalledWith('late');
    rerender(<FlowNavigatorRail {...props} selectedStoryId={branch.id} />);
    expect(screen.queryByText('流程步骤')).toBeNull();
    fireEvent.click(branchButton);
    expect(onSelectFlow).toHaveBeenLastCalledWith('late');
    rerender(<FlowNavigatorRail {...props} selectedStoryId={main.id} />);
    const parent = within(tree).getByRole('treeitem', {
      name: new RegExp(main.title),
    });
    act(() => parent.focus());
    fireEvent.keyDown(parent, { key: 'ArrowLeft' });
    fireEvent.keyUp(parent, { key: 'ArrowLeft' });
    expect(parent).toHaveAttribute('aria-expanded', 'false');
    rerender(
      <FlowNavigatorRail
        {...props}
        engineering={false}
        selectedStoryId={main.id}
      />,
    );
    expect(screen.getByRole('tree')).toBeVisible();
    rerender(<FlowNavigatorRail {...props} selectedStoryId={main.id} />);
    expect(
      screen.getByRole('treeitem', { name: new RegExp(main.title) }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /逾期交货/ })).toBeNull();
  });

  it('keeps one navigation identity and one story group in both lenses', () => {
    const document = createDesktopStoryFixture();
    const stories: Story[] = [
      {
        id: 'purchase',
        type: 'story',
        title: '采购业务',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            id: 'intro',
            title: '采购',
            steps: [{ kind: 'narrative', id: 'intro', text: '采购业务' }],
          },
        ],
      },
    ];
    const common = {
      stories: issuanceFacts(document),
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
      sources: {
        plans: selectStoryPlans({ ...document, stories }),
        open: vi.fn(() => true),
      },
    };
    const { rerender } = render(<FlowNavigatorRail {...common} />);
    expect(screen.getByRole('heading', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('search', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('region', { name: '故事' })).toBeVisible();
    rerender(<FlowNavigatorRail {...common} engineering />);
    expect(screen.getByRole('heading', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('region', { name: '故事' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '流程导航' })).toBeNull();
  });

  it('keeps keyboard navigation and groups cross-contract branches under their own context', async () => {
    const [main] = issuanceFacts(createDesktopStoryFixture());
    const branch = (
      id: string,
      parent: IssuanceProgram,
      rule?: string,
    ): IssuanceProgram => ({
      ...main!,
      id,
      title: id,
      kind: 'breach_branch',
      forkedFrom: {
        storyId: parent.id,
        stepId: parent.steps[0]!.id,
        triggerRuleRef: rule,
      },
      steps: [{ ...main!.steps[0]!, activity: `办理${id}`, workObjectRef: id }],
    });
    const late = branch('逾期', main!);
    const refund = branch('退款', late, 'rule.refund');
    const retry = branch('重试', late, 'rule.retry');
    const escalation = {
      ...branch('仲裁', refund),
      primaryContextRef: 'other-contract',
    };
    const last = branch('归档', escalation);
    const orphan = branch('待修草稿', { ...main!, id: 'missing' });
    const onSelectFlow = vi.fn();
    const onOpenSearchResult = vi.fn();
    const retryTrace = storyFlow(retry.id);
    const searchIndex = buildStorySearchIndex({
      records: createWorkspaceSearchRecords(
        createDomainGraph(createDesktopStoryFixture()),
        [
          {
            ...retryTrace,
            kind: 'breach_branch',
            flowTitle: retry.title,
            steps: [
              { ...retryTrace.steps[0]!, activity: retry.steps[0]!.activity },
            ],
          },
        ],
      ),
      progress: new Map(),
      diagnostics: new Map(),
      inbox: [],
      contexts: new Map(),
    });
    render(
      <FlowNavigatorRail
        engineering
        searchIndex={searchIndex}
        onOpenSearchResult={onOpenSearchResult}
        stories={[last, retry, main!, late, refund, escalation, orphan]}
        terminalWorkObjectRefs={new Set(['仲裁'])}
        selectedStoryId={orphan.id}
        onSelectFlow={onSelectFlow}
        onPreviewStep={vi.fn()}
      />,
    );
    const tree = screen.getByRole('tree');
    expect(
      within(tree)
        .getAllByRole('treeitem')
        .map((row) => row.getAttribute('aria-level')),
    ).toEqual(['1', '2', '2', '2', '2', '1']);
    expect(screen.queryByRole('treeitem', { name: /仲裁/ })).toBeNull();
    const other = screen.getByRole('button', { name: /other-contract/ });
    fireEvent.click(other);
    const terminal = screen.getByRole('treeitem', { name: /终局 · 仲裁/ });
    expect(terminal).toHaveAttribute('aria-level', '1');
    expect(terminal).toHaveAttribute(
      'title',
      expect.stringContaining('L3 · 跨合同'),
    );
    expect(
      within(tree).getByRole('treeitem', { name: /归档/ }),
    ).toHaveAttribute('title', expect.stringContaining('接续《仲裁》'));
    const draftRow = within(tree).getByRole('treeitem', { name: /待修草稿/ });
    expect(draftRow).toHaveAttribute(
      'title',
      expect.stringContaining('dangling_parent'),
    );
    fireEvent.click(screen.getByRole('button', { name: '折叠全部' }));
    expect(other).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /待修草稿/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开全部' }));
    expect(other).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(other);
    const currentTree = screen.getByRole('tree');
    const root = within(currentTree).getByRole('treeitem', {
      name: /采购履约流/,
    });
    const press = (element: HTMLElement, key: string) => {
      fireEvent.keyDown(element, { key });
      fireEvent.keyUp(element, { key });
    };
    act(() => root.focus());
    press(root, 'ArrowLeft');
    expect(root).toHaveAttribute('aria-expanded', 'false');
    expect(
      within(currentTree).queryByRole('treeitem', { name: /退款/ }),
    ).toBeNull();
    press(root, 'ArrowRight');
    expect(root).toHaveAttribute('aria-expanded', 'true');
    press(root, 'ArrowDown');
    const firstBranch = within(currentTree).getByRole('treeitem', {
      name: /违约 · 逾期/,
    });
    await waitFor(() => expect(firstBranch).toHaveFocus());
    fireEvent.click(firstBranch);
    expect(onSelectFlow).toHaveBeenLastCalledWith(late.id);

    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: '办理重试' } });
    expect(screen.queryByRole('treeitem')).toBeNull();
    expect(screen.getByRole('button', { name: /办理重试/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: '折叠全部' })).toBeNull();
    showFilters();
    chooseOption(screen.getByRole('combobox', { name: '故事范围' }), '违约');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onOpenSearchResult).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: {
          kind: 'flow',
          location: { flowId: retry.id, stepKey: retryTrace.steps[0]!.ref },
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(
      screen.getByRole('button', { name: /other-contract/ }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.getByRole('treeitem', { name: /违约 · 重试/ }),
    ).toHaveAttribute('title', expect.stringContaining('rule.retry'));
  });

  it('filters unready short stories by route coverage or frontier without leaking a ready parent', () => {
    const main = issuanceFacts(createDesktopStoryFixture())[0]!;
    const preContract = {
      ...main,
      id: 'pre',
      title: '前期故事',
      primaryContextRef: 'pre-context',
    };
    const fragment = {
      ...main,
      id: 'fragment',
      title: '支撑故事',
      inputs: [{ id: 'input', entityRef: main.steps[0]!.workObjectRef }],
    };
    const branch: IssuanceProgram = {
      ...main,
      id: 'late',
      title: '违约故事',
      kind: 'breach_branch',
      forkedFrom: { storyId: main.id, stepId: main.steps[1]!.id },
    };
    const bound = flowReviewPreview().storyFlows[0]!;
    const progress = new Map<string, FlowPrefixProgress>([
      [
        fragment.id,
        {
          compiledCount: 0,
          totalCount: 1,
          frontierStepSequence: 1,
          modelingReadyPrefixLength: 0,
        },
      ],
      [main.id, { compiledCount: 0, totalCount: 1 }],
    ]);
    const coverage = [main, preContract, fragment, branch].map((story) => ({
      ...bound,
      storyId: story.id,
      steps: [
        {
          ...bound.steps[0]!,
          ref: storyFlow(story.id).steps[0]!.ref,
          origin: 'local' as const,
          routeId: story === branch ? null : 'bound-route',
        },
      ],
    }));
    const searchIndex = buildStorySearchIndex({
      records: createWorkspaceSearchRecords(
        createDomainGraph(createDesktopStoryFixture()),
        [main, preContract, fragment, branch].map((story) => {
          const trace = storyFlow(story.id);
          return {
            ...trace,
            kind: story.kind,
            flowTitle: story.title,
            steps: trace.steps.slice(0, 1),
          };
        }),
      ),
      progress,
      analysis: { ...flowReviewPreview(), storyFlows: coverage },
      diagnostics: new Map(),
      inbox: [],
      contexts: new Map(),
    });
    render(
      <FlowNavigatorRail
        engineering
        stories={[main, preContract, fragment, branch]}
        searchIndex={searchIndex}
        coverage={coverage}
        flowProgress={progress}
        contextKinds={new Map([['pre-context', 'pre_contract']])}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /pre-context/ }));
    expect(
      screen.getByRole('treeitem', { name: /签约前 · 前期故事/ }),
    ).toBeVisible();
    expect(
      screen.getByRole('treeitem', {
        name: '主线 · 采购履约流 · HTTP 绑定 1/1 · 编译未核对',
      }),
    ).toHaveAttribute(
      'title',
      expect.stringContaining('HTTP 绑定 1/1 · 编译未核对'),
    );
    expect(
      screen.getByRole('treeitem', {
        name: '片段 · 支撑故事 · HTTP 绑定 1/1 · 已编译 0/1',
      }),
    ).toHaveAttribute(
      'title',
      expect.stringContaining('HTTP 绑定 1/1 · 已编译 0/1'),
    );
    showFilters();
    expect(screen.getByRole('searchbox')).toBeVisible();
    const unready = screen.getByRole('button', { name: '仅未就绪' });
    fireEvent.click(unready);
    expect(unready).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('treeitem')).toBeNull();
    expect(
      within(screen.getByRole('region', { name: '支撑故事' })).getByRole(
        'button',
        { name: /验收前沿缺口/ },
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: '违约故事' })).getByRole(
        'button',
        { name: /缺少验收路由/ },
      ),
    ).toBeVisible();
    chooseOption(screen.getByRole('combobox', { name: '故事范围' }), '违约');
    expect(screen.queryByRole('region', { name: '支撑故事' })).toBeNull();
    expect(screen.getByRole('region', { name: '违约故事' })).toBeVisible();
  });

  it('keeps engineering filters local while preserving a shared search across lenses', () => {
    const doc = createDesktopStoryFixture();
    const item = doc.entities.find(({ key }) => key === 'thing.inventory')!;
    const stories: Story[] = [
      {
        type: 'story',
        id: 'purchase',
        title: '采购说明',
        inputs: {},
        provenance: 'simulation',
        scenes: [
          {
            id: 'intent',
            title: '意向',
            steps: [{ kind: 'narrative', id: 'intro', text: '计划采购' }],
          },
        ],
      },
      {
        type: 'story',
        id: 'catalog',
        rootEntityRef: item.id,
        title: '采购目录',
        inputs: {},
        scenes: [
          {
            id: 'main',
            title: '采购目录',
            steps: [
              {
                kind: 'operation',
                id: 'lookup',
                operation: { action: 'read', cardinality: 'many' },
                actorRef: 'staff',
                objectRef: item.id,
                activity: '查阅目录',
                scope: 'public',
              },
            ],
          },
        ],
      },
    ];
    const plans = selectStoryPlans({ ...doc, stories });
    const props = {
      sources: {
        plans,
        open: vi.fn(),
      },
      stories: issuanceFacts(doc),
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
    };
    const rail = (engineering: boolean) => (
      <FlowNavigatorRail
        {...props}
        engineering={engineering}
        searchIndex={buildStorySearchIndex({
          engineering,
          sources: plans,
          records: createWorkspaceSearchRecords(createDomainGraph(doc), [
            storyFlow(),
          ]),
          progress: new Map(),
          diagnostics: new Map(),
          inbox: [],
          contexts: new Map(),
        })}
      />
    );
    const { rerender } = render(rail(true));
    showFilters();
    const type = () => screen.getByRole('combobox', { name: '故事范围' });
    const input = () => screen.getByRole('searchbox');
    const enter = (value: string) =>
      fireEvent.change(input(), { target: { value } });
    const unready = () => screen.getByRole('button', { name: '仅未就绪' });
    enter('采购');
    expect(screen.getByRole('button', { name: /采购说明/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /采购目录/ })).toBeVisible();
    chooseOption(type(), '违约');
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的故事');
    fireEvent.click(unready());
    rerender(rail(false));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(input()).toHaveValue('采购');
    expect(screen.getByRole('button', { name: /采购目录/ })).toBeVisible();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(input()).toHaveValue('');
    expect(screen.getByRole('region', { name: '故事' })).toBeVisible();
    rerender(rail(true));
    expect(type()).toHaveTextContent('违约');
    expect(unready()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(input()).toHaveFocus();
    expect(type()).toHaveTextContent('全部故事');
    expect(screen.getByRole('button', { name: '采购目录' })).toBeVisible();
    expect(screen.getByRole('button', { name: '采购说明' })).toBeVisible();
  });

  it('places the active steps directly after their story and locates by step key', () => {
    const doc = createDesktopStoryFixture();
    const main = issuanceFacts(doc)[0]!;
    const sibling = { ...main, id: 'another', title: '后续业务故事' };
    const trace = storyFlow(main.id);
    const onLocate = vi.fn();
    render(
      <FlowNavigatorRail
        engineering
        stories={[main, sibling]}
        searchIndex={buildStorySearchIndex({
          records: createWorkspaceSearchRecords(createDomainGraph(doc), [
            trace,
          ]),
          progress: new Map(),
          diagnostics: new Map(),
          inbox: [],
          contexts: new Map(),
        })}
        selectedStoryId={main.id}
        activeStep={trace.steps[0]!.sequence}
        onSelectFlow={vi.fn()}
        onLocate={onLocate}
        onPreviewStep={vi.fn()}
      />,
    );
    const selected = screen.getByRole('treeitem', {
      selected: true,
      name: new RegExp(main.title),
    });
    const steps = screen.getByRole('region', { name: '当前流程步骤' });
    expect(selected.nextElementSibling).toBe(steps);
    const [first, second] = within(steps).getAllByRole('button');
    expect(first).toHaveAttribute('aria-current', 'step');
    expect(first).toHaveTextContent(trace.steps[0]!.entityLabel);
    fireEvent.click(second!);
    expect(onLocate).toHaveBeenCalledWith({
      flowId: main.id,
      stepKey: trace.steps[1]!.ref,
      source: 'tree',
    });
  });

  it('keeps repeated story instances in their own act in the shared navigator', () => {
    const story = storyFlow();
    const flow = {
      ...story,
      flowId: 'repeated-story',
      flowTitle: '两期结算',
      composed: true as const,
      steps: ['august', 'september'].map((month, index) => ({
        ...story.steps[0]!,
        sequence: index + 1,
        prerequisiteAlias: month,
        ref: `checkout/${month}#sign`,
      })),
    };
    const onLocate = vi.fn();
    render(
      <FlowNavigatorRail
        engineering
        stories={[]}
        composedFlows={[flow]}
        searchIndex={buildStorySearchIndex({
          records: createWorkspaceSearchRecords(
            createDomainGraph(createDesktopStoryFixture()),
            [flow],
          ),
          progress: new Map(),
          diagnostics: new Map(),
          inbox: [],
          contexts: new Map(),
        })}
        selectedStoryId={flow.flowId}
        activeStep={2}
        onSelectFlow={vi.fn()}
        onLocate={onLocate}
        onPreviewStep={vi.fn()}
      />,
    );
    const steps = within(screen.getByRole('region', { name: '当前流程步骤' }));
    fireEvent.click(steps.getByRole('button', { current: 'step' }));
    expect(onLocate).toHaveBeenLastCalledWith({
      flowId: flow.flowId,
      stepKey: 'checkout/september#sign',
      source: 'tree',
    });
    fireEvent.click(screen.getByRole('button', { name: /august/ }));
    expect(onLocate).toHaveBeenLastCalledWith({
      flowId: flow.flowId,
      stepKey: 'checkout/august#sign',
      source: 'act',
    });
  });

  it('opens the thirtieth match by its qualified story step key', () => {
    const story = storyFlow();
    const flow = {
      ...story,
      flowId: 'repeated-story',
      flowTitle: '多幕故事',
      composed: true as const,
      steps: Array.from({ length: 32 }, (_, index) => ({
        ...story.steps[0]!,
        sequence: index + 1,
        ref: 'checkout/act-' + (index + 1) + '#sign',
        entityLabel: '同名凭证',
      })),
    };
    const onOpenSearchResult = vi.fn();
    render(
      <FlowNavigatorRail
        engineering
        stories={[]}
        composedFlows={[flow]}
        searchIndex={buildStorySearchIndex({
          records: createWorkspaceSearchRecords(
            createDomainGraph(createDesktopStoryFixture()),
            [flow],
          ),
          progress: new Map(),
          diagnostics: new Map(),
          inbox: [],
          contexts: new Map(),
        })}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onOpenSearchResult={onOpenSearchResult}
        onPreviewStep={vi.fn()}
      />,
    );
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: '同名凭证' } });
    const matches = screen.getByRole('group', { name: '故事搜索结果' });
    const rows = within(matches).getAllByRole('button');
    expect(input).toHaveAttribute('aria-controls', matches.id);
    expect(input).toHaveAttribute('aria-activedescendant', rows[0]!.id);
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true });
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(input).toHaveValue('同名凭证');
    expect(input).toHaveAttribute('aria-activedescendant', rows[0]!.id);
    expect(onOpenSearchResult).not.toHaveBeenCalled();
    fireEvent.click(rows[1]!);
    expect(input).toHaveAttribute('aria-activedescendant', rows[1]!.id);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    for (let index = 0; index < 29; index++)
      fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenSearchResult).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: {
          kind: 'flow',
          location: { flowId: flow.flowId, stepKey: 'checkout/act-30#sign' },
        },
      }),
    );
  });

  function sourceNavigationFixture() {
    const doc = createDesktopStoryFixture();
    const graph = issuanceFacts(doc)[0]!;
    const customer = doc.entities.find(
      ({ key }) => key === 'participant.buyer',
    )!;
    const catalog = doc.entities.find(({ key }) => key === 'context.catalog')!;
    if (catalog.category !== 'context') throw Error('Expected catalog');
    catalog.rootRefs!.push(customer.id);
    const stories: Story[] = [
      {
        id: 'sale',
        type: 'story',
        title: '销售',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            id: 'confirm',
            title: '确认购买',
            steps: [
              { id: 'intent', kind: 'narrative', text: '顾客决定下单' },
              {
                id: 'place',
                kind: 'reference',
                storyRef: graph.id,
                bindings: {},
              },
            ],
          },
          {
            id: 'after',
            title: '后续回访',
            steps: [{ id: 'finish', kind: 'narrative', text: '顾客很满意' }],
          },
        ],
      },
      {
        type: 'story',
        id: 'customer',
        title: '顾客档案',
        rootEntityRef: customer.id,
        inputs: {},
        scenes: [
          {
            id: 'main',
            title: '顾客档案',
            steps: [
              {
                kind: 'operation',
                operation: { action: 'read', cardinality: 'many' },
                id: 'find',
                actorRef: 'staff',
                activity: '查询顾客',
                objectRef: customer.id,
                scope: 'authorized',
              },
            ],
          },
        ],
      },
      {
        type: 'story',
        id: graph.id,
        title: graph.title,
        contextRef: graph.primaryContextRef,
        inputs: {},
        scenes: [
          {
            id: 'main',
            title: graph.title,
            steps: [
              {
                kind: 'operation',
                operation: { action: 'create' },
                id: 'sign',
                actorRef: graph.steps[0]!.actorRef,
                activity: '下单',
                objectRef: graph.steps[0]!.workObjectRef,
              },
              {
                kind: 'operation',
                operation: { action: 'create' },
                id: 'confirm',
                actorRef: graph.steps[2]!.actorRef,
                activity: '确认订单',
                objectRef: graph.steps[2]!.workObjectRef,
              },
            ],
          },
        ],
      },
    ];
    return { graph, plans: selectStoryPlans({ ...doc, stories }), catalog };
  }

  it('expands calls in reading order with exact narrative and operation targets in both lenses', () => {
    const { graph, plans } = sourceNavigationFixture();
    const open = vi.fn(() => true);
    const sources = {
      plans,
      current: plans[0]!.source,
      sectionId: 'after',
      open,
    };
    const props = {
      stories: [graph],
      sources,
      composedFlows: [{ ...storyFlow(), composed: true as const }],
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
    };
    const { rerender } = render(<FlowNavigatorRail {...props} />);
    const rail = within(screen.getByRole('navigation', { name: '故事导航' }));
    const sections = within(rail.getByRole('list', { name: '故事步骤' }));
    expect(
      sections.getAllByRole('button').map((button) => button.textContent),
    ).toEqual(['01顾客决定下单', '02下单', '03确认订单', '04顾客很满意']);
    expect(
      sections.getByRole('button', { current: 'step' }),
    ).toHaveAccessibleName('04 顾客很满意');
    const first = sections.getByRole('button', { name: '01 顾客决定下单' });
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const operation = sections.getByRole('button', { name: '02 下单' });
    expect(operation).toHaveFocus();
    fireEvent.click(operation);
    expect(open).toHaveBeenLastCalledWith('sale', 'confirm', 'place#sign');
    fireEvent.click(rail.getByRole('button', { name: '顾客档案' }));
    expect(open).toHaveBeenLastCalledWith('customer');
    rerender(<FlowNavigatorRail {...props} engineering />);
    fireEvent.click(rail.getByRole('button', { name: '04 顾客很满意' }));
    expect(open).toHaveBeenLastCalledWith('sale', 'after', 'finish');
    rerender(<FlowNavigatorRail {...props} engineering />);
    expect(rail.getAllByText(graph.title)).toHaveLength(1);
    fireEvent.click(rail.getByRole('button', { name: graph.title }));
    expect(open).toHaveBeenLastCalledWith(graph.id);
    expect(props.onSelectFlow).not.toHaveBeenCalled();
    expect(rail.queryByRole('treeitem')).toBeNull();
  });

  it('does not expose generated helpers or their projections as separate stories', () => {
    const { graph, plans } = sourceNavigationFixture();
    const open = vi.fn(() => true);
    render(
      <FlowNavigatorRail
        engineering
        stories={[]}
        sources={{
          plans: plans.filter(({ storyId }) => storyId !== graph.id),
          current: plans[0]!.source,
          open,
        }}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    expect(screen.queryByText(graph.title)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '03 确认订单' }));
    expect(open).toHaveBeenCalledWith('sale', 'confirm', 'place#confirm');
  });

  it('selects canonical operation steps once and reopens the destination after collapsing all', () => {
    const { graph, plans } = sourceNavigationFixture();
    const customer = plans[1]!.source;
    const purchase = plans[2]!.source;
    const open = vi.fn(() => true);
    const props = {
      engineering: true,
      stories: [graph],
      selectedStoryId: graph.id,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
      activeStep: 1,
      searchIndex: buildStorySearchIndex({
        sources: plans,
        engineering: true,
        records: createWorkspaceSearchRecords(
          createDomainGraph(createDesktopStoryFixture()),
          [storyFlow(graph.id)],
        ),
        progress: new Map(),
        diagnostics: new Map(),
        inbox: [],
        contexts: new Map(),
      }),
    };
    const { rerender } = render(
      <FlowNavigatorRail
        {...props}
        sources={{ plans, open, current: customer }}
      />,
    );
    const rail = within(screen.getByRole('navigation', { name: '故事导航' }));
    const customerRow = rail.getByRole('button', {
      name: customer.title,
      expanded: true,
      current: 'page',
    });
    const purchaseRow = rail.getByRole('button', {
      name: purchase.title,
      expanded: false,
    });
    fireEvent.click(rail.getByRole('button', { name: '01 查询顾客' }));
    expect(open).toHaveBeenCalledWith(customer.id, undefined, 'customer#find');
    rerender(
      <FlowNavigatorRail
        {...props}
        sources={{ plans, open, current: customer, stepRef: 'customer#find' }}
      />,
    );
    expect(customerRow).not.toHaveAttribute('aria-current');
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '01 查询顾客',
    );
    expect(rail.queryByRole('region', { name: '当前流程步骤' })).toBeNull();
    fireEvent.click(rail.getByRole('button', { name: '折叠全部' }));
    expect(customerRow).toHaveAttribute('aria-expanded', 'false');
    expect(rail.queryByRole('list', { name: '故事步骤' })).toBeNull();
    fireEvent.click(purchaseRow);
    expect(open).toHaveBeenLastCalledWith(purchase.id);
    const sources = { plans, open, current: purchase };
    rerender(<FlowNavigatorRail {...props} sources={sources} />);
    expect(purchaseRow).toHaveAttribute('aria-expanded', 'true');
    const stepRef = `${purchase.id}#confirm`;
    fireEvent.click(rail.getByRole('button', { name: '02 确认订单' }));
    expect(open).toHaveBeenLastCalledWith(purchase.id, undefined, stepRef);
    rerender(
      <FlowNavigatorRail {...props} sources={{ ...sources, stepRef }} />,
    );
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '02 确认订单',
    );
    fireEvent.click(purchaseRow);
    expect(purchaseRow).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(purchaseRow);
    expect(purchaseRow).toHaveAttribute('aria-expanded', 'true');
    expect(open).toHaveBeenCalledTimes(3);
    expect(props.onSelectFlow).not.toHaveBeenCalled();
    fireEvent.click(rail.getByRole('button', { name: '展开全部' }));
    expect(rail.getAllByRole('list', { name: '故事步骤' })).toHaveLength(3);
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '02 确认订单',
    );
    rerender(
      <FlowNavigatorRail {...props} sources={{ ...sources, stepRef }} />,
    );
    fireEvent.click(
      within(purchaseRow.closest('li')!).getByRole('button', {
        name: '01 下单',
      }),
    );
    expect(open).toHaveBeenLastCalledWith(
      purchase.id,
      undefined,
      `${purchase.id}#sign`,
    );
    rerender(
      <FlowNavigatorRail
        {...props}
        engineering={false}
        sources={{ ...sources, stepRef }}
      />,
    );
    expect(screen.getByText(purchase.title)).toBeVisible();
    expect(
      screen.getByRole('button', { current: 'step' }),
    ).toHaveAccessibleName('02 确认订单');
  });

  it('preserves manual groups across lenses', () => {
    const { graph, plans, catalog } = sourceNavigationFixture();
    const rail = (engineering: boolean) => (
      <FlowNavigatorRail
        engineering={engineering}
        sources={{
          plans,
          open: vi.fn(),
          current: plans[0]!.source,
          sectionId: 'after',
        }}
        stories={[graph]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
        contextKinds={new Map([[catalog.id, 'domain']])}
        onOpenDomain={vi.fn()}
      />
    );
    const { rerender } = render(rail(false));
    rerender(rail(true));
    const support = screen.getByRole('button', {
      name: '支撑域 1',
      expanded: false,
    });
    fireEvent.click(support);
    fireEvent.click(screen.getByRole('button', { name: '销售' }));
    rerender(rail(false));
    expect(
      screen.getByRole('button', { name: '销售', expanded: false }),
    ).toBeVisible();
    expect(screen.getByText('顾客档案')).toBeVisible();
    expect(screen.getByText(graph.title)).toBeVisible();
    rerender(rail(true));
    expect(
      screen.getByRole('button', { name: '支撑域 1', expanded: true }),
    ).toBeVisible();
  });

  it('keeps composed flows without source rows and derived previews reachable beside stories', () => {
    const select = vi.fn();
    const composed = {
      ...storyFlow('independent'),
      composed: true as const,
      flowTitle: '独立故事',
    };
    const derived = {
      ...storyFlow('derived'),
      source: 'structural' as const,
      flowTitle: '结构推导',
    };
    render(
      <FlowNavigatorRail
        engineering
        stories={[]}
        composedFlows={[composed]}
        structuralFlows={[derived]}
        selectedStoryId={null}
        onSelectFlow={select}
        onPreviewStep={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /独立故事/, pressed: false }),
    );
    expect(select).toHaveBeenLastCalledWith('independent');
    fireEvent.click(screen.getByRole('button', { name: '结构推导' }));
    expect(select).toHaveBeenLastCalledWith('derived');
  });

  it('navigates from a narrative match and clears the search only after opening', () => {
    const doc = createDesktopStoryFixture();
    doc.stories = [
      {
        id: 'sale',
        type: 'story',
        title: '销售',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            id: 'after',
            title: '回访',
            steps: [{ id: 'visit', kind: 'narrative', text: '客户满意' }],
          },
        ],
      },
    ];
    const plans = selectStoryPlans(doc);
    const index = buildStorySearchIndex({
      sources: plans,
      engineering: false,
      records: createWorkspaceSearchRecords(createDomainGraph(doc), []),
      progress: new Map(),
      diagnostics: new Map(),
      inbox: [],
      contexts: new Map(),
    });
    const onOpenSearchResult = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    render(
      <FlowNavigatorRail
        stories={[]}
        sources={{
          plans,
          open: vi.fn(),
        }}
        selectedStoryId={null}
        searchIndex={index}
        onOpenSearchResult={onOpenSearchResult}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: '满意' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('满意');
    expect(onOpenSearchResult).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: {
          kind: 'source',
          id: 'sale',
          sectionId: 'after',
          stepRef: 'visit',
        },
      }),
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('');
  });

  it('uses business search semantics and keeps engineering search semantics', () => {
    const props = {
      stories: [],
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
    };
    const { rerender } = render(<FlowNavigatorRail {...props} />);
    expect(
      screen.getByRole('searchbox', { name: '搜索故事、角色或凭证…' }),
    ).toBeVisible();
    expect(screen.queryByRole('combobox', { name: '故事范围' })).toBeNull();
    rerender(<FlowNavigatorRail {...props} engineering />);
    expect(
      screen.getByRole('searchbox', { name: '搜索故事、角色、字段或金额…' }),
    ).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
    showFilters();
    expect(screen.getByRole('combobox', { name: '故事范围' })).toBeVisible();
  });

  it('reveals steps vertically without moving the rail inline for a long step label', () => {
    const doc = createDesktopStoryFixture();
    const story = issuanceFacts(doc)[0]!;
    const flow = storyFlow(story.id);
    const label = 'receipt'.repeat(70);
    const trace = {
      ...flow,
      steps: flow.steps.map((step) =>
        step.sequence === 2 ? { ...step, entityLabel: label } : step,
      ),
    };
    const props = {
      engineering: true,
      stories: [story],
      selectedStoryId: story.id,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
      searchIndex: buildStorySearchIndex({
        records: createWorkspaceSearchRecords(createDomainGraph(doc), [trace]),
        progress: new Map(),
        diagnostics: new Map(),
        inbox: [],
        contexts: new Map(),
      }),
    };
    const { rerender } = render(
      <FlowNavigatorRail {...props} activeStep={1} />,
    );
    const steps = screen.getByRole('region', { name: '当前流程步骤' });
    const longStep = within(steps).getByRole('button', {
      name: new RegExp(label),
    });
    const scrollport = steps.closest<HTMLElement>(
      '[data-navigator-scrollport]',
    )!;
    const rowBounds = new DOMRect(40, 140, 600, 24);
    vi.spyOn(longStep, 'getClientRects').mockReturnValue([
      rowBounds,
    ] as unknown as DOMRectList);
    vi.spyOn(longStep, 'getBoundingClientRect').mockReturnValue(rowBounds);
    vi.spyOn(scrollport, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 240, 120),
    );
    rerender(<FlowNavigatorRail {...props} activeStep={2} />);
    expect(longStep).toHaveAttribute('aria-current', 'step');
    expect(scrollport.scrollTop).toBe(44);
    expect(scrollport.scrollLeft).toBe(0);
  });

  it('keeps inbox disclosure and discussion actions across lenses even with no decisions', () => {
    const onList = vi.fn();
    const onDiscuss = vi.fn();
    const rail = (engineering: boolean) => (
      <FlowNavigatorRail
        engineering={engineering}
        stories={[]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
        onSelectTriageItem={vi.fn()}
        triageControls={{
          filter: 'all',
          onFilter: vi.fn(),
          onList,
          onDiscuss: vi.fn(),
        }}
        discussions={{
          pending: [
            {
              id: 'q',
              fingerprint: 'v1',
              title: '何时交付',
              question: '何时交付？',
              answers: [],
              entityLabel: '交付',
            },
          ],
          later: [],
          answered: [],
          onDiscuss,
          onLater: vi.fn(),
          onLocate: vi.fn(),
        }}
      />
    );
    const { rerender } = render(rail(false));
    const inbox = within(screen.getByRole('region', { name: '收件箱' }));
    const decisions = inbox.getByRole('button', {
      name: '待确认 0',
      expanded: false,
    });
    const questions = inbox.getByRole('button', {
      name: '待讨论 1',
      expanded: false,
    });
    fireEvent.click(questions);
    rerender(rail(true));
    expect(questions).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(
      inbox.getByRole('button', { name: '回答 何时交付 · 交付' }),
    );
    expect(onDiscuss).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'q' }),
    );
    expect(inbox.queryByLabelText('讨论状态')).toBeNull();
    fireEvent.click(decisions);
    expect(inbox.getByText('暂无待确认项')).toBeVisible();
    rerender(rail(false));
    fireEvent.click(screen.getByRole('button', { name: '折叠全部' }));
    expect(questions).toHaveAttribute('aria-expanded', 'false');
    expect(decisions).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '展开全部' }));
    expect(inbox.getByText('何时交付？')).toBeVisible();
    fireEvent.click(inbox.getByRole('button', { name: '完整清单' }));
    expect(onList).toHaveBeenCalledOnce();
  });

  it('keeps an empty inbox actionable without offering empty discussion filters', () => {
    const onAskStep = vi.fn();
    const story = issuanceFacts(createDesktopStoryFixture())[0]!;
    render(
      <FlowNavigatorRail
        stories={[story]}
        selectedStoryId={story.id}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
        onSelectTriageItem={vi.fn()}
        onAskStep={onAskStep}
        discussions={{
          pending: [],
          later: [],
          answered: [],
          onDiscuss: vi.fn(),
          onLater: vi.fn(),
          onLocate: vi.fn(),
        }}
      />,
    );
    const inbox = within(screen.getByRole('region', { name: '收件箱' }));
    fireEvent.click(inbox.getByRole('button', { name: '待讨论 0' }));
    expect(inbox.getByText('暂无待讨论问题')).toBeVisible();
    expect(inbox.queryByLabelText('讨论状态')).toBeNull();
    fireEvent.click(inbox.getByRole('button', { name: '待确认 0' }));
    fireEvent.click(
      inbox.getByRole('button', { name: '向 AI 提出本步骤疑问' }),
    );
    expect(onAskStep).toHaveBeenCalledOnce();
  });

  it('distinguishes a range with no matches from a project without stories while the index loads', () => {
    render(
      <FlowNavigatorRail
        engineering
        detailsLoading
        stories={[issuanceFacts(createDesktopStoryFixture())[0]!]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    showFilters();
    chooseOption(screen.getByRole('combobox', { name: '故事范围' }), '违约');
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的故事');
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: '付款' },
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      '正在更新字段与路由索引',
    );
    expect(screen.queryByText(/暂无故事|没有匹配的故事/)).toBeNull();
  });

  it('keeps deferred questions reachable at zero pending and returns to the live list when one resumes', () => {
    const question = {
      id: 'deadline',
      fingerprint: 'delivery',
      title: '交付期限',
      question: '何时交付？',
      answers: [],
      entityLabel: '交付请求',
    };
    const onLater = vi.fn();
    const rail = (deferred: boolean) => (
      <FlowNavigatorRail
        stories={[]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
        discussions={{
          pending: deferred ? [] : [question],
          later: deferred ? [question] : [],
          answered: [],
          onDiscuss: vi.fn(),
          onLater,
          onLocate: vi.fn(),
        }}
      />
    );
    const { rerender } = render(rail(false));
    const heading = screen.getByRole('button', { name: '待讨论 1' });
    fireEvent.click(heading);
    fireEvent.click(screen.getByRole('button', { name: /^稍后讨论 交付期限/ }));
    expect(onLater).toHaveBeenCalledWith(question);
    rerender(rail(true));
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleName('待讨论 0');
    fireEvent.click(screen.getByText('稍后讨论 1'));
    expect(screen.getByRole('button', { name: /^继续回答/ })).toBeVisible();
    rerender(rail(false));
    expect(
      screen.getByRole('button', { name: /^回答 交付期限/ }),
    ).toBeVisible();
    expect(screen.queryByLabelText('讨论状态')).toBeNull();
  });

  it('has an empty state without stories', () => {
    render(
      <FlowNavigatorRail
        stories={[]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    expect(screen.getByText('暂无故事')).toBeVisible();
  });
});
