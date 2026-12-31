import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { assert, expect, it, vi } from 'vitest';
import { installDesktopApi } from '@evidence/desktop-testing/desktopApi';
import {
  applyStoryCatalog,
  applyStorySources,
  authoredStories,
  resolveStoryTraces,
  storySources,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import type { DomainModelDocument, Story } from '@evidence/schema';
import { StoryVariantComparison } from './StoryVariantComparison';

async function compare(
  document: DomainModelDocument,
  baseId: string,
  variantId: string,
) {
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const stories = authoredStories(document);
  const base = stories.find(({ id }) => id === baseId);
  const variant = stories.find(({ id }) => id === variantId);
  assert.isDefined(base);
  assert.isDefined(variant);
  installDesktopApi({ storySource: () => ({ document }) });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StoryVariantComparison
        base={base}
        variant={variant}
        state={{
          document,
          graph,
          flows: resolveStoryTraces(document, undefined, graph),
          persistenceRevision: 1,
          persistenceId: 'session',
          rootPath: '/project',
          runtimeConnected: true,
          reloadError: null,
          persistence: { kind: 'persisted' },
          session: {
            getDocument: session.getDocument,
            isDocumentLocked: session.isDocumentLocked,
            requestEdit: vi.fn(),
            revision: () => 1,
          },
        }}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.queryByText('正在比较…')).not.toBeInTheDocument(),
  );
  return within(screen.getByRole('table', { name: /步骤与字段对比/ }));
}

it('compares resource inputs and observed data, keeping missing steps separate from missing fields', async () => {
  const document = createCatalogModel();
  const set = storySources(document);
  const publish = set.domainStories[0];
  const first = publish.steps[0];
  set.domainStories.push({
    ...publish,
    id: 'draft',
    title: '草稿',
    steps: [{ ...first, operation: 'create', values: { status: 'reviewing' } }],
  });
  applyStorySources(document, set);
  const table = await compare(document, 'publish', 'draft');
  expect(
    table.getAllByRole('columnheader').map((th) => th.textContent),
  ).toEqual(['实例/字段', '原故事', '变体']);
  expect(table.getAllByText('验证通过')).toHaveLength(2);
  expect(
    table.getByRole('row', { name: /输入 · 状态.*不同.*draft.*reviewing/ }),
  ).toBeVisible();
  expect(
    table.getByRole('row', { name: /实际 · 状态.*不同.*draft.*reviewing/ }),
  ).toBeVisible();
  expect(
    table.getByRole('row', { name: /publish#add.*无对应步骤/ }),
  ).toBeVisible();
  fireEvent.click(table.getByRole('button', { name: '展开字段：publish#add' }));
  expect(
    table.getByRole('row', { name: /实际 · 名称.*字段缺失.*Intro.*缺失/ }),
  ).toBeVisible();
});

it('matches a repeated call by path after an insertion and compares the second overridden instance only', async () => {
  const document = createCatalogModel();
  const template = authoredStories(document)[0];
  template.scenes[0].steps.splice(1);
  const composite = (id: string, aliases: string[]): Story => ({
    type: 'story',
    id,
    title: id,
    inputs: {},
    scenes: [
      {
        id: 'orders',
        title: '出版安排',
        steps: aliases.map((alias) => ({
          kind: 'reference',
          id: alias,
          storyRef: template.id,
          bindings: {},
          ...(id === 'variant' &&
            alias === 'repeat' && {
              overrides: {
                steps: { new: { values: { status: 'second-only' } } },
              },
            }),
        })),
      },
    ],
  });
  applyStoryCatalog(document, [
    template,
    composite('original', ['first', 'repeat']),
    composite('variant', ['first', 'inserted', 'repeat']),
  ]);
  const table = await compare(document, 'original', 'variant');
  expect(
    table.getByRole('row', { name: /无对应步骤.*inserted#new/ }),
  ).toBeVisible();
  const repeated = table.getByRole('row', {
    name: /第 2 步.*repeat#new.*第 3 步.*repeat#new/,
  });
  const repeatedGroup = repeated.parentElement;
  assert.isNotNull(repeatedGroup);
  expect(
    within(repeatedGroup).getByRole('row', {
      name: /实际 · 状态.*不同.*draft.*second-only/,
    }),
  ).toBeVisible();
  const first = table.getByRole('row', { name: /first#new.*first#new/ });
  fireEvent.click(within(first).getByRole('button'));
  const firstGroup = first.parentElement;
  assert.isNotNull(firstGroup);
  expect(
    within(firstGroup).getByRole('row', {
      name: /实际 · 状态 draft draft/,
    }),
  ).toBeVisible();
  expect(first.parentElement).not.toHaveTextContent('second-only');
});

it('keeps query prerequisites, list records and a missing filter when comparing query-only stories', async () => {
  const document = createCatalogModel();
  const { publisher, admin } = catalogIds;
  const set = storySources(document);
  const publish = set.domainStories[0];
  for (const id of ['all', 'filtered']) {
    set.domainStories.push({
      ...publish,
      id,
      title: id,
      prerequisites: [{ storyId: publish.id, stepId: 'new' }],
      steps: [
        {
          id: 'browse',
          operation: 'list',
          actorRef: admin,
          activity: '查看出版社',
          entityRef: publisher,
          scope: 'public',
          ...(id === 'filtered' && { queryParams: { status: 'published' } }),
        },
      ],
    });
  }
  applyStorySources(document, set);
  const table = await compare(document, 'all', 'filtered');
  expect(table.getByRole('row', { name: /#new.*#new/ })).toBeVisible();
  expect(
    table.getByRole('row', { name: /读取 1 条记录.*读取 0 条记录/ }),
  ).toBeVisible();
  expect(
    table.getByRole('row', { name: /查询条件 · 状态.*缺失.*published/ }),
  ).toBeVisible();
  expect(
    table.getByRole('row', { name: /第 1 条 · 状态.*draft.*缺失/ }),
  ).toBeVisible();
});

it('compares graph and mixed execution refs without turning a read into an issued receipt', async () => {
  const document = createRehearsablePaymentModel();
  const set = storySources(document);
  const payment = set.fulfillmentStories[0];
  const signed = payment.steps[0];
  set.fulfillmentStories.push({
    ...payment,
    id: 'checked',
    title: '付款后查阅',
    steps: [
      ...payment.steps,
      {
        id: 'lookup',
        operation: 'read',
        scope: 'public',
        activity: '查阅合同',
        targetRef: signed.id,
        actorRef: signed.actorRef,
        evidenceRef: signed.evidenceRef,
      },
    ],
  });
  applyStorySources(document, set);
  const table = await compare(document, 'payment', 'checked');
  expect(
    table.getByRole('row', {
      name: /第 1 步.*payment#sign.*第 1 步.*checked#sign/,
    }),
  ).toBeVisible();
  const lookup = table.getByRole('row', {
    name: /无对应步骤.*查阅合同.*checked#lookup/,
  });
  fireEvent.click(within(lookup).getByRole('button'));
  expect(lookup.parentElement).toHaveTextContent('contract-17');
  expect(lookup.parentElement).toHaveTextContent('读取');
});

it('retains the graph comparison and identifies the actual nested return rather than the slot', async () => {
  const { model } = createFinanceReplayFixture('shared');
  const table = await compare(model, 'payment', 'accounting');
  expect(
    table.getByRole('row', {
      name: /第 2 步.*payment#request.*第 2 步.*payment#request/,
    }),
  ).toBeVisible();
  expect(
    table.getByRole('row', {
      name: /无对应步骤.*accounting-call.*finance#return/,
    }),
  ).toBeVisible();
  expect(table.queryByText(/root#finance-slot/)).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('shows the observed refusal, not an expected status on an unexecuted action', async () => {
  const document = createCatalogModel();
  const set = storySources(document);
  const { admin, publisher } = catalogIds;
  const publish = set.domainStories[0];
  const denied = {
    id: 'remove',
    activity: '尝试删除出版社',
    operation: 'delete' as const,
    actorRef: admin,
    actorSlot: 'foreign' as const,
    entityRef: publisher,
    targetRef: 'new',
    expect: { '$.status': 403 },
  };
  publish.steps = [publish.steps[0], denied];
  set.domainStories.push({
    ...publish,
    id: 'unbound',
    title: '未指定出版社',
    inputs: { item: publisher },
    steps: [{ ...denied, targetRef: 'input.item' }],
  });
  applyStorySources(document, set);
  const table = await compare(document, 'publish', 'unbound');
  expect(table.getByText('验证未完成')).toBeVisible();
  expect(
    table.getByRole('row', { name: /模拟拒绝 403.*未执行/ }),
  ).toBeVisible();
});

it('keeps a failed verification distinct from a narrative branch and shows unexecuted steps', async () => {
  const document = createRehearsablePaymentModel();
  document.stories[0].steps[0].values.total_minor_units = 999;
  const set = storySources(document);
  set.businessStories.push({
    type: 'business_story',
    id: 'note',
    title: '商议延期',
    inputs: {},
    provenance: 'simulation',
    scenes: [
      {
        id: 'delay',
        sectionId: 'delay',
        title: '延期',
        kind: 'narrative',
        text: '双方另行商议。',
      },
    ],
  });
  applyStorySources(document, set);
  const table = await compare(document, 'payment', 'note');
  expect(table.getByText('验证失败')).toBeVisible();
  expect(table.getByText('仅叙述')).toBeVisible();
  expect(
    table.getByRole('row', { name: /未执行.*payment#confirm.*无对应步骤/ }),
  ).toBeVisible();
  expect(table.getByText('双方另行商议。')).toBeVisible();
});
