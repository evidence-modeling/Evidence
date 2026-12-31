import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { projectDeliverables } from '@evidence/delivery-pipeline';
import {
  createDesktopStoryFixture,
  deliveryTimeoutRule,
} from '@evidence/desktop-testing/story';
import { chooseOption } from '@evidence/desktop-testing/select';
import { installDesktopApi } from '@evidence/desktop-testing/desktopApi';
import {
  applyStoryCatalog,
  authoredStories,
  issuanceFacts,
  resolveStoryTraces,
  storyExecutionPlan,
} from '@evidence/model-core';
import {
  createCatalogModel,
  createFinanceReplayFixture,
  fixtureRuleOfKind,
  issueScene,
} from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import type { DomainModelDocument } from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import { StoryAlternatives } from './StoryAlternatives';
import { alternativeCatalog, alternativeScope } from './storyAlternativeModel';
import {
  branchContext,
  branchStory,
  type BranchFields,
} from './storyBranchModel';
import { useSourceStories } from './useSourceStories';

function reader(document: DomainModelDocument, id: string, stepRef: string) {
  const session = createModelSession({ document });
  const graph = session.getGraph();
  const flows = resolveStoryTraces(document, undefined, graph);
  const state = { document, graph, flows, persistenceRevision: 1, session };
  const { result } = renderHook(() =>
    useSourceStories(state, {
      sourceCursor: { id, stepRef },
      setSourceCursor: vi.fn(),
      canvasLens: 'business',
      stageView: { kind: 'story', flowId: id },
      closeDeliveryForAction: vi.fn(),
      showEngineering: vi.fn(),
      exitStageView: vi.fn(),
      clearStoryLocation: vi.fn(),
    }),
  );
  return { state, sources: result.current };
}

it('bounds omissions by the selected occurrence and never offers a read or a later receipt', () => {
  const document = createDesktopStoryFixture();
  const source = document.stories[0]!;
  const first = issueScene(source).steps[0]!;
  source.scenes[0]!.steps.splice(1, 0, {
    kind: 'operation',
    operation: { action: 'read', cardinality: 'one' },
    id: 'check',
    scope: 'public',
    activity: '查看协议',
    targetRef: first.id,
    actorRef: first.actorRef,
    objectRef: first.objectRef,
  });
  document.stories.push({
    id: 'twice',
    type: 'story',
    title: '两次采购',
    inputs: {},
    provenance: 'simulation',
    scenes: ['first', 'repeat'].map((id) => ({
      id,
      title: id,
      steps: [{ kind: 'reference', id, storyRef: source.id, bindings: {} }],
    })),
  });
  const { state, sources } = reader(document, 'twice', 'repeat#check');
  expect(
    alternativeScope(state, sources, 'repeat#check')?.choices.map(
      ({ ref }) => ref,
    ),
  ).toEqual(['first#step-1', 'first#step-2', 'first#step-3', 'repeat#step-1']);
});

it('selects the second request when exploring a confirmation of the second call', () => {
  const document = createDesktopStoryFixture();
  document.stories.push({
    id: 'orders',
    type: 'story',
    title: '两组采购',
    inputs: {},
    provenance: 'simulation',
    scenes: ['a', 'b'].map((id) => ({
      id,
      title: id,
      steps: [{ kind: 'reference', id, storyRef: 'procurement', bindings: {} }],
    })),
  });
  const { state, sources } = reader(document, 'orders', 'b#step-3');
  const scope = alternativeScope(state, sources, 'b#step-3')!;
  expect(scope.requests[scope.selected]?.ref).toBe('b#step-2');
});

it('exposes an inherited receipt and the concrete return rather than the unbound slot', () => {
  const { model } = createFinanceReplayFixture('shared');
  const { state, sources } = reader(model, 'accounting', 'root#finance-slot');
  const refs = alternativeScope(
    state,
    sources,
    'root#finance-slot',
  )!.choices.map(({ ref }) => ref);
  expect(refs).toContainEqual(expect.stringMatching(/payment#request$/));
  expect(refs.at(-1)).toMatch(/finance#return$/);
  expect(refs).not.toContain('root#finance-slot');
});

const draft: BranchFields = {
  condition: '付款未完成',
  disposition: '收款方核对金额。',
  trigger: '',
  asOf: '',
  continuation: '',
  bindings: {},
};

function branchAt(document: DomainModelDocument, id: string, ref: string) {
  const { state, sources } = reader(document, id, ref);
  const { base, others } = alternativeCatalog(state, id);
  const context = branchContext(state, base, others, sources.focused!);
  function save(fields: BranchFields) {
    const { upsert } = branchStory(state, context, fields);
    state.session.dispatch({
      operator: 'upsert_stories',
      input: { storySources: { upsert } },
    });
    const model = state.session.getDocument();
    const api = installDesktopApi({ storySource: () => ({ document: model }) });
    const flowId = upsert[0]!.id;
    const verify = () =>
      api.story.verify({ rootPath: '/project', revision: 1, flowId });
    return { model, verify, flowId, story: upsert[0]! };
  }
  return { context, save };
}

it('keeps the exact second prefix and binds only live, typed outputs from that occurrence', async () => {
  const model = createCatalogModel();
  const [source] = authoredStories(model);
  const [create, add] = source!.scenes[0]!.steps;
  if (create?.kind !== 'operation' || add?.kind !== 'operation')
    throw Error('Missing publisher');
  applyStoryCatalog(model, [
    source!,
    {
      type: 'story',
      id: 'twice',
      title: '两次出版',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '出版',
          steps: ['one', 'two'].map((id) => ({
            kind: 'reference',
            id,
            storyRef: 'publish',
            bindings: {},
          })),
        },
      ],
    },
    {
      type: 'story',
      id: 'append',
      title: '追加章节',
      inputs: { book: create.objectRef },
      scenes: [
        {
          id: 'main',
          title: '追加章节',
          steps: [{ ...add, parentRef: 'input.book' }],
        },
      ],
    },
  ]);
  const { context, save } = branchAt(model, 'twice', 'two#new');
  const fields = { ...draft, continuation: 'append' };
  for (const book of ['two#add', 'two#release', 'one#add'])
    expect(() => save({ ...fields, bindings: { book } })).toThrow(/绑定输入/);
  expect(context.rows.map(({ ref }) => ref)).toEqual([
    'one#new',
    'one#add',
    'one#release',
    'two#new',
  ]);
  const result = save({ ...fields, bindings: { book: 'two#new' } });
  const plan = storyExecutionPlan(result.model, result.flowId)!;
  expect(plan.rows.at(-1)?.parentRef).toBe(plan.rows[3]!.ref);
  expect(await result.verify()).toMatchObject({ status: 'passed' });
});

it('excludes a deleted parent, its child and rejected writes, but preserves live results after a rejected delete', () => {
  const model = createCatalogModel();
  const source = model.stories[0]!.scenes[0]!;
  const create = source.steps[0]!;
  if (create.kind !== 'operation') throw Error('Expected creation');
  const remove = {
    id: 'delete',
    activity: '删除',
    kind: 'operation' as const,
    operation: { action: 'delete' as const },
    targetRef: 'new',
    actorRef: create.actorRef,
    objectRef: create.objectRef,
  };
  source.steps.splice(
    2,
    1,
    { ...remove, id: 'denied', expect: { '$.status': 403 } },
    remove,
  );
  const denied = branchAt(model, 'publish', 'publish#denied').context;
  expect(denied.outputs.map(({ ref }) => ref)).toEqual([
    'publish#new',
    'publish#add',
  ]);
  expect(denied.rejections).toContainEqual(
    expect.objectContaining({ status: 403 }),
  );
  expect(branchAt(model, 'publish', 'publish#delete').context.outputs).toEqual(
    [],
  );
});

it('uses a modeled breach, checks its clock and does not duplicate the normal tail', async () => {
  const document = createDesktopStoryFixture();
  const parent = issuanceFacts(document)[0]!;
  const asOf = '2026-11-12T09:00:00Z';
  const anchor = { storyId: parent.id, stepId: parent.steps[1]!.id, asOf };
  const model = createModelSession({ document }).dispatch({
    operator: 'grow_fulfillment',
    input: {
      contractContextRef: parent.primaryContextRef,
      breachOutcomes: [
        {
          requestRef: parent.steps[1]!.workObjectRef,
          condition: '未按时交付',
          breachRule: deliveryTimeoutRule,
          forkSource: anchor,
          outcome: {
            kind: 'terminal',
            terminalRemedyKind: 'arbitration',
            handoff: {
              key: 'evidence.arbitration',
              name: 'Arbitration',
              label: '仲裁移交',
            },
          },
        },
      ],
    },
  }).document;
  const { save } = branchAt(model, 'procurement', 'procurement#step-2');
  const remedy = issuanceFacts(model).find(
    ({ kind }) => kind === 'breach_branch',
  )!;
  const fields = {
    ...draft,
    condition: '超时未交付',
    continuation: remedy.id,
    trigger: deliveryTimeoutRule.id,
  };
  expect(() => save({ ...fields, trigger: 'other' })).toThrow(/触发规则/);
  expect(() => save({ ...fields, asOf: '2026-11-13T00:00:00Z' })).toThrow(
    /分叉时间/,
  );
  const result = save({ ...fields, asOf });
  expect(result.story.forkedFrom).toEqual({
    ...anchor,
    reason: fields.condition,
    triggerRuleRef: fields.trigger,
  });
  expect(
    storyExecutionPlan(result.model, result.flowId)?.rows.map(
      ({ entityRef }) => entityRef,
    ),
  ).toEqual([
    parent.steps[0]!.workObjectRef,
    parent.steps[1]!.workObjectRef,
    remedy.steps[0]!.workObjectRef,
  ]);
  expect(await result.verify()).toMatchObject({ status: 'passed' });
});

it('compiles and rehearses an existing guard counterexample at its own cutoff, not the successful operation', async () => {
  const model = createCatalogModel();
  const rule = fixtureRuleOfKind(
    model.rules.find(({ id }) => id === 'has-content'),
    'invariant',
  );
  rule.counterexamples = [
    {
      id: 'early',
      title: '出版时没有章节',
      storyId: 'publish',
      atStepId: 'release',
      basedOn: ['new'],
    },
  ];
  expect(branchAt(model, 'publish', 'publish#new').context.rejections).toEqual(
    [],
  );
  const { save } = branchAt(model, 'publish', 'publish#release');
  const result = save({ ...draft, trigger: 'has-content/early' });
  expect(await result.verify()).toMatchObject({ status: 'passed' });
  const { projection } = await projectDeliverables(result.model, {
    openapi: true,
    tests: true,
  });
  const flow = projection.flows.find(({ id }) => id === result.flowId)!;
  expect(
    flow.steps
      .filter(({ route }) => route.method !== 'GET')
      .map(({ status }) => status),
  ).toEqual([201, 409]);
  expect(flow.steps.at(-1)!.assertions).toMatchObject({
    '$.failedRuleRef': rule.id,
    '$.code': 'invariant.violated',
  });
});

it('requires new approval after a revision change and creates a separate simulated variant of a record', async () => {
  const document = createDesktopStoryFixture();
  const { state, sources } = reader(
    document,
    'procurement',
    'procurement#step-2',
  );
  const original = authoredStories(document);
  let revision = 1;
  const requestEdit = vi.fn(
    async (command: Parameters<typeof state.session.dispatch>[0]) => {
      state.session.dispatch(command);
      revision++;
      return true;
    },
  );
  const session: Pick<
    EditorSessionState['session'],
    'getDocument' | 'isDocumentLocked' | 'requestEdit' | 'revision'
  > = {
    getDocument: state.session.getDocument,
    isDocumentLocked: state.session.isDocumentLocked,
    requestEdit,
    revision: () => revision,
  };
  const client = new QueryClient();
  const view = () => (
    <QueryClientProvider client={client}>
      <StoryAlternatives
        state={{
          ...state,
          session,
          persistenceRevision: revision,
          persistenceId: 'session',
          rootPath: '/project',
          runtimeConnected: true,
          reloadError: null,
          persistence: { kind: 'persisted' },
        }}
        modeling={{ modelActionsBlocked: false } as EditorModeling}
        sources={sources}
        line={sources.focused!}
        onClose={vi.fn()}
      />
    </QueryClientProvider>
  );
  installDesktopApi({ storySource: () => ({ document }) });
  const { rerender } = render(view());
  const preview = () => {
    fireEvent.click(screen.getByRole('button', { name: '补充分支' }));
    expect(screen.getByText(/分叉位置 · .*第 2 步/)).toBeVisible();
    const trigger = screen.getByRole('combobox', { name: '触发规则' });
    chooseOption(trigger, /完成 ·/);
    const next = screen.getByRole('combobox', { name: '接续故事' });
    expect(next).toHaveTextContent('选择接续故事');
    expect(next).toHaveAccessibleDescription(
      '此业务边界内没有可接续的故事。选择「不绑定规则」可只记录分支叙述。',
    );
    expect(screen.getByRole('button', { name: '预览分支' })).toBeDisabled();
    chooseOption(trigger, '不绑定规则');
    expect(screen.getByText(/仅叙述，不新增/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('分支条件'), {
      target: { value: '无法交货' },
    });
    fireEvent.change(screen.getByLabelText(/处置叙述/), {
      target: { value: '采购方联系供货方。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预览分支' }));
    expect(screen.getByRole('button', { name: '确认添加分支' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /允许本次修改模型/ }));
  };
  preview();
  revision++;
  fireEvent.click(screen.getByRole('button', { name: '确认添加分支' }));
  expect(requestEdit).not.toHaveBeenCalled();
  rerender(view());
  preview();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认添加分支' }));
  });
  expect(requestEdit).toHaveBeenCalledWith(expect.anything(), {
    expectedRevision: 2,
  });
  const stories = authoredStories(state.session.getDocument());
  expect(stories).toEqual(expect.arrayContaining(original));
  expect(stories.find(({ title }) => title === '无法交货')).toMatchObject({
    provenance: 'simulation',
    tags: ['variation:procurement'],
    scenes: [
      {
        steps: [
          expect.objectContaining({ kind: 'narrative' }),
          { kind: 'narrative', id: 'disposition', text: '采购方联系供货方。' },
        ],
      },
    ],
  });
});
