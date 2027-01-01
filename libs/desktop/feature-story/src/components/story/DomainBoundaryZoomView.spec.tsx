import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  createDomainGraph,
  projectBoundaryIndependence,
} from '@evidence/model-core';
import type { ResourceProgram } from '@evidence/schema';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { reviewRoute } from '@evidence/desktop-testing/liveDelivery';
import { expect, it, vi } from 'vitest';
import { DomainBoundaryZoomView } from './DomainBoundaryZoomView';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';

const graph = createDomainGraph(createDesktopFixture());
const makeStory = (
  id: string,
  title: string,
  amount: number,
): ResourceProgram => ({
  id,
  title,
  contextRef: 'sales',
  rootEntityRef: 'contract',
  steps: [
    {
      id: 'sign',
      operation: 'create',
      actingRoleRef: 'buyer',
      entityRef: 'contract',
      values: { amount },
    },
  ],
});
const direct = makeStory('direct', '直接签约', 4500);
const quote = makeStory('quote', '经报价签约', 15000);
const source = {
  flowId: 'quote-business',
  stepRef: 'quote-business#sign',
  fieldName: 'amount',
  label: '故事 · 报价金额',
};

it('shows only the selected story and uses stable story and step references', async () => {
  const props = {
    graph,
    title: '采购',
    contextRef: 'sales',
    boundary: projectBoundaryIndependence(graph, 'sales'),
    label: (ref: string) => ref,
    onBack: vi.fn(),
    onOpenRelated: vi.fn(),
    onOpenSource: vi.fn(),
    onSelectStory: vi.fn(),
    onSelectStep: vi.fn(),
    resolveChainDebug: (flowId: string, intent: ChainStepOpenIntent) =>
      flowId === 'quote' ? { intent } : undefined,
    onOpenChainDebug: vi.fn(),
    engineering: false,
  };
  const view = render(
    <DomainBoundaryZoomView
      {...props}
      stories={[direct, quote]}
      activeRef="direct#sign"
      boundary={{ ...props.boundary, dependencies: [] }}
      sources={[]}
    />,
  );
  expect(screen.getByText('4500')).toBeVisible();
  expect(screen.queryByText('15000')).toBeNull();
  expect(screen.queryByText('上下文依赖方向')).toBeNull();
  expect(screen.getByText('边界隔离约束')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: /上一个边界|下一个边界/ }),
  ).toBeNull();
  fireEvent.keyDown(
    screen.getByRole('combobox', { name: '选择边界内的故事' }),
    {
      key: 'ArrowDown',
    },
  );
  fireEvent.click(await screen.findByRole('option', { name: '经报价签约' }));
  expect(props.onSelectStory).toHaveBeenCalledExactlyOnceWith(quote);
  view.rerender(
    <DomainBoundaryZoomView
      {...props}
      stories={[direct, quote]}
      activeStoryId={quote.id}
      activeRef="direct#sign"
      sources={[source]}
    />,
  );
  expect(screen.queryByText('4500')).toBeNull();
  expect(screen.getByText('15000')).toBeVisible();
  const step = screen.getByRole('button', { name: /创建.*contract/ });
  expect(step).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(step);
  expect(props.onSelectStep).toHaveBeenCalledExactlyOnceWith(
    quote,
    quote.steps[0],
  );
  fireEvent.click(screen.getByRole('button', { name: source.label }));
  expect(props.onOpenSource).toHaveBeenCalledExactlyOnceWith(source);
  expect(props.onOpenChainDebug).not.toHaveBeenCalled();
  view.rerender(
    <DomainBoundaryZoomView
      {...props}
      stories={[direct, quote]}
      activeStoryId={quote.id}
      activeRef="quote#sign"
      sources={[source]}
      engineering
      routes={[directRoute, quoteRoute]}
    />,
  );
  expect(props.onOpenChainDebug).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '联调此步' }));
  expect(props.onOpenChainDebug).toHaveBeenCalledExactlyOnceWith('quote', {
    mode: 'positive',
    stepRef: 'quote#sign',
    sequence: 1,
    routeId: 'quote-route',
  });
  view.rerender(
    <DomainBoundaryZoomView {...props} stories={[]} sources={[source]} />,
  );
  await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  expect(screen.getByText('此边界下还没有故事。')).toBeVisible();
  expect(screen.getByText('弹性边界独立性契约')).toBeVisible();
  expect(screen.getByRole('button', { name: source.label })).toBeVisible();
});

it('shows distinct collection and item reads of the same resource and only their actual routes', () => {
  const story: ResourceProgram = {
    ...direct,
    id: 'browse',
    title: '了解专栏',
    steps: [
      {
        id: 'list',
        operation: 'list',
        actingRoleRef: 'buyer',
        entityRef: 'contract',
        values: {},
      },
      {
        id: 'read',
        operation: 'read',
        actingRoleRef: 'buyer',
        entityRef: 'contract',
        values: {},
      },
    ],
  };
  const forStory = {
    entityRef: 'contract',
    contextRef: 'sales',
    activatedByStories: [story.id],
    allowedRoleLabels: [],
  };
  const collection = {
    ...reviewRoute('column-list', 'read', {
      path: '/columns',
      responseShape: 'collection',
    }),
    ...forStory,
  };
  const item = {
    ...reviewRoute('column-detail', 'read', {
      path: '/columns/{columnId}',
      responseShape: 'item',
    }),
    ...forStory,
  };
  const props = {
    graph,
    title: '内容',
    contextRef: 'sales',
    boundary: projectBoundaryIndependence(graph, 'sales'),
    label: (id: string) => (id === 'contract' ? '专栏' : '读者'),
    onBack: vi.fn(),
    onOpenRelated: vi.fn(),
    onOpenSource: vi.fn(),
    onSelectStory: vi.fn(),
    onSelectStep: vi.fn(),
    stories: [story],
    sources: [],
  };
  const view = render(
    <DomainBoundaryZoomView
      {...props}
      engineering={false}
      activeRef="browse#list"
    />,
  );
  expect(screen.getByRole('button', { name: /读取集合\s*专栏/ })).toBeVisible();
  expect(screen.getByRole('button', { name: /读取\s*专栏/ })).toBeVisible();
  expect(
    screen.queryByRole('region', { name: '工程契约 X 光' }),
  ).not.toBeInTheDocument();

  const renderEngineering = (
    activeRef: string,
    routes: readonly (typeof collection | typeof item)[] = [collection, item],
    exportedRoutes = [collection],
  ) =>
    view.rerender(
      <DomainBoundaryZoomView
        {...props}
        engineering
        activeRef={activeRef}
        routes={routes}
        exportedRoutes={exportedRoutes}
      />,
    );
  renderEngineering('browse#list');
  expect(screen.getByText('GET', { exact: true })).toBeVisible();
  expect(screen.getByText('/columns', { exact: true })).toBeVisible();
  expect(screen.queryByText('/columns/{columnId}')).not.toBeInTheDocument();
  expect(screen.getByText('已导出契约')).toBeVisible();

  renderEngineering('browse#read');
  expect(screen.getByText('GET', { exact: true })).toBeVisible();
  expect(
    screen.getByText('/columns/{columnId}', { exact: true }),
  ).toBeVisible();
  expect(
    screen.queryByText('/columns', { exact: true }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('未纳入导出')).toBeVisible();

  renderEngineering('browse#read', [collection, item], [item]);
  expect(screen.getByText('已导出契约')).toBeVisible();
  for (const [stepRef, wrongRoutes] of [
    ['browse#list', [item]],
    ['browse#read', [collection]],
  ] as const) {
    renderEngineering(stepRef, wrongRoutes);
    expect(screen.getByText('待绑定 API 路由')).toBeVisible();
    expect(screen.queryByText(/^\/columns/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '只读返回' })).toBeVisible();
    expect(screen.queryByText('本次提交')).not.toBeInTheDocument();
    expect(screen.queryByText('系统核定 / 带出')).not.toBeInTheDocument();
  }
});

const directRoute = {
  ...reviewRoute('direct-route', 'create', {
    entityRef: 'contract',
    contextRef: 'sales',
  }),
  activatedByStories: ['direct'],
  allowedRoleLabels: [],
};
const quoteRoute = {
  ...reviewRoute('quote-route', 'create', {
    entityRef: 'contract',
    contextRef: 'sales',
  }),
  activatedByStories: ['quote'],
  allowedRoleLabels: [],
};
