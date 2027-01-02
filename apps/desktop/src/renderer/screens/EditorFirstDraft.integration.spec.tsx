import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorSnapshot } from '@evidence/model-session/view';
import { resolveStoryTraces } from '@evidence/model-core';
import type {
  ModelingWorkbenchEvent,
  ModelingWorkbenchStart,
} from '@evidence/protocol/modeling';
import {
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import {
  composedStory,
  createDesktopStoryFixture,
} from '@evidence/desktop-testing/story';
import { evidenceScene } from '@evidence/model-core/testing';
import type { DomainModelDocument, Story } from '@evidence/schema';
import { EditorScreen } from './EditorScreen';
import { intakeClue } from '../../businessIntake';
import {
  chooseWorkbenchAction,
  commandPatch,
  openCanvasFlowReview,
  readyCanvas,
  showBusiness,
  showEngineering,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import {
  captureRuntimeEvents,
  spyModelingRequests,
} from '../../../tests/modelingFixture';

type Commit = Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>;
type TestStart = ModelingWorkbenchStart & { handle: string };

const draftPath = '/drafts/first-story';

function fixture() {
  const document = createDesktopStoryFixture();
  const main = document.stories[0]!;
  document.stories = [];
  const root: Story = {
    ...main,
    id: 'settlement',
    title: '结算主线',
    prerequisites: [
      { storyId: main.id, alias: 'prior' },
      { storyId: main.id, alias: 'again' },
    ],
    scenes: [
      { id: 'main', title: '结算主线', steps: [evidenceScene(main).steps[0]!] },
    ],
  };
  const checkout = composedStory('checkout', '采购结算故事', root);
  return { document, main, root, checkout };
}

async function openDraft(
  draft = true,
  setup?: (document: DomainModelDocument) => void,
  initialPrompt?: string,
  seedClues: readonly string[] = [],
  priorAnswers: readonly string[] = [],
) {
  const { document, main, root, checkout } = fixture();
  setup?.(document);
  const api = installDesktopApi({
    openResult: {
      success: true,
      project: projectSummary({
        rootPath: draftPath,
        ...(draft && { draft: true }),
      }),
      document,
      issues: [],
      ...(initialPrompt && { initialPrompt, intakeAction: 'draft' as const }),
    },
  });
  let base = 0;
  for (const quote of seedClues) {
    const seeded = await api.projects.discussion(draftPath, {
      kind: 'retain',
      base,
      clue: intakeClue(quote),
    });
    base = seeded.snapshot.revision;
    if (quote === seedClues[0]) {
      for (const text of priorAnswers) {
        const saved = await api.projects.discussion(draftPath, {
          kind: 'record',
          base,
          entry: {
            id: seeded.snapshot.selected!,
            fingerprint: 'intake:1',
            decision: 'answered',
            text,
          },
        });
        base = saved.snapshot.revision;
      }
    }
  }
  const emit = captureRuntimeEvents(api);
  const modeling = spyModelingRequests(api);
  const step = vi.spyOn(api.story, 'step');
  const view = render(<EditorScreen rootPath={draftPath} />);
  await readyCanvas();
  const send = async (text: string) => {
    const expected = modeling.starts.length + 1;
    const inBusiness = screen.queryByRole('radio', {
      name: '业务视角',
      checked: true,
    });
    await showEngineering();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
    fireEvent.change(
      composer.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: text },
      },
    );
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(expected));
    const start = modeling.starts[expected - 1]!;
    expect(start.mode).toBe('W');
    if (inBusiness) showBusiness();
    return start;
  };
  const record = (start: TestStart, ...events: ModelingWorkbenchEvent[]) => {
    act(() => {
      for (const event of events)
        emit({ type: 'modeling', sessionId: start.handle, data: { event } });
    });
  };
  const save = (checkpointId: string, stories: Story[]) => {
    const { document } = api.agentMock.liveModel()!;
    act(() => {
      api.agentMock.commitPatch(
        commandPatch(document, {
          operator: 'upsert_stories',
          input: {
            storySources: { upsert: stories },
          },
        }),
        undefined,
        checkpointId,
      );
    });
  };
  return {
    api,
    main,
    root,
    checkout,
    step,
    view,
    send,
    record,
    save,
    modeling,
  };
}

function receipt(
  start: TestStart,
  target: Story,
  stepRef: string,
  revision = 1,
) {
  const envelope = {
    version: 1 as const,
    taskId: start.taskId,
    turnId: start.turnId,
    base: { revision, digest: 'a'.repeat(64) },
  };
  const commit: Commit = {
    ...envelope,
    kind: 'model.committed',
    sequence: 2,
    operationId: crypto.randomUUID(),
    checkpoint: { kind: 'checkpoint', id: crypto.randomUUID() },
    changes: [{ kind: target.type, id: 'opaque-flow' }],
    locations: {
      'opaque-flow': { kind: 'flow', flowId: target.id, title: target.title },
    },
    steps: [
      {
        ref: { kind: 'step', id: 'opaque-step' },
        location: {
          kind: 'step',
          flowId: target.id,
          stepRef,
          title: target.title,
        },
      },
    ],
    checks: [],
  };
  const started: ModelingWorkbenchEvent = {
    ...envelope,
    kind: 'task.started',
    sequence: 1,
    base: { ...envelope.base, revision: revision - 1 },
    mode: 'W',
  };
  const finished: ModelingWorkbenchEvent = {
    ...envelope,
    kind: 'task.finished',
    sequence: 3,
    status: 'completed',
    saved: true,
    verified: false,
    answer: '首稿已保存。',
  };
  return { started, commit, finished };
}

async function openNavigator() {
  await showEngineering();
  if (!screen.queryByRole('navigation', { name: '故事导航' }))
    chooseWorkbenchAction('展开流程导航');
  return within(await screen.findByRole('navigation', { name: '故事导航' }));
}

async function expectSelectedComposition(title: string) {
  const rail = await openNavigator();
  const sources = within(await rail.findByRole('region', { name: '故事' }));
  expect(
    await sources.findByRole('button', { name: title, expanded: true }),
  ).toHaveAttribute('title', title);
  return sources;
}

describe('first saved draft story', () => {
  afterEach(() => sessionStorage.removeItem('modeling-task:editor'));

  it('discusses new text without replacing or adding to the retained clue', async () => {
    const retained = '提成表和付款明细有差额。';
    const followUp = '我还不清楚差异的原因。';
    const { api, modeling } = await openDraft(true, undefined, undefined, [
      retained,
    ]);
    showBusiness();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.change(
      composer.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      {
        target: { value: followUp },
      },
    );
    fireEvent.click(composer.getByRole('button', { name: '先讨论' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      action: { kind: 'prompt', text: followUp },
    });
    const { snapshot } = await api.projects.discussion(draftPath, {
      kind: 'read',
    });
    expect(snapshot.clues.map(({ quote }) => quote)).toEqual([retained]);
    expect(snapshot.selected).toBe(snapshot.clues[0]?.id);
    expect(snapshot.decisions).toEqual([]);
  });

  it('preserves brought-in example provenance without creating a discussion clue', async () => {
    const text = '示例：签收时清点两件器材。';
    const { api, modeling } = await openDraft();
    vi.spyOn(api.projects, 'readSource').mockResolvedValue({
      text,
      version: 'source-1',
      provenance: { origin: 'example' },
    });
    showBusiness();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.change(
      composer.getByPlaceholderText('继续讲，或者告诉我哪里不对…'),
      { target: { value: text } },
    );
    fireEvent.click(composer.getByRole('button', { name: '先讨论' }));
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      action: {
        kind: 'prompt',
        text,
        intakeContext: '这是示例，不是经历或原件。',
      },
    });
    const { snapshot } = await api.projects.discussion(draftPath, {
      kind: 'read',
    });
    expect(snapshot.clues).toEqual([]);
  });

  it.each([false, true])(
    'uses the latest answer from the chosen clue even after reverting a choice (%s)',
    async (reverted) => {
      const first = '维修后归还器材，缺件不签收。';
      const other = '换一台备用机时不退回原机器。';
      const answer = '器材缺件时由仓库暂停签收。';
      const prior = '有缺件仍先签收。';
      const { api, modeling } = await openDraft(
        true,
        undefined,
        undefined,
        [first, other],
        reverted ? [answer, prior] : [],
      );
      const rail = await openNavigator();
      fireEvent.click(rail.getByRole('button', { name: '完整清单' }));
      const inbox = within(
        await screen.findByRole('dialog', { name: '审阅收件箱' }),
      );
      const rows = await inbox.findAllByText(
        '哪一笔具体经历或哪份资料可以用来核对？',
      );
      const open = rows.flatMap((row) =>
        within(row.closest('li')!).queryAllByRole('button', {
          name: reverted ? /^查看回答/ : /^回答/,
        }),
      )[0]!;
      fireEvent.click(open);
      const dialog = within(
        await screen.findByRole('dialog', { name: '业务问题 · 业务线索' }),
      );
      expect(dialog.getByText(first)).toBeVisible();
      fireEvent.change(dialog.getByRole('textbox', { name: /^回答/ }), {
        target: { value: answer },
      });
      fireEvent.click(dialog.getByRole('button', { name: '起草首稿' }));
      await waitFor(() => expect(modeling.starts).toHaveLength(1));
      const start = modeling.starts[0]!;
      expect(start).toMatchObject({
        mode: 'W',
        action: { kind: 'prompt', text: first },
      });
      if (start.action.kind !== 'prompt') throw Error('expected prompt');
      const context = start.action.intakeContext!;
      expect(context.split(answer)).toHaveLength(reverted ? 3 : 2);
      if (reverted)
        expect(context.lastIndexOf(answer)).toBeGreaterThan(
          context.indexOf(prior),
        );
      expect(start.action.intakeContext).not.toContain(other);
      expect(
        (await api.projects.discussion(draftPath, { kind: 'read' })).snapshot
          .decisions,
      ).toMatchObject(
        reverted
          ? [{ text: answer }, { text: prior }, { text: answer }]
          : [{ text: answer }],
      );
    },
  );

  it('associates the intake only with a unique story in the persisted receipt checkpoint', async () => {
    const source =
      '维修完成后归还器材。备用机不退；缺件不签收。请生成第一版故事。';
    const { api, main, step, save, record, modeling } = await openDraft(
      true,
      undefined,
      source,
    );
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    const start = modeling.starts[0]!;
    expect(start.mode).toBe('W');
    expect(start.action).toMatchObject({
      kind: 'prompt',
      text: source,
      intakeContext: expect.stringContaining('simulation'),
    });
    const { started, commit, finished } = receipt(
      start,
      main,
      `${main.id}#${evidenceScene(main).steps[0]!.id}`,
    );
    record(start, started, commit, finished);
    const read = async () =>
      (await api.projects.discussion(draftPath, { kind: 'read' })).snapshot;
    const before = await read();
    expect(before.clues[0]?.result).toBeUndefined();
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id }),
    );
    save(commit.checkpoint.id, [main]);
    await waitFor(async () =>
      expect((await read()).clues[0]).toMatchObject({
        id: before.selected,
        result: {
          storyId: main.id,
          checkpointId: commit.checkpoint.id,
          revision: commit.base.revision,
        },
      }),
    );
  });

  it('waits for the saved checkpoint and selects the receipt story rather than the first story in the model', async () => {
    const { api, main, root, save, step, send, record } = await openDraft();
    const start = await send('按采购结算场景创建首稿');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    record(start, started, commit, finished);
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id }),
    );
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    const input = composer.getByPlaceholderText('继续讲，或者告诉我哪里不对…');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '接下来核对付款' } });

    const unrelated = { ...root, prerequisites: [] };
    save(commit.checkpoint.id, [unrelated, main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: main.id, stepRef }),
      ),
    );
    expect(screen.getByText('按采购结算场景创建首稿')).toBeVisible();
    expect(screen.getByText('首稿已保存。')).toBeVisible();
    expect(input).toHaveValue('接下来核对付款');
    expect(input).toHaveFocus();
    const rail = await openNavigator();
    const tree = within(rail.getByRole('region', { name: '故事' }));
    expect(
      await tree.findByRole('button', { name: '采购履约流', expanded: true }),
    ).toBeVisible();
    expect(tree.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      /02 发起/,
    );
    const snapshot = (await api.projects.request(
      start.handle,
      'workspace.snapshot',
    )) as { data: EditorSnapshot };
    expect(snapshot.data.checkpoints.map(({ turnId }) => turnId)).toEqual([
      commit.checkpoint.id,
    ]);
  });

  it('opens a composed story at the exact committed occurrence when the document arrives first', async () => {
    const { api, main, root, checkout, save, step, send, record } =
      await openDraft();
    const start = await send('组合采购和结算故事');
    const checkpointId = crypto.randomUUID();
    save(checkpointId, [main, root, checkout]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: main.id }),
      ),
    );
    const document = api.agentMock.liveModel()!.document;
    const composed = resolveStoryTraces(document).find(
      ({ flowId }) => flowId === checkout.id,
    )!;
    const matches = composed.steps.filter(
      ({ storyId, stepId }) =>
        storyId === main.id && stepId === evidenceScene(main).steps[0]!.id,
    );
    expect(matches).toHaveLength(2);
    const stepRef = matches[1]!.ref;
    const { started, commit, finished } = receipt(start, checkout, stepRef);
    commit.checkpoint.id = checkpointId;
    commit.changes.unshift({ kind: 'story', id: 'also-created-story' });
    commit.locations!['also-created-story'] = {
      kind: 'flow',
      flowId: main.id,
      title: main.title,
    };
    record(start, started, commit, finished);

    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: checkout.id, stepRef }),
      ),
    );
    const sources = await expectSelectedComposition(checkout.title);
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[aria-current="step"][data-story-step-key]'),
    ).toHaveAttribute('data-story-step-key', stepRef);
    const tree = within(screen.getByRole('region', { name: '故事' }));
    const manual = await tree.findByRole('button', { name: '采购履约流' });
    fireEvent.click(manual);
    record(start, commit, finished);
    expect(manual).toHaveAttribute('aria-current', 'page');
    const next = await send('更新结算故事名称');
    expect(next.selection?.flowId).toBe(main.id);
    expect(screen.getByText('组合采购和结算故事')).toBeVisible();
    const renamed = { ...checkout, title: '更新后的采购结算故事' };
    const edit = receipt(next, renamed, stepRef, 2);
    save(edit.commit.checkpoint.id, [renamed]);
    record(next, edit.started, edit.commit, edit.finished);
    expect(
      await sources.findByRole('button', {
        name: renamed.title,
        expanded: false,
      }),
    ).toHaveAttribute('title', renamed.title);
    expect(manual).toHaveAttribute('aria-current', 'page');
  });

  it('keeps a manually selected step when the first receipt arrives after the document', async () => {
    const { main, save, send, record } = await openDraft();
    const start = await send('按业务场景创建首稿');
    const stepRef = `${main.id}#${evidenceScene(main).steps[0]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    save(commit.checkpoint.id, [main]);
    await openCanvasFlowReview();
    const story = await showStoryDetails();
    const stage = screen.getByRole('region', { name: '业务故事' });
    fireEvent.click(await story.findByRole('button', { name: /发起交付请求/ }));
    await waitFor(() =>
      expect(stage.querySelector('[data-story-step="2"]')).toHaveAttribute(
        'aria-current',
        'step',
      ),
    );
    record(start, started, commit, finished);
    expect(stage.querySelector('[data-story-step="2"]')).toHaveAttribute(
      'aria-current',
      'step',
    );
  });

  it('recovers the current commit from a sequence gap without needing a duplicate receipt', async () => {
    const { api, main, save, step, send, record } = await openDraft();
    const start = await send('构建采购业务故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    const original = api.projects.request.bind(api.projects);
    api.projects.request = async (handle, method, params) => {
      if (method === 'modeling.snapshot') {
        return {
          sessionId: handle,
          revision: 1,
          data: {
            taskId: start.taskId,
            sequence: 3,
            revision: 1,
            active: false,
            events: [started, commit, finished],
          },
        } as never;
      }
      return original(handle, method, params);
    };
    record(start, started, finished);
    save(commit.checkpoint.id, [main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: main.id, stepRef }),
      ),
    );
  });

  it('prefers the fulfillment main story over an earlier pre-contract change', async () => {
    const contextRef = '3267f59a-addf-5fef-a647-8083660159dc';
    const objectRef = '6633057a-c0ed-59d5-ada0-bcabd2e9e8da';
    const { main, save, step, send, record } = await openDraft(
      true,
      (document) => {
        document.entities.push(
          {
            type: 'entity',
            category: 'context',
            kind: 'pre_contract',
            id: contextRef,
            key: 'context.enquiry',
            name: 'Enquiry',
            label: '询价',
          },
          {
            type: 'entity',
            category: 'role',
            kind: 'evidence',
            id: objectRef,
            key: 'role.quotation',
            name: 'Quotation',
            label: '报价凭证插槽',
            contextRef,
          },
        );
      },
    );
    const preContract: Story = {
      ...main,
      id: 'a-quotation',
      title: '签约前询价',
      contextRef,
      scenes: [
        {
          id: 'main',
          title: '签约前询价',
          steps: [
            {
              ...evidenceScene(main).steps[0]!,
              objectRef,
              activity: '报价',
            },
          ],
        },
      ],
    };
    const start = await send('起草从询价到履约的故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    commit.changes.unshift({ kind: 'story', id: 'a-quotation' });
    commit.locations!['a-quotation'] = {
      kind: 'flow',
      flowId: preContract.id,
      title: preContract.title,
    };
    record(start, started, commit, finished);
    save(commit.checkpoint.id, [preContract, main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: main.id, stepRef }),
      ),
    );
  });

  it('lands after an earlier entity-only save in the draft', async () => {
    const { api, main, root, checkout, save, send, record } = await openDraft();
    const start = await send('保存库存并编排采购与结算的故事');
    const earlier = receipt(start, main, 'unused');
    const { document } = api.agentMock.liveModel()!;
    act(() => {
      api.agentMock.commitPatch(
        commandPatch(document, {
          operator: 'upsert_entities',
          input: { entities: [{ ref: 'thing.inventory', label: '采购库存' }] },
        }),
        undefined,
        earlier.commit.checkpoint.id,
      );
    });
    record(start, earlier.started, {
      ...earlier.commit,
      changes: [{ kind: 'entity', id: 'inventory' }],
      locations: undefined,
      steps: undefined,
    });

    const firstStory = receipt(start, checkout, 'unresolved', 2);
    record(
      start,
      { ...firstStory.commit, sequence: 3 },
      { ...firstStory.finished, sequence: 4 },
    );
    save(firstStory.commit.checkpoint.id, [main, root, checkout]);
    await expectSelectedComposition(checkout.title);
  });

  it('uses the uniquely added composition from the checkpoint if its flow location is unavailable', async () => {
    const { main, root, checkout, save, send, record } = await openDraft();
    const start = await send('新建完整故事');
    const { started, commit, finished } = receipt(
      start,
      checkout,
      'unresolved',
    );
    delete commit.locations;
    delete commit.steps;
    record(start, started, commit, finished);
    save(commit.checkpoint.id, [main, root, checkout]);

    await expectSelectedComposition(checkout.title);
  });

  it('keeps the first-save handoff available after a failed modeling turn', async () => {
    const { api, main, save, step, send, record } = await openDraft();
    const attempt = await send('尝试建立业务故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const failed = receipt(attempt, main, stepRef);
    record(attempt, failed.started, {
      ...failed.finished,
      sequence: 2,
      status: 'failed',
      saved: false,
      answer: '无法保存。',
    });
    expect(api.calls.persistence).toHaveLength(0);
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id }),
    );

    const retry = await send('补充背景后再建立业务故事');
    const { started, commit, finished } = receipt(retry, main, stepRef);
    const offset = retry.taskId === attempt.taskId ? 2 : 0;
    record(
      retry,
      { ...started, sequence: started.sequence + offset },
      { ...commit, sequence: commit.sequence + offset },
      { ...finished, sequence: finished.sequence + offset },
    );
    save(commit.checkpoint.id, [main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: main.id, stepRef }),
      ),
    );
  });

  it('does not use a receipt from a different checkpoint at the same revision', async () => {
    const { main, save, step, send, record } = await openDraft();
    const start = await send('撰写采购故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    record(start, started, commit, finished);
    save(crypto.randomUUID(), [main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: main.id,
          stepRef: `${main.id}#${evidenceScene(main).steps[0]!.id}`,
        }),
      ),
    );
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id, stepRef }),
    );
  });

  it('does not navigate to an earlier commit delivered after undo and redo', async () => {
    const { api, main, save, step, send, record } = await openDraft();
    const start = await send('创建可撤销首稿');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    save(commit.checkpoint.id, [main]);
    await act(async () => {
      await api.projects.request(start.handle, 'model.undo', {
        operationId: crypto.randomUUID(),
        expectedRevision: 1,
      });
      await api.projects.request(start.handle, 'model.redo', {
        operationId: crypto.randomUUID(),
        expectedRevision: 2,
      });
    });
    record(start, started, commit, finished);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: main.id,
          stepRef: `${main.id}#${evidenceScene(main).steps[0]!.id}`,
        }),
      ),
    );
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id, stepRef }),
    );
  });

  it('does not follow a saved ordinary edit in a non-draft workspace', async () => {
    const { api, main, save, step, send, record } = await openDraft(false);
    const start = await send('增加一个业务故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    record(start, started, commit, finished);
    save(commit.checkpoint.id, [main]);
    await waitFor(() =>
      expect(step).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: main.id,
          stepRef: `${main.id}#${evidenceScene(main).steps[0]!.id}`,
        }),
      ),
    );
    expect(api.calls.persistence).toHaveLength(1);
    expect(step).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id, stepRef }),
    );
  });

  it('drops a receipt awaiting its document when the user changes projects', async () => {
    const { main, save, view, send, record } = await openDraft();
    const start = await send('创建原稿业务故事');
    const stepRef = `${main.id}#${evidenceScene(main).steps[1]!.id}`;
    const { started, commit, finished } = receipt(start, main, stepRef);
    record(start, started, commit, finished);

    const rootPath = '/models/another';
    const next = installDesktopApi({
      openResult: {
        success: true,
        persistenceId: 'another-editor',
        project: projectSummary({ rootPath }),
        document: createDesktopStoryFixture(),
        issues: [],
      },
    });
    const readStep = vi.spyOn(next.story, 'step');
    view.rerender(<EditorScreen rootPath={rootPath} />);
    await readyCanvas();
    save(commit.checkpoint.id, [main]);
    record(start, commit, finished);
    await waitFor(() =>
      expect(readStep).toHaveBeenCalledWith(
        expect.objectContaining({
          flowId: main.id,
          stepRef: `${main.id}#${evidenceScene(main).steps[0]!.id}`,
        }),
      ),
    );
    expect(readStep).not.toHaveBeenCalledWith(
      expect.objectContaining({ flowId: main.id, stepRef }),
    );
    expect(screen.queryByText('创建原稿业务故事')).not.toBeInTheDocument();
  });
});
