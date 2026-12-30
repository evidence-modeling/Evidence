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
} from '@evidence/model-core';
import { buildStorySearchIndex } from '../../model/storySearch';
import { flowReviewPreview } from '@evidence/desktop-testing/liveDelivery';
import type { DomainStoryAST, StorySet } from '@evidence/schema';
import { FlowNavigatorRail } from './FlowNavigatorRail';

function expandGroup(name = '履约故事') {
  const button = screen.getByRole('button', {
    name: new RegExp(`^${name} \\d+$`),
  });
  if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  return button;
}
function showFilters() {
  fireEvent.click(
    screen.getByRole('button', { name: '筛选故事', expanded: false }),
  );
}

describe('FlowNavigatorRail', () => {
  it('shows branches at their resolved parent sequences and dispatches flow, preview and step selections', () => {
    const doc = createDesktopStoryFixture();
    const main = doc.stories[0]!;
    const branch: DomainStoryAST = {
      ...main,
      id: 'late',
      title: '逾期交货',
      kind: 'breach_branch',
      forkedFrom: { storyId: main.id, stepId: 'step-2' },
      steps: [{ ...main.steps[2]!, activity: '赔付' }],
    };
    doc.stories = [branch, main];
    const onSelectFlow = vi.fn(),
      onPreviewStep = vi.fn();
    const refundFlow = flowReviewPreview().storyFlows.find(
      ({ storyId }) => storyId === branch.id,
    )!;
    const props = {
      engineering: true,
      stories: doc.stories,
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
    const root = screen.getByRole('complementary', { name: '业务流' });
    expect(within(root).queryByRole('tree')).toBeNull();
    expandGroup();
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
    expect(screen.queryByRole('tree')).toBeNull();
    rerender(<FlowNavigatorRail {...props} selectedStoryId={main.id} />);
    expect(
      screen.getByRole('treeitem', { name: new RegExp(main.title) }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /逾期交货/ })).toBeNull();
  });

  it('keeps one navigation identity while exposing engineering-only story groups', () => {
    const document = createDesktopStoryFixture();
    const set = {
      businessStories: [
        {
          id: 'business',
          type: 'business_story' as const,
          title: '采购业务',
          provenance: 'record' as const,
          inputs: {},
          scenes: [],
        },
      ],
      domainStories: [],
      fulfillmentStories: [],
    } satisfies StorySet;
    const common = {
      stories: document.stories,
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
      sources: { set, open: vi.fn(() => true) },
    };
    const { rerender } = render(<FlowNavigatorRail {...common} />);
    expect(screen.getByRole('heading', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('search', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('region', { name: '业务故事导航' })).toBeVisible();
    rerender(<FlowNavigatorRail {...common} engineering />);
    expect(screen.getByRole('heading', { name: '故事导航' })).toBeVisible();
    expect(screen.getByRole('region', { name: '业务故事导航' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '流程导航' })).toBeNull();
  });

  it('keeps keyboard navigation and groups cross-contract branches under their own context', async () => {
    const [main] = createDesktopStoryFixture().stories;
    const branch = (
      id: string,
      parent: DomainStoryAST,
      rule?: string,
    ): DomainStoryAST => ({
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
    expandGroup();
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
    expect(screen.getByRole('button', { name: '折叠全部' })).toBeDisabled();
    showFilters();
    chooseOption(
      screen.getByRole('combobox', { name: '流程类型' }),
      '领域故事',
    );
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的业务流');
    chooseOption(screen.getByRole('combobox', { name: '流程类型' }), '违约');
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
    const main = createDesktopStoryFixture().stories[0]!;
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
    const branch: DomainStoryAST = {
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
    expandGroup();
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
    chooseOption(screen.getByRole('combobox', { name: '流程类型' }), '违约');
    expect(screen.queryByRole('region', { name: '支撑故事' })).toBeNull();
    expect(screen.getByRole('region', { name: '违约故事' })).toBeVisible();
  });

  it('uses the selected type in the tree after editing, erasing, escaping and changing lenses', () => {
    const doc = createDesktopStoryFixture();
    const set: StorySet = {
      businessStories: [
        {
          type: 'business_story',
          id: 'purchase',
          title: '采购说明',
          inputs: {},
          provenance: 'simulation',
          scenes: [
            {
              kind: 'narrative',
              sectionId: 'intent',
              id: 'intro',
              title: '意向',
              text: '计划采购',
            },
          ],
        },
      ],
      domainStories: [
        {
          type: 'domain_story',
          id: 'catalog',
          contextRef: 'profile',
          rootEntityRef: 'item',
          title: '采购目录',
          inputs: {},
          steps: [
            {
              id: 'lookup',
              operation: 'list',
              actorRef: 'staff',
              entityRef: 'item',
              activity: '查阅目录',
              scope: 'public',
            },
          ],
        },
      ],
      fulfillmentStories: [],
    };
    const props = {
      sources: { set, open: vi.fn() },
      stories: doc.stories,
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
          sources: set,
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
    const type = () => screen.getByRole('combobox', { name: '流程类型' });
    const input = () => screen.getByRole('searchbox');
    const enter = (value: string) =>
      fireEvent.change(input(), { target: { value } });
    const unready = () => screen.getByRole('button', { name: '仅未就绪' });
    const domain = () => screen.queryByRole('region', { name: '领域故事' });
    const business = () =>
      screen.queryByRole('region', { name: '业务故事导航' });
    chooseOption(type(), '业务故事');
    expect(business()).toBeVisible();
    expect(domain()).toBeNull();
    enter('采购');
    expect(screen.getByRole('button', { name: /采购说明/ })).toBeVisible();
    chooseOption(type(), '领域故事');
    expect(screen.getByRole('button', { name: /采购目录/ })).toBeVisible();
    enter('采');
    enter('');
    expect(type()).toHaveTextContent('领域故事');
    expect(domain()).toBeVisible();
    expect(business()).toBeNull();
    expect(screen.queryByRole('tree')).toBeNull();
    enter('采购');
    chooseOption(type(), '履约故事');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(input()).toHaveValue('');
    expect(screen.getByRole('tree')).toBeVisible();
    expect(domain()).toBeNull();
    fireEvent.click(unready());
    enter('采购');
    chooseOption(type(), '领域故事');
    enter('');
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的业务流');
    rerender(rail(false));
    expect(business()).toBeVisible();
    expect(domain()).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    rerender(rail(true));
    expect(type()).toHaveTextContent('领域故事');
    expect(unready()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(unready());
    expect(domain()).toBeVisible();
    expect(business()).toBeNull();
    enter('采购');
    chooseOption(type(), '业务故事');
    enter('  ');
    expect(business()).toBeVisible();
    expect(domain()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(input()).toHaveFocus();
    expect(input()).toHaveValue('');
    expect(type()).toHaveTextContent('全部类型');
    expect(business()).toBeVisible();
    expect(domain()).toBeVisible();
    expect(screen.getByRole('tree')).toBeVisible();
  });

  it('places the active steps directly after their story and locates by step key', () => {
    const doc = createDesktopStoryFixture();
    const main = doc.stories[0]!;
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
    expandGroup();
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

  it('keeps repeated story instances in their own act while focusing a journey', () => {
    const story = storyFlow();
    const flow = {
      ...story,
      flowId: 'repeated-journey',
      flowTitle: '两期结算',
      journey: true as const,
      steps: ['august', 'september'].map((month, index) => ({
        ...story.steps[0]!,
        sequence: index + 1,
        prerequisiteAlias: month,
        ref: `journey/${month}#sign`,
      })),
    };
    const onLocate = vi.fn();
    render(
      <FlowNavigatorRail
        engineering
        focusedReading
        stories={[]}
        journeys={[flow]}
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
      stepKey: 'journey/september#sign',
      source: 'tree',
    });
    fireEvent.click(screen.getByRole('button', { name: /august/ }));
    expect(onLocate).toHaveBeenLastCalledWith({
      flowId: flow.flowId,
      stepKey: 'journey/august#sign',
      source: 'act',
    });
  });

  it('opens the thirtieth match by its qualified journey step key', () => {
    const story = storyFlow();
    const flow = {
      ...story,
      flowId: 'repeated-journey',
      flowTitle: '多幕旅程',
      journey: true as const,
      steps: Array.from({ length: 32 }, (_, index) => ({
        ...story.steps[0]!,
        sequence: index + 1,
        ref: 'journey/act-' + (index + 1) + '#sign',
        entityLabel: '同名凭证',
      })),
    };
    const onOpenSearchResult = vi.fn();
    render(
      <FlowNavigatorRail
        engineering
        stories={[]}
        journeys={[flow]}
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
    const matches = screen.getByRole('group', { name: '流程搜索结果' });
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
          location: { flowId: flow.flowId, stepKey: 'journey/act-30#sign' },
        },
      }),
    );
  });

  function sourceNavigationFixture() {
    const graph = createDesktopStoryFixture().stories[0]!;
    const set: StorySet = {
      businessStories: [
        {
          id: 'sale',
          type: 'business_story',
          title: '销售',
          provenance: 'record',
          inputs: {},
          scenes: [
            {
              id: 'intent',
              sectionId: 'confirm',
              title: '确认购买',
              kind: 'narrative',
              text: '顾客决定下单',
            },
            {
              id: 'place',
              sectionId: 'confirm',
              title: '确认购买',
              kind: 'fulfillment',
              storyRef: graph.id,
              bindings: {},
            },
            {
              id: 'finish',
              sectionId: 'after',
              title: '后续回访',
              kind: 'narrative',
              text: '顾客很满意',
            },
          ],
        },
      ],
      domainStories: [
        {
          type: 'domain_story',
          id: 'customer',
          title: '顾客档案',
          contextRef: 'profile',
          rootEntityRef: 'customer',
          inputs: {},
          steps: [
            {
              operation: 'list',
              id: 'find',
              actorRef: 'staff',
              activity: '查询顾客',
              entityRef: 'customer',
              scope: 'authorized',
            },
          ],
        },
      ],
      fulfillmentStories: [
        {
          type: 'fulfillment_story',
          id: graph.id,
          title: graph.title,
          contextRef: graph.primaryContextRef,
          inputs: {},
          steps: [
            {
              operation: 'issue',
              id: 'sign',
              actorRef: 'buyer',
              activity: '下单',
              evidenceRef: 'contract',
            },
            {
              operation: 'issue',
              id: 'confirm',
              actorRef: 'seller',
              activity: '确认订单',
              evidenceRef: 'receipt',
            },
          ],
        },
      ],
    };
    return { graph, set };
  }

  it('groups consecutive scenes into numbered sections and keeps narrative-only sections reachable', () => {
    const { graph, set } = sourceNavigationFixture();
    const open = vi.fn(() => true);
    const sources = {
      set,
      current: set.businessStories[0],
      sectionId: 'after',
      open,
    };
    const props = {
      stories: [graph],
      sources,
      journeys: [{ ...storyFlow(), journey: true as const }],
      selectedStoryId: null,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
    };
    const { rerender } = render(<FlowNavigatorRail {...props} />);
    const rail = within(screen.getByRole('navigation', { name: '业务故事' }));
    expect(
      rail.getByRole('button', { name: '销售', expanded: true }),
    ).toBeVisible();
    const sections = within(rail.getByRole('list', { name: '故事分幕' }));
    expect(sections.getAllByRole('button')).toHaveLength(2);
    expect(
      sections.getByRole('button', { current: 'step' }),
    ).toHaveAccessibleName('02 后续回访');
    fireEvent.click(sections.getByRole('button', { name: '01 确认购买' }));
    expect(open).toHaveBeenCalledWith('sale', 'confirm');
    expect(rail.queryByRole('tree')).toBeNull();
    expect(rail.queryByText('顾客档案')).toBeNull();
    expect(rail.queryByText(graph.title)).toBeNull();
    rerender(<FlowNavigatorRail {...props} focusedReading />);
    fireEvent.click(rail.getByRole('button', { name: '02 后续回访' }));
    expect(open).toHaveBeenCalledWith('sale', 'after');
    rerender(<FlowNavigatorRail {...props} engineering />);
    const engineering = within(
      screen.getByRole('complementary', { name: '业务流' }),
    );
    expect(engineering.queryByRole('treeitem')).toBeNull();
    expandGroup('领域故事');
    fireEvent.click(engineering.getByRole('button', { name: '顾客档案' }));
    expect(open).toHaveBeenCalledWith('customer');
    expect(expandGroup()).toHaveAccessibleName('履约故事 1');
    const details = within(
      engineering.getByRole('region', { name: '履约详情导航' }),
    );
    expect(engineering.getAllByText(graph.title)).toHaveLength(1);
    fireEvent.click(details.getByRole('button', { name: graph.title }));
    expect(open).toHaveBeenLastCalledWith(graph.id);
    fireEvent.click(
      details.getByRole('treeitem', { name: new RegExp(graph.title) }),
    );
    expect(props.onSelectFlow).toHaveBeenCalledWith(graph.id);
    expect(engineering.queryByText(/查阅故事|端到端旅程/)).toBeNull();
  });

  it('selects canonical system steps once and reopens the destination after collapsing all', () => {
    const { graph, set } = sourceNavigationFixture();
    const domain = set.domainStories[0]!;
    const fulfillment = set.fulfillmentStories[0]!;
    const open = vi.fn(() => true);
    const props = {
      engineering: true,
      stories: [graph],
      selectedStoryId: graph.id,
      onSelectFlow: vi.fn(),
      onPreviewStep: vi.fn(),
      activeStep: 1,
      searchIndex: buildStorySearchIndex({
        sources: set,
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
      <FlowNavigatorRail {...props} sources={{ set, open, current: domain }} />,
    );
    const rail = within(screen.getByRole('complementary', { name: '业务流' }));
    const domainRow = rail.getByRole('button', {
      name: domain.title,
      expanded: true,
      current: 'page',
    });
    expandGroup();
    const fulfillmentRow = rail.getByRole('button', {
      name: fulfillment.title,
      expanded: false,
    });
    fireEvent.click(rail.getByRole('button', { name: '01 查询顾客' }));
    expect(open).toHaveBeenCalledWith(domain.id, undefined, 'customer#find');
    rerender(
      <FlowNavigatorRail
        {...props}
        sources={{ set, open, current: domain, stepRef: 'customer#find' }}
      />,
    );
    expect(domainRow).not.toHaveAttribute('aria-current');
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '01 查询顾客',
    );
    expect(rail.queryByRole('region', { name: '当前流程步骤' })).toBeNull();
    fireEvent.click(rail.getByRole('button', { name: '折叠全部' }));
    expect(domainRow).toHaveAttribute('aria-expanded', 'false');
    expect(rail.queryByRole('list', { name: '故事步骤' })).toBeNull();
    expandGroup();
    fireEvent.click(
      rail.getByRole('button', {
        name: new RegExp(graph.primaryContextRef),
        expanded: false,
      }),
    );
    fireEvent.click(fulfillmentRow);
    expect(open).toHaveBeenLastCalledWith(fulfillment.id);
    const sources = { set, open, current: fulfillment };
    rerender(<FlowNavigatorRail {...props} sources={sources} />);
    expect(fulfillmentRow).toHaveAttribute('aria-expanded', 'true');
    const stepRef = `${fulfillment.id}#confirm`;
    fireEvent.click(rail.getByRole('button', { name: '02 确认订单' }));
    expect(open).toHaveBeenLastCalledWith(fulfillment.id, undefined, stepRef);
    rerender(
      <FlowNavigatorRail {...props} sources={{ ...sources, stepRef }} />,
    );
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '02 确认订单',
    );
    fireEvent.click(fulfillmentRow);
    expect(fulfillmentRow).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fulfillmentRow);
    expect(fulfillmentRow).toHaveAttribute('aria-expanded', 'true');
    expect(open).toHaveBeenCalledTimes(3);
    expect(props.onSelectFlow).not.toHaveBeenCalled();
    fireEvent.click(rail.getByRole('button', { name: '展开全部' }));
    expect(rail.getAllByRole('list', { name: '故事步骤' })).toHaveLength(2);
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      '02 确认订单',
    );
    rerender(
      <FlowNavigatorRail
        {...props}
        sources={{ ...sources, stepRef }}
        focusedReading
      />,
    );
    fireEvent.click(rail.getByRole('button', { name: '01 下单' }));
    expect(open).toHaveBeenLastCalledWith(
      fulfillment.id,
      undefined,
      `${fulfillment.id}#sign`,
    );
    rerender(
      <FlowNavigatorRail
        {...props}
        engineering={false}
        sources={{ ...sources, stepRef }}
        focusedReading
      />,
    );
    expect(screen.queryByText(fulfillment.title)).toBeNull();
    expect(screen.queryByRole('list', { name: '故事步骤' })).toBeNull();
    expect(screen.getByRole('list', { name: '故事分幕' })).toBeVisible();
  });

  it('keeps only visible favorites and preserves manual groups across lenses', () => {
    const { graph, set } = sourceNavigationFixture();
    const favorites = new Map<string, 'flow' | 'source'>([
      ['sale', 'source'],
      ['customer', 'source'],
      [graph.id, 'flow'],
    ]);
    const open = vi.fn(() => true);
    const onLocate = vi.fn();
    const index = buildStorySearchIndex({
      sources: set,
      engineering: true,
      records: createWorkspaceSearchRecords(
        createDomainGraph(createDesktopStoryFixture()),
        [storyFlow(graph.id)],
      ),
      progress: new Map(),
      diagnostics: new Map(),
      inbox: [],
      contexts: new Map(),
    });
    const rail = (engineering: boolean) => (
      <FlowNavigatorRail
        engineering={engineering}
        sources={{
          set,
          open,
          current: set.businessStories[0],
          sectionId: 'after',
        }}
        stories={[graph]}
        favorites={favorites}
        searchIndex={index}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onLocate={onLocate}
        onPreviewStep={vi.fn()}
        contextKinds={new Map([['profile', 'domain']])}
        onOpenDomain={vi.fn()}
      />
    );
    const { rerender } = render(rail(false));
    const saved = () => within(screen.getByRole('region', { name: '收藏' }));
    expect(
      saved()
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['收藏', '销售']);
    fireEvent.click(saved().getByRole('button', { name: '销售' }));
    expect(open).toHaveBeenCalledWith('sale');
    rerender(rail(true));
    for (const name of ['领域故事 1', '履约故事 1', '支撑域 1'])
      expect(
        screen.getByRole('button', { name, expanded: false }),
      ).toBeVisible();
    expect(
      screen.getByRole('button', { current: 'step' }),
    ).toHaveAccessibleName('02 后续回访');
    expandGroup('领域故事');
    fireEvent.click(saved().getByRole('button', { name: graph.title }));
    expect(onLocate).toHaveBeenCalledWith({
      flowId: graph.id,
      source: 'favorite',
    });
    rerender(rail(false));
    expect(screen.queryByText('顾客档案')).toBeNull();
    expect(screen.queryByText(graph.title)).toBeNull();
    rerender(rail(true));
    expect(
      screen.getByRole('button', { name: '领域故事 1', expanded: true }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: '履约故事 1', expanded: false }),
    ).toBeVisible();
  });

  it('keeps unowned journeys and derived previews reachable in fulfillment', () => {
    const select = vi.fn();
    const journey = {
      ...storyFlow('independent'),
      journey: true as const,
      flowTitle: '独立旅程',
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
        journeys={[journey]}
        structuralFlows={[derived]}
        selectedStoryId={null}
        onSelectFlow={select}
        onPreviewStep={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /独立旅程/ })).toBeNull();
    expect(expandGroup()).toHaveAccessibleName('履约故事 2');
    fireEvent.click(
      screen.getByRole('button', { name: /独立旅程/, pressed: false }),
    );
    expect(select).toHaveBeenLastCalledWith('independent');
    fireEvent.click(screen.getByRole('button', { name: '结构推导' }));
    expect(select).toHaveBeenLastCalledWith('derived');
  });

  it('navigates from a narrative match and clears the search only after opening', () => {
    const set: StorySet = {
      businessStories: [
        {
          id: 'sale',
          type: 'business_story',
          title: '销售',
          provenance: 'record',
          inputs: {},
          scenes: [
            {
              id: 'visit',
              kind: 'narrative',
              sectionId: 'after',
              title: '回访',
              text: '客户满意',
            },
          ],
        },
      ],
      domainStories: [],
      fulfillmentStories: [],
    };
    const index = buildStorySearchIndex({
      sources: set,
      engineering: false,
      records: createWorkspaceSearchRecords(
        createDomainGraph(createDesktopStoryFixture()),
        [],
      ),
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
        sources={{ set, open: vi.fn() }}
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
        destination: { kind: 'source', id: 'sale', sectionId: 'after' },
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
    expect(screen.queryByRole('combobox', { name: '流程类型' })).toBeNull();
    rerender(<FlowNavigatorRail {...props} engineering />);
    expect(
      screen.getByRole('searchbox', { name: '搜索故事、角色、字段或金额…' }),
    ).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
    showFilters();
    expect(screen.getByRole('combobox', { name: '流程类型' })).toBeVisible();
  });

  it('reveals steps vertically without moving the rail inline for a long step label', () => {
    const doc = createDesktopStoryFixture();
    const story = doc.stories[0]!;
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
    expandGroup();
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
              entityId: 'delivery',
              entityLabel: '交付',
              relatedEntityIds: [],
              steps: [],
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

  it('has an empty state without business stories', () => {
    render(
      <FlowNavigatorRail
        stories={[]}
        selectedStoryId={null}
        onSelectFlow={vi.fn()}
        onPreviewStep={vi.fn()}
      />,
    );
    expect(screen.getByText('暂无业务故事')).toBeVisible();
  });
});
