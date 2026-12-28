import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { assert, expect, it, vi } from 'vitest';
import type {
  Comparison,
  EvidenceStoryApi,
} from '@evidence/desktop-contracts/story';
import {
  parseModelSourceFiles,
  projectModelStories,
  type BusinessStoryProjection,
  type DocumentCardField,
} from '@evidence/model-core';
import { chooseOption } from '@evidence/desktop-testing/select';
import {
  createDesktopStoryFixture,
  storyFlow,
  storySnapshot,
} from '@evidence/desktop-testing/story';
import { StoryVariationComparison } from './StoryVariationComparison';
import {
  deferredStoryRead,
  storyQueryTestProvider,
} from '../../../test-support/storyQueryProvider';

const documentWithCandidates = () => {
  const document = createDesktopStoryFixture();
  const [base] = document.stories;
  document.stories.push(
    { ...base!, id: 'variant', title: '报价签约' },
    { ...base!, id: 'third', title: '目录签约' },
  );
  const amount = (value: string, rawValue: number): DocumentCardField => ({
    name: 'amount',
    label: '实付金额',
    value,
    rawValue,
    origin: 'derived',
  });
  const prepare = (
    story: (typeof document.stories)[number],
    field: DocumentCardField,
  ) => {
    const flow = storyFlow(story.id);
    const first = { ...flow.steps[0]!, values: { amount: field.rawValue } };
    const trace = {
      ...flow,
      flowTitle: story.title,
      source: 'authored' as const,
      steps: [first, ...flow.steps.slice(1)],
    };
    const projected = storySnapshot([trace]).projection;
    const scene = projected.scenes[0]!;
    const projection: BusinessStoryProjection = {
      ...projected,
      scenes: [
        {
          ...scene,
          stepRef: first.ref,
          engineeringXRay: {
            inputs: [],
            derived: ['amount'],
            rules: [
              {
                id: 'rule.paid',
                kind: 'invariant',
                label: '实付校验',
                description: '核对实付',
                expression: 'amount > 0',
              },
            ],
          },
          documentCard: {
            ...scene.documentCard,
            submittedFields: [],
            systemFields: [field],
          },
        },
      ],
    };
    return { trace, projection };
  };
  const [baseExample, variant, third] = [
    prepare(base!, amount('¥45.00', 4500)),
    prepare(document.stories[1]!, amount('¥150.00', 15000)),
    prepare(document.stories[2]!, amount('¥100.00', 10000)),
  ];
  const compare = vi
    .fn<EvidenceStoryApi['compare']>()
    .mockImplementation(async ({ variantId }) => ({
      before: baseExample.projection,
      after: variantId === 'variant' ? variant.projection : third.projection,
    }));
  return {
    document,
    compare,
    props: {
      source: {
        document,
        compare,
        handle: 'comparison-test',
        rootPath: '/workspace',
        revision: 1,
      },
      flows: [baseExample.trace, variant.trace, third.trace],
      baseStoryId: baseExample.trace.flowId,
      originStepRef: baseExample.trace.steps[0]!.ref,
      engineering: false,
      busy: false,
      onBack: vi.fn(),
      onSelect: vi.fn(),
      onVisit: vi.fn().mockReturnValue(true),
      onDraft: vi.fn(),
    },
  };
};
const region = () =>
  within(screen.getByRole('region', { name: '双例同屏对照' }));

it('aligns real signing roles, shows only differences, and restores the exact source link', async () => {
  const source = import.meta.glob<string>(
    '../../../../../evidence-model-core/tests/fixtures/regression/commodity-rfp/.evidence/model/**/*.json',
    { eager: true, query: '?raw', import: 'default' },
  );
  expect(Object.keys(source).length).toBeGreaterThan(0);
  const { document, issues } = parseModelSourceFiles(
    Object.entries(source).map(([path, content]) => ({
      path: path.replace(/^.*\/\.evidence\/model\//, ''),
      content,
    })),
  );
  expect(issues).toEqual([]);
  const direct = projectModelStories(document, {
    targetFlowId: 'direct-order',
  }).selected;
  const quoted = projectModelStories(document, {
    targetFlowId: 'order-from-quotation',
  }).selected;
  assert(direct && quoted);
  const { props } = documentWithCandidates();
  const compare = vi.fn<EvidenceStoryApi['compare']>().mockResolvedValue({
    before: direct.projection,
    after: quoted.projection,
  });
  const input = {
    ...props,
    source: { ...props.source, document, compare },
    flows: [direct.flow, quoted.flow],
    baseStoryId: direct.flow.flowId,
    variantStoryId: quoted.flow.flowId,
    originStepRef: 'direct-order#pay',
  };
  const wrapper = storyQueryTestProvider();
  const view = render(<StoryVariationComparison {...input} />, { wrapper });
  await region().findByRole('radio', { name: '全部 7', checked: true });
  expect(region().getAllByRole('article')).toHaveLength(7);
  expect(region().queryByRole('button', { name: /单侧步骤/ })).toBeNull();
  const focus = region().getByRole('combobox', { name: '聚焦步骤' });
  expect(focus).toHaveTextContent('货款支付回执');
  chooseOption(focus, '全部差异');
  expect(region().getByText('7 个步骤均有差异。')).toBeVisible();
  const onlyDifferences = region().getByRole('checkbox', { name: /只看差异/ });
  fireEvent.click(onlyDifferences);
  expect(onlyDifferences).toBeChecked();
  const signingRow = region()
    .getByRole('button', { name: /商品订单合同.*角色变化/ })
    .closest('article');
  assert(signingRow);
  expect(within(signingRow).getByText(/角色 · 采购方/)).toBeVisible();
  expect(within(signingRow).getByText(/角色 · 询价方/)).toBeVisible();
  expect(
    within(signingRow).queryByRole('group', { name: '商品货号' }),
  ).toBeNull();

  const paymentRow = region()
    .getByRole('button', { name: /货款支付回执.*来源步骤/ })
    .closest('article');
  assert(paymentRow);
  const payment = within(paymentRow);
  const amount = payment.getByRole('group', { name: '已付货款' });
  expect(amount).toHaveClass('bg-info-subtle');
  expect(within(amount).getByText('值不同')).toBeVisible();
  const [base, variant] = within(amount).getAllByRole('button', {
    name: /查看字段/,
  });
  assert(base && variant);
  expect(base).toHaveTextContent('¥45.00');
  expect(variant).toHaveTextContent('¥150.00');
  fireEvent.click(variant);
  expect(props.onVisit).toHaveBeenCalledWith(
    expect.objectContaining({
      side: 'variant',
      stepRef: 'order-from-quotation#pay',
      fieldName: 'paid_minor',
    }),
  );
  expect(within(amount).getAllByText('规则 · 按合同总价支付货款')).toHaveLength(
    2,
  );
  const sourceName = /经询价报价签约.*商品订单合同.*定位来源/;
  fireEvent.click(within(amount).getByRole('button', { name: sourceName }));
  const visit = props.onVisit.mock.lastCall?.[0] as
    | Parameters<ComponentProps<typeof StoryVariationComparison>['onVisit']>[0]
    | undefined;
  assert(visit);
  expect(visit).toMatchObject({
    side: 'variant',
    flowId: 'order-from-quotation',
    stepRef: 'order-from-quotation#sign',
    fieldName: 'total_amount_minor',
    restoreState: {
      filter: 'differences',
      selected: {
        fieldName: 'paid_minor',
        sourceStepRef: 'order-from-quotation#sign',
        sourceFieldName: 'total_amount_minor',
      },
    },
  });
  view.unmount();
  render(
    <StoryVariationComparison {...input} restoreState={visit.restoreState} />,
    { wrapper },
  );
  await region().findByRole('checkbox', { name: /只看差异/, checked: true });
  const restoredAmount = region().getByRole('group', { name: '已付货款' });
  expect(
    within(restoredAmount).getByRole('button', { name: sourceName }),
  ).toHaveFocus();
  fireEvent.click(region().getByRole('checkbox', { name: /只看差异/ }));
  expect(
    region().getByRole('radio', { name: '全部 7', checked: true }),
  ).toBeVisible();
});

it('keeps identical business steps available as context when there are no known differences', async () => {
  const { props, compare } = documentWithCandidates();
  const original = compare.getMockImplementation()!;
  compare.mockImplementation(async (input) => {
    const pair = await original(input);
    const [base] = pair.before!.scenes;
    const [variant] = pair.after!.scenes;
    return {
      before: pair.before,
      after: {
        ...pair.after!,
        scenes: [{ ...variant!, documentCard: base!.documentCard }],
      },
    };
  });
  render(<StoryVariationComparison {...props} />, {
    wrapper: storyQueryTestProvider(),
  });
  const filter = await region().findByRole('checkbox', { name: '只看差异 0' });
  expect(region().getByRole('article')).toBeVisible();
  fireEvent.click(filter);
  expect(region().queryByRole('article')).toBeNull();
  expect(region().getByText('两例暂无已知差异')).toBeVisible();
  expect(region().getByText(/已收起 1 步共同上下文/)).toBeVisible();
  fireEvent.click(region().getByRole('button', { name: '查看全部' }));
  expect(region().getByRole('article')).toBeVisible();
  expect(filter).not.toBeChecked();
});

it('opens the right-side field with its own occurrence and restores the same glossary button', async () => {
  const { document, props } = documentWithCandidates();
  const entityId = props.flows[0]!.steps[0]!.entityId;
  const owner = document.entities.find(({ id }) => id === entityId)!;
  owner.attributes = [
    ...(owner.attributes ?? []),
    {
      name: 'amount',
      label: '实付金额',
      meaning: '示例实际支付金额',
      valueType: 'int',
      required: true,
    },
  ];
  const onViewConcept =
    vi.fn<
      NonNullable<
        ComponentProps<typeof StoryVariationComparison>['onViewConcept']
      >
    >();
  const compare: EvidenceStoryApi['compare'] = async (request) => {
    const pair = await props.source.compare(request);
    const variant = pair.after!;
    const scene = variant.scenes[0]!;
    return {
      ...pair,
      after: {
        ...variant,
        storyTitle: pair.before!.storyTitle,
        scenes: [
          {
            ...scene,
            engineeringXRay: { ...scene.engineeringXRay!, derived: [] },
          },
        ],
      },
    };
  };
  const input = {
    ...props,
    source: { ...props.source, compare },
    onViewConcept,
  };
  const wrapper = storyQueryTestProvider();
  const view = render(<StoryVariationComparison {...input} />, { wrapper });
  await region().findByRole('radio', { name: '全部 1' });
  fireEvent.click(region().getByRole('radio', { name: '变化点 1' }));
  fireEvent.click(region().getByRole('button', { name: '工程详情' }));
  fireEvent.click(region().getByRole('button', { name: /系统字段/ }));
  screen.getByRole('region', { name: '双例同屏对照' }).scrollLeft = 32;
  const field = region().getByRole('group', { name: '实付金额' });
  fireEvent.click(
    within(field).getByRole('button', {
      name: '采购履约流（主例） · 查词典 · 实付金额',
    }),
  );
  fireEvent.click(
    within(field).getByRole('button', {
      name: '采购履约流（对照例） · 查词典 · 实付金额',
    }),
  );
  expect(
    onViewConcept.mock.calls.map(([id, name, location]) => [
      id,
      name,
      location,
    ]),
  ).toEqual([
    [
      entityId,
      'amount',
      { flowId: 'procurement', stepKey: 'procurement#step-1' },
    ],
    [entityId, 'amount', { flowId: 'variant', stepKey: 'variant#step-1' }],
  ]);
  expect(props.onVisit).not.toHaveBeenCalled();
  expect(props.onDraft).not.toHaveBeenCalled();
  const restoreState = onViewConcept.mock.calls[1]![3];
  expect(restoreState).toMatchObject({
    variantStoryId: 'variant',
    filter: 'changed',
    engineering: true,
    selected: { side: 'variant', fieldName: 'amount', action: 'glossary' },
  });
  view.unmount();
  const restored = render(
    <StoryVariationComparison {...input} restoreState={restoreState} />,
    { wrapper, reactStrictMode: true },
  );
  await region().findByRole('radio', { name: '变化点 1', checked: true });
  expect(region().getByRole('button', { name: '工程详情' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    region().getByRole('button', {
      name: '采购履约流（对照例） · 查词典 · 实付金额',
    }),
  ).toHaveFocus();
  expect(screen.getByRole('region', { name: '双例同屏对照' }).scrollLeft).toBe(
    32,
  );
  expect(props.source.compare).toHaveBeenCalledOnce();

  restored.unmount();
  render(
    <StoryVariationComparison
      {...input}
      source={{ ...input.source, revision: 2 }}
      restoreState={restoreState}
    />,
    { wrapper },
  );
  await region().findByRole('radio', { name: '变化点 1', checked: true });
  expect(props.source.compare).toHaveBeenCalledTimes(2);
});

it('restores filters, expansion, local engineering, row offset and the exact visited field', async () => {
  const { props } = documentWithCandidates();
  // Leave a distinct right-side step as a single row.
  props.flows[1] = {
    ...props.flows[1]!,
    steps: props.flows[1]!.steps.map((step) => ({
      ...step,
      activity: '重新签约',
    })),
  };
  const compare = vi
    .fn<EvidenceStoryApi['compare']>()
    .mockImplementation(async (request) => {
      const pair = await props.source.compare(request);
      const scene = pair.after!.scenes[0]!;
      return {
        ...pair,
        after: {
          ...pair.after!,
          scenes: [
            { ...scene, activity: { ...scene.activity, verb: '重新签约' } },
          ],
        },
      };
    });
  const input = { ...props, source: { ...props.source, compare } };
  const wrapper = storyQueryTestProvider();
  const view = render(<StoryVariationComparison {...input} />, { wrapper });
  await region().findByRole('radio', { name: '单侧步骤 2' });
  fireEvent.click(region().getByRole('radio', { name: '共享履约 0' }));
  fireEvent.click(region().getByRole('button', { name: '查看全部' }));
  fireEvent.click(region().getByRole('radio', { name: '单侧步骤 2' }));
  fireEvent.click(region().getByRole('button', { name: '工程详情' }));
  const rows = screen.getAllByRole('article');
  vi.spyOn(rows[0]!, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, -24, 300, 75),
  );
  const row = within(rows[1]!);
  const quotedStep = row.getByRole('button', {
    name: /单侧步骤.*采购协议.*报价签约/,
  });
  expect(quotedStep).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(quotedStep);
  expect(quotedStep).toHaveAttribute('aria-expanded', 'false');
  expect(
    within(rows[0]!).getByRole('button', { name: /单侧步骤/ }),
  ).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(quotedStep);
  expect(row.getByText('amount > 0')).toBeVisible();
  fireEvent.click(row.getByRole('button', { name: /系统字段/ }));
  const field = row.getByRole('button', { name: /报价签约.*实付金额/ });
  fireEvent.click(field);
  const [target] = props.onVisit.mock.calls[0] as [
    Parameters<ComponentProps<typeof StoryVariationComparison>['onVisit']>[0],
  ];
  expect(target).toMatchObject({
    side: 'variant',
    flowId: 'variant',
    stepRef: 'variant#step-1',
    fieldName: 'amount',
    variantStoryId: 'variant',
    restoreState: { filter: 'single', engineering: true },
  });
  expect(target.restoreState.scroll).toEqual({
    rowKey: rows[0]!.dataset['variationRow'],
    offset: -24,
  });
  view.unmount();

  render(
    <StoryVariationComparison
      {...input}
      variantStoryId={target.variantStoryId}
      restoreState={target.restoreState}
    />,
    { wrapper },
  );
  await region().findByRole('radio', { name: '单侧步骤 2', checked: true });
  expect(region().getByRole('button', { name: '工程详情' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const restored = region().getByRole('button', { name: /报价签约.*实付金额/ });
  expect(restored).toHaveFocus();
  expect(restored).toHaveTextContent('¥150.00');
  expect(screen.getByRole('region', { name: '双例同屏对照' }).scrollTop).toBe(
    24,
  );
  expect(region().getAllByText('无对应步骤')).toHaveLength(2);
  expect(props.onVisit).toHaveBeenCalledTimes(1);
  expect(props.onDraft).not.toHaveBeenCalled();
});

it('keeps the original step available when the App rejects a field location', async () => {
  const { props } = documentWithCandidates();
  props.onVisit.mockReturnValueOnce(false);
  const view = render(
    <StoryVariationComparison {...props} variantStoryId="variant" />,
    { wrapper: storyQueryTestProvider() },
  );
  await region().findByRole('radio', { name: '全部 1' });
  fireEvent.click(region().getByRole('button', { name: /系统字段/ }));
  fireEvent.click(region().getByRole('button', { name: /报价签约.*实付金额/ }));
  expect(region().getByText('目标字段已变化，可查看这一步。')).toBeVisible();
  fireEvent.click(
    region().getByRole('button', { name: /报价签约.*查看这一步/ }),
  );
  expect(props.onVisit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      flowId: 'variant',
      stepRef: 'variant#step-1',
      fieldName: undefined,
    }),
  );
  view.rerender(<StoryVariationComparison {...props} variantStoryId="third" />);
  await region().findByRole('radio', { name: '全部 1' });
  expect(region().getByRole('button', { name: /系统字段/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(region().queryByText('目标字段已变化，可查看这一步。')).toBeNull();
});

it.each([undefined, 'variant'])(
  'drops a pending removed candidate (selection %s), waits for reselection and never stages its draft',
  async (selection) => {
    const { props, compare } = documentWithCandidates();
    const original = compare.getMockImplementation()!;
    const gate = deferredStoryRead<void>();
    compare.mockImplementationOnce(async (input) => {
      await gate.promise;
      return original(input);
    });
    const view = render(
      <StoryVariationComparison {...props} variantStoryId={selection} />,
      { wrapper: storyQueryTestProvider() },
    );
    await act(async () => undefined);
    expect(compare).toHaveBeenCalledOnce();
    view.rerender(
      <StoryVariationComparison
        {...props}
        source={{ ...props.source, revision: 2 }}
        variantStoryId={selection}
        flows={props.flows.filter(({ flowId }) => flowId !== 'variant')}
      />,
    );
    await act(async () => gate.resolve());
    expect(region().getByText(/所选第二例已不可用/)).toBeVisible();
    expect(region().queryByRole('article')).toBeNull();
    const draft = region().getByRole('button', { name: '起草方案' });
    expect(draft).toBeDisabled();
    expect(region().getByRole('button', { name: '讨论差异' })).toBeDisabled();
    draft.focus();
    expect(draft).not.toHaveFocus();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    chooseOption(
      region().getByRole('combobox', { name: '选择对照故事' }),
      '目录签约',
    );
    expect(props.onSelect).toHaveBeenCalledWith(props.baseStoryId, 'third');
    expect(props.onDraft).not.toHaveBeenCalled();
  },
);

it('disables comparison actions during loading and failure, then retries without staging a draft', async () => {
  const { document, props, compare } = documentWithCandidates();
  const pending = deferredStoryRead<Comparison>();
  compare.mockImplementationOnce(() => pending.promise);
  const view = render(<StoryVariationComparison {...props} />, {
    wrapper: storyQueryTestProvider(),
  });
  const expectComparisonDisabled = () => {
    const draft = region().getByRole('button', { name: '起草方案' });
    const discuss = region().getByRole('button', { name: '讨论差异' });
    expect(draft).toBeDisabled();
    expect(discuss).toBeDisabled();
    draft.focus();
    expect(draft).not.toHaveFocus();
    fireEvent.click(discuss);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(props.onDraft).not.toHaveBeenCalled();
  };
  expectComparisonDisabled();
  await act(async () => undefined);
  await act(async () => pending.reject(new Error('暂不可用')));
  expect(region().getByRole('alert')).toHaveTextContent('暂不可用');
  expectComparisonDisabled();
  fireEvent.click(region().getByRole('button', { name: '重试' }));
  const discuss = await region().findByRole('button', { name: '讨论这一步' });
  expect(discuss).toBeEnabled();
  expect(region().getByRole('button', { name: '起草方案' })).toBeEnabled();
  expect(props.onDraft).not.toHaveBeenCalled();
  fireEvent.click(discuss);
  expect(props.onDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ readOnly: true }),
    {
      kind: 'comparison',
      revision: 1,
      stepRef: props.originStepRef,
      comparisonFlowId: 'variant',
      comparisonStepRef: props.flows[1]!.steps[0]!.ref,
    },
  );
  fireEvent.click(region().getByRole('button', { name: '返回全景履约故事' }));
  expect(props.onBack).toHaveBeenCalledTimes(1);

  view.rerender(
    <StoryVariationComparison
      {...props}
      source={{
        ...props.source,
        document: { ...document, stories: document.stories.slice(0, 1) },
        revision: 2,
      }}
      flows={props.flows.slice(0, 1)}
    />,
  );
  fireEvent.click(region().getByRole('button', { name: '补写第二例' }));
  expect(props.onDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ focus: { kind: 'canvas' } }),
    { kind: 'variation', revision: 2, stepRef: props.originStepRef },
  );
});

it('keeps the original step for a second-example draft until the user chooses all differences', async () => {
  const { props, compare } = documentWithCandidates();
  const pending = deferredStoryRead<Comparison>();
  compare.mockImplementationOnce(() => pending.promise);
  render(<StoryVariationComparison {...props} variantStoryId="variant" />, {
    wrapper: storyQueryTestProvider(),
  });

  const draftSecondExample = () => {
    const button = region().getByRole('button', { name: '补写第二例' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
  };
  const originIntent = expect.objectContaining({
    prompt: expect.stringContaining('procurement#step-1'),
  });
  const originSelection = {
    kind: 'variation',
    revision: 1,
    stepRef: 'procurement#step-1',
  };
  await act(async () => undefined);
  expect(compare).toHaveBeenCalledOnce();
  draftSecondExample();
  expect(props.onDraft).toHaveBeenNthCalledWith(
    1,
    originIntent,
    originSelection,
  );

  await act(async () => pending.reject(new Error('暂不可用')));
  expect(region().getByRole('alert')).toHaveTextContent('暂不可用');
  draftSecondExample();
  expect(props.onDraft).toHaveBeenNthCalledWith(
    2,
    originIntent,
    originSelection,
  );

  fireEvent.click(region().getByRole('button', { name: '重试' }));
  const focus = await region().findByRole('combobox', { name: '聚焦步骤' });
  expect(focus).toHaveTextContent('采购协议');
  chooseOption(focus, '全部差异');
  expect(focus).toHaveTextContent('全部差异');
  draftSecondExample();
  expect(props.onDraft).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({
      prompt: expect.not.stringContaining('procurement#step-1'),
    }),
    { kind: 'variation', revision: 1, stepRef: undefined },
  );
  expect(props.onDraft).toHaveBeenCalledTimes(3);
});

it.each([
  {
    scope: 'implicit origin',
    clearFocus: false,
    stepRef: 'procurement#step-1',
  },
  { scope: 'explicit all differences', clearFocus: true, stepRef: undefined },
])(
  'restores $scope for a second-example draft after visiting a field',
  async ({ clearFocus, stepRef }) => {
    const { props, compare } = documentWithCandidates();
    const original = compare.getMockImplementation()!;
    const extra = storySnapshot([props.flows[1]!]).projection.scenes[1]!;
    compare.mockImplementation(async (request) => {
      const pair = await original(request);
      const before = pair.before!;
      const after = pair.after!;
      return {
        before,
        after: {
          ...after,
          scenes: [
            {
              ...after.scenes[0]!,
              documentCard: before.scenes[0]!.documentCard,
            },
            extra,
          ],
        },
      };
    });
    const wrapper = storyQueryTestProvider();
    const view = render(<StoryVariationComparison {...props} />, { wrapper });
    await region().findByRole('checkbox', { name: '只看差异 1' });
    if (clearFocus) {
      const focus = region().getByRole('combobox', { name: '聚焦步骤' });
      chooseOption(focus, /对照例第 2 步 · 交付请求/);
      chooseOption(focus, '全部差异');
    }
    fireEvent.click(region().getByRole('button', { name: /系统字段/ }));
    const field = '采购履约流 · 实付金额 · 查看字段';
    fireEvent.click(region().getByRole('button', { name: field }));
    const [visit] = props.onVisit.mock.lastCall as [
      Parameters<ComponentProps<typeof StoryVariationComparison>['onVisit']>[0],
    ];
    expect(visit).toMatchObject({
      stepRef: 'procurement#step-1',
      fieldName: 'amount',
    });
    view.unmount();
    render(
      <StoryVariationComparison {...props} restoreState={visit.restoreState} />,
      { wrapper },
    );
    expect(await region().findByRole('button', { name: field })).toHaveFocus();
    fireEvent.click(region().getByRole('button', { name: '补写第二例' }));
    expect(props.onDraft).toHaveBeenCalledExactlyOnceWith(expect.any(Object), {
      kind: 'variation',
      revision: 1,
      stepRef,
    });
  },
);

it('uses a keyboard menu to prepare either proposal for the exact focused pair', async () => {
  const { props } = documentWithCandidates();
  render(<StoryVariationComparison {...props} />, {
    wrapper: storyQueryTestProvider(),
  });
  await region().findByRole('button', { name: '讨论这一步' });
  const trigger = region().getByRole('button', { name: '起草方案' });
  const split = '拆分签约前的步骤';
  const reuse = '共用履约凭证';
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('button', { name: split })).toBeNull();
  expect(screen.queryByRole('button', { name: reuse })).toBeNull();

  trigger.focus();
  const openMenu = async () => {
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = within(await screen.findByRole('menu'));
    const first = menu.getByRole('menuitem', { name: split });
    await waitFor(() => expect(first).toHaveFocus());
    return first;
  };
  fireEvent.keyDown(await openMenu(), { key: 'Escape' });
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole('menu')).toBeNull();
  expect(props.onDraft).not.toHaveBeenCalled();

  const pair = {
    kind: 'comparison',
    revision: 1,
    stepRef: 'procurement#step-1',
    comparisonFlowId: 'variant',
    comparisonStepRef: 'variant#step-1',
  };
  const first = await openMenu();
  expect(first).toHaveAccessibleDescription(
    '单独描述询价、报价等签约前的步骤。',
  );
  fireEvent.keyDown(first, { key: 'Enter' });
  expect(props.onDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      focus: { kind: 'canvas' },
      prompt: expect.stringContaining('procurement#step-1'),
    }),
    { ...pair, variationKind: 'pre_contract' },
  );

  fireEvent.keyDown(await openMenu(), { key: 'ArrowDown' });
  const second = screen.getByRole('menuitem', { name: reuse });
  await waitFor(() => expect(second).toHaveFocus());
  expect(second).toHaveAccessibleDescription(
    '核对不同凭证能否证明同一项履约。',
  );
  fireEvent.keyDown(second, { key: 'Enter' });
  expect(props.onDraft).toHaveBeenCalledTimes(2);
  expect(props.onDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      focus: { kind: 'canvas' },
      prompt: expect.stringContaining('variant#step-1'),
    }),
    { ...pair, variationKind: 'roleify_and_invert_dependency' },
  );
});

it('requires reopening a proposal after the focused difference disappears in a new revision', async () => {
  const { props, compare } = documentWithCandidates();
  const view = render(<StoryVariationComparison {...props} />, {
    wrapper: storyQueryTestProvider(),
  });
  await region().findByRole('button', { name: '讨论这一步' });
  const openMenu = () =>
    fireEvent.keyDown(region().getByRole('button', { name: '起草方案' }), {
      key: 'ArrowDown',
    });
  const proposal = '共用履约凭证';
  openMenu();
  expect(await screen.findByRole('menuitem', { name: proposal })).toBeVisible();

  const refreshed = deferredStoryRead<void>();
  const original = compare.getMockImplementation()!;
  compare.mockImplementationOnce(async (request) => {
    await refreshed.promise;
    const pair = await original(request);
    const before = pair.before!;
    const after = pair.after!;
    return {
      before,
      after: {
        ...after,
        scenes: [
          { ...after.scenes[0]!, documentCard: before.scenes[0]!.documentCard },
        ],
      },
    };
  });
  view.rerender(
    <StoryVariationComparison
      {...props}
      source={{ ...props.source, revision: 2 }}
    />,
  );
  expect(screen.queryByRole('menu')).toBeNull();
  expect(region().getByRole('button', { name: '起草方案' })).toBeDisabled();

  await act(async () => refreshed.resolve());
  await region().findByRole('checkbox', { name: '只看差异 0' });
  expect(screen.queryByRole('menuitem', { name: proposal })).toBeNull();
  expect(props.onDraft).not.toHaveBeenCalled();
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: proposal }));
  expect(props.onDraft).toHaveBeenCalledExactlyOnceWith(expect.any(Object), {
    kind: 'comparison',
    revision: 2,
    comparisonFlowId: 'variant',
    variationKind: 'roleify_and_invert_dependency',
  });
});

it('keeps selected one-sided scope, then clears it when a filter hides the step', async () => {
  const { props, compare } = documentWithCandidates();
  const variant = props.flows[1]!;
  const added = variant.steps[1]!;
  const { rootPath, revision } = props.source;
  const pair = await compare({
    rootPath,
    revision,
    flowId: props.baseStoryId,
    variantId: variant.flowId,
  });
  const extra = storySnapshot([variant]).projection.scenes[1]!;
  const after = pair.after!;
  const first = after.scenes[0]!;
  compare.mockResolvedValue({
    ...pair,
    after: {
      ...after,
      scenes: [
        {
          ...first,
          engineeringXRay: { ...first.engineeringXRay!, derived: [] },
        },
        extra,
      ],
    },
  });
  render(<StoryVariationComparison {...props} />, {
    wrapper: storyQueryTestProvider(),
  });
  const focus = await region().findByRole('combobox', { name: '聚焦步骤' });
  const extraOption = /对照例第 2 步 · 交付请求/;
  chooseOption(focus, extraOption);
  expect(focus).toHaveTextContent('交付请求');
  expect(region().getByText('交付请求：对照例这一步尚未配对。')).toBeVisible();
  expect(
    region().getByRole('checkbox', { name: /只看差异/ }),
  ).not.toBeChecked();
  expect(
    region().getByRole('radio', { name: '全部 2', checked: true }),
  ).toBeVisible();

  const selected = {
    revision: 1,
    stepRef: undefined,
    comparisonFlowId: variant.flowId,
    comparisonStepRef: added.ref,
  };
  fireEvent.click(region().getByRole('button', { name: '讨论这一步' }));
  expect(props.onDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      readOnly: true,
      prompt: expect.stringContaining(added.ref),
    }),
    { kind: 'comparison', ...selected },
  );
  fireEvent.click(region().getByRole('button', { name: '补写第二例' }));
  expect(props.onDraft).toHaveBeenLastCalledWith(expect.any(Object), {
    kind: 'variation',
    ...selected,
  });

  fireEvent.click(region().getByRole('radio', { name: '变化点 1' }));
  expect(focus).toHaveTextContent('全部差异');
  expect(region().getAllByRole('article')).toHaveLength(1);
  expect(region().queryByRole('button', { name: '讨论这一步' })).toBeNull();
  const all = { kind: 'comparison', revision: 1, comparisonFlowId: 'variant' };
  fireEvent.click(region().getByRole('button', { name: '讨论差异' }));
  expect(props.onDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      readOnly: true,
      prompt: expect.not.stringContaining(added.ref),
    }),
    all,
  );
  fireEvent.keyDown(region().getByRole('button', { name: '起草方案' }), {
    key: 'ArrowDown',
  });
  fireEvent.click(
    await screen.findByRole('menuitem', { name: '拆分签约前的步骤' }),
  );
  expect(props.onDraft).toHaveBeenLastCalledWith(expect.any(Object), {
    ...all,
    variationKind: 'pre_contract',
  });

  chooseOption(focus, extraOption);
  expect(region().getByRole('checkbox', { name: /只看差异/ })).toBeChecked();
  expect(region().getAllByRole('article')).toHaveLength(2);
  expect(region().getByRole('button', { name: '讨论这一步' })).toBeEnabled();
});

it('keeps comparison navigation available but disables modeling from a breach branch', async () => {
  const { document, props } = documentWithCandidates();
  const base = document.stories[0]!;
  const branch = { ...base, kind: 'breach_branch' as const };
  render(
    <StoryVariationComparison
      {...props}
      source={{
        ...props.source,
        document: {
          ...document,
          stories: [branch, ...document.stories.slice(1)],
        },
      }}
      flows={[
        { ...props.flows[0]!, kind: 'breach_branch' },
        ...props.flows.slice(1),
      ]}
    />,
    { wrapper: storyQueryTestProvider() },
  );
  await region().findByRole('combobox', { name: '聚焦步骤' });
  expect(region().getByText(/请从原履约故事发起/)).toBeVisible();
  for (const name of ['补写第二例', '讨论这一步', '起草方案']) {
    const button = region().getByRole('button', { name });
    expect(button).toBeDisabled();
    fireEvent.click(button);
  }
  expect(props.onDraft).not.toHaveBeenCalled();
  fireEvent.click(region().getByRole('button', { name: '返回全景履约故事' }));
  expect(props.onBack).toHaveBeenCalledOnce();
});
