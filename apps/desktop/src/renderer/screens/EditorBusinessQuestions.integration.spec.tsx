import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { issueScene } from '@evidence/model-core/testing';
import { storyExecutionPlan } from '@evidence/model-core';
import { aiConfigStatus } from '@evidence/desktop-testing/desktopApi';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import { previewDelivery } from '@evidence/runtime';
import type { RuleAST } from '@evidence/schema';
import {
  createReadyChainStoryFixture,
  commandPatch,
  readyProject,
} from '../../../tests/editorScreenFixture';
import {
  captureRuntimeEvents,
  spyModelingRequests,
} from '../../../tests/modelingFixture';
import { openProcurementReview } from '../../../tests/fulfillmentReview';
import { EditorScreen } from './EditorScreen';

const workspace = '/models/procurement';
const model = createDesktopStoryFixture();
const key = `evidence.businessDiscussions.v1:${JSON.stringify([workspace, model.manifest.id])}`;

afterEach(() => {
  localStorage.removeItem(key);
  sessionStorage.removeItem('modeling-task:editor');
});

it('EX09 defers and records an unresolved business answer, then checks it in a separate read-only turn', async () => {
  const fixture = createDesktopStoryFixture();
  fixture.relationships = fixture.relationships.filter(
    ({ id }) => id !== 'relation.confirmation-references-request',
  );
  const [story] = fixture.stories;
  const request = issueScene(story!).steps[1]!;
  const api = readyProject(fixture);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath={workspace} />);
  await openProcurementReview();
  await screen.findByRole('navigation', { name: '故事导航' });
  fireEvent.click(screen.getByRole('button', { name: '完整清单' }));
  const questionText = '「交付请求」超过约定期限仍未履行时，双方如何处理？';
  const row = async () => {
    const inbox = within(
      await screen.findByRole('dialog', { name: '审阅收件箱' }),
    );
    return within((await inbox.findByText(questionText)).closest('li')!);
  };
  const dialog = () =>
    screen.findByRole('dialog', { name: '业务问题 · 履约请求未记录异常处置' });
  fireEvent.click((await row()).getByRole('button', { name: /^回答/ }));
  fireEvent.click(within(await dialog()).getByRole('button', { name: '关闭' }));
  const restored = (await row()).getByRole('button', { name: /^回答/ });
  await waitFor(() => expect(restored).toHaveFocus());
  fireEvent.click(restored);
  fireEvent.click(
    within(await dialog()).getByRole('button', { name: '稍后讨论' }),
  );
  await waitFor(async () =>
    expect((await row()).getByText(/稍后讨论$/)).toBeVisible(),
  );
  expect(requests.starts).toHaveLength(0);
  fireEvent.click((await row()).getByRole('button', { name: /^继续回答/ }));
  const answer = '超过交付期三天仍未收到货物时，由供货方退款。';
  const pending = within(await dialog());
  fireEvent.change(pending.getByRole('textbox', { name: /^回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(pending.getByRole('button', { name: '记录回答' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', {
        name: '业务问题 · 履约请求未记录异常处置',
      }),
    ).not.toBeInTheDocument(),
  );
  expect(api.calls.persistence).toHaveLength(0);
  expect(requests.starts).toHaveLength(0);

  expect((await row()).getByText(/已回答 · 异常仍待处理/)).toBeVisible();
  fireEvent.click((await row()).getByRole('button', { name: /^查看回答/ }));
  const saved = within(await dialog());
  expect(saved.getByRole('textbox', { name: /^回答/ })).toHaveValue(answer);
  fireEvent.click(saved.getByRole('button', { name: '向 AI 核对' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'R',
    selection: { flowId: story!.id, stepRef: `${story!.id}#${request.id}` },
    action: {
      kind: 'prompt',
      text: expect.stringContaining(answer),
      review: {
        revision: api.agentMock.liveModel()!.revision,
        target: {
          kind: 'gap',
          id: `dead_end_request:${request.objectRef}`,
          entityIds: [request.objectRef],
        },
      },
    },
  });
  expect(api.calls.persistence).toHaveLength(0);
});

it('records a local business answer without an AI service or a disabled AI review prompt', async () => {
  const fixture = createDesktopStoryFixture();
  fixture.relationships = fixture.relationships.filter(
    ({ id }) => id !== 'relation.confirmation-references-request',
  );
  const api = readyProject(fixture);
  vi.spyOn(api.aiConfig, 'getStatus').mockResolvedValue(
    aiConfigStatus({ isConfigured: false }),
  );
  const requests = spyModelingRequests(api);
  render(
    <AiConfigurationProvider>
      <EditorScreen rootPath={workspace} />
    </AiConfigurationProvider>,
  );
  await openProcurementReview();
  const inbox = within(screen.getByRole('region', { name: '待讨论' }));
  fireEvent.click(
    inbox.getByRole('button', { name: /^待讨论 /, expanded: false }),
  );
  const row = (
    await inbox.findByText('「交付请求」超过约定期限仍未履行时，双方如何处理？')
  ).closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: /^回答/ }));
  const dialog = within(
    await screen.findByRole('dialog', {
      name: '业务问题 · 履约请求未记录异常处置',
    }),
  );
  expect(dialog.queryByText(/向 AI 核对/)).toBeNull();
  expect(dialog.queryByRole('button', { name: '按此修订' })).toBeNull();
  expect(dialog.getByRole('button', { name: '配置 AI' })).toBeEnabled();
  expect(dialog.getByRole('button', { name: '定位依据' })).toBeEnabled();
  const answer = '到期后仍需继续交付。';
  fireEvent.change(dialog.getByRole('textbox', { name: /^回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(dialog.getByRole('button', { name: '记录回答' }));
  await waitFor(async () =>
    expect(
      (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
        .decisions,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: answer })]),
    ),
  );
  expect(requests.starts).toHaveLength(0);
  expect(api.calls.persistence).toHaveLength(0);
});

it.each([
  ['不知道', 'investigate'],
  ['公司还没规定', 'undecided'],
  ['财务和销售各执一词', 'conflict'],
  ['只这笔按回款', 'instance'],
] as const)(
  'Q03–Q04 keeps %s as local knowledge without enabling a shared request edit',
  async (answer, meaning) => {
    const { api, dialog, requests } = await openException();
    fireEvent.change(dialog.getByRole('textbox', { name: /^回答/ }), {
      target: { value: answer },
    });
    expect(dialog.getByRole('button', { name: '按此修订' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: '记录回答' }));
    await waitFor(async () =>
      expect(
        (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
          .decisions,
      ).toContainEqual(expect.objectContaining({ text: answer, meaning })),
    );
    expect(requests.starts).toEqual([]);
    expect(api.calls.persistence).toEqual([]);
  },
);

const deliveryQuestion = '「交付请求」超过约定期限仍未履行时，双方如何处理？';
async function openException(withNarrative = false) {
  const fixture = createReadyChainStoryFixture();
  if (withNarrative) {
    const story = fixture.stories[0]!;
    fixture.stories = [story];
    story.inputs = { contract: issueScene(story).steps[0]!.objectRef };
    story.scenes[0]!.steps.unshift({
      kind: 'narrative',
      id: 'opening',
      text: '第一句交代业务背景。',
    });
    expect(storyExecutionPlan(fixture, story.id)?.route).toBe('scenes');
  }
  const api = readyProject(fixture);
  const emit = captureRuntimeEvents(api);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath={workspace} />);
  await openProcurementReview();
  fireEvent.click(await screen.findByRole('button', { name: '完整清单' }));
  const inbox = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  const row = (await inbox.findByText(deliveryQuestion)).closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: /^回答/ }));
  const dialog = within(
    await screen.findByRole('dialog', { name: /业务问题 · 履约请求/ }),
  );
  return { fixture, api, emit, requests, dialog };
}

it('locates the request and returns to the same row in the inbox', async () => {
  const { dialog } = await openException();
  fireEvent.click(dialog.getByRole('button', { name: '定位依据' }));
  fireEvent.click(await screen.findByRole('button', { name: '返回审阅记录' }));
  const list = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  const row = (await list.findByText(deliveryQuestion)).closest('li')!;
  await waitFor(() =>
    expect(within(row).getByRole('button', { name: /^回答/ })).toHaveFocus(),
  );
});

it('keeps the unsaved text and starts no edit when local storage fails', async () => {
  const { dialog, requests, api } = await openException();
  const input = dialog.getByRole('textbox', { name: /回答/ });
  fireEvent.change(input, { target: { value: '逾期协商' } });
  const write = vi.spyOn(api.projects, 'discussion');
  const original = write.getMockImplementation()!;
  write.mockImplementation(async (root, action) => {
    if (action.kind === 'record') {
      write.mockImplementation(original);
      throw Error('quota');
    }
    return original(root, action);
  });
  try {
    fireEvent.click(dialog.getByRole('button', { name: '按此修订' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('未能发起修订');
    expect(input).toHaveValue('逾期协商');
    expect(requests.starts).toEqual([]);
    expect(api.calls.persistence).toEqual([]);
  } finally {
    write.mockRestore();
  }
  fireEvent.click(dialog.getByRole('button', { name: '记录回答' }));
  await waitFor(async () =>
    expect(
      (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
        .decisions,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: '逾期协商' })]),
    ),
  );
});

it('does not launch the edit after leaving the window while recording the answer', async () => {
  const { api, dialog, requests } = await openException(true);
  const gate = Promise.withResolvers<void>();
  const original = api.projects.discussion;
  const write = vi.spyOn(api.projects, 'discussion');
  write.mockImplementation(async (root, command) => {
    if (command.kind === 'record') await gate.promise;
    return original(root, command);
  });
  const answer = '到期后仍需继续交付。';
  fireEvent.change(dialog.getByRole('textbox', { name: /回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(dialog.getByRole('button', { name: '按此修订' }));
  fireEvent.blur(window);
  gate.resolve();
  expect(await dialog.findByRole('alert')).toHaveTextContent('未能发起修订');
  expect(dialog.queryByText(/另一窗口已更新此问题/)).toBeNull();
  expect(requests.starts).toEqual([]);
  expect(
    (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
      .decisions,
  ).toContainEqual(expect.objectContaining({ text: answer }));
});

it.each(['denied', 'saved', 'partial', 'failed', 'moved', 'changed'] as const)(
  'EX10 retains the answer and rechecks the persisted request after %s',
  async (outcome) => {
    const { api, fixture, requests, emit, dialog } = await openException(true);
    const decide = vi
      .spyOn(api.projects, 'decideModeling')
      .mockResolvedValue(true);
    const answer = '到期后仍需继续交付。';
    const step = fixture.stories[0]!.scenes[0]!.steps[2]!;
    if (step.kind !== 'operation' || !('objectRef' in step))
      throw Error('Missing request operation');
    const subjectRef = step.objectRef;
    fireEvent.change(dialog.getByRole('textbox', { name: /回答/ }), {
      target: { value: answer },
    });
    fireEvent.click(dialog.getByRole('button', { name: '按此修订' }));
    await waitFor(() => expect(requests.starts).toHaveLength(1));
    expect(
      (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
        .decisions,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: answer })]),
    );
    const { taskId, turnId, handle } = requests.starts[0]!;
    const revision = api.agentMock.liveModel()!.revision;
    const base = { revision, digest: 'a'.repeat(64) };
    expect(requests.starts[0]).toMatchObject({
      mode: 'W',
      selection: {
        flowId: fixture.stories[0]!.id,
        stepRef: storyExecutionPlan(fixture, fixture.stories[0]!.id)?.rows.find(
          ({ stepId }) => stepId === step.id,
        )?.ref,
      },
      action: {
        kind: 'prompt',
        text: expect.stringContaining(answer),
        review: {
          revision,
          target: {
            kind: 'gap',
            id: `dead_end_request:${subjectRef}`,
            entityIds: [subjectRef],
          },
        },
      },
    });
    let sequence = 0;
    const publish = (...events: object[]) =>
      act(() => {
        for (const event of events)
          emit({
            type: 'modeling',
            sessionId: handle,
            data: {
              event: {
                version: 1,
                taskId,
                turnId,
                base,
                sequence: ++sequence,
                ...event,
              },
            },
          });
      });
    const done = {
      kind: 'task.finished',
      status: 'blocked',
      saved: false,
      verified: false,
    };
    const operationId = crypto.randomUUID();
    const proposalRef = { kind: 'proposal', id: 'request-change' };
    const digest = 'b'.repeat(64);
    if (outcome === 'failed') {
      publish(
        { kind: 'task.started', mode: 'W' },
        { ...done, status: 'failed' },
      );
      expect(await screen.findByText(/操作中断了。/)).toBeVisible();
    } else {
      publish(
        {
          kind: 'task.blocked',
          reason: 'approval',
          operationId,
          proposal: {
            operationId,
            base,
            digest,
            expires: Date.now() + 60000,
            proposalRef,
            diff: [],
            impact: [],
          },
        },
        done,
      );
      if (outcome === 'moved' || outcome === 'changed') {
        const approve = await screen.findByRole('button', {
          name: '批准本次修改',
        });
        expect(approve).toBeEnabled();
        if (outcome === 'moved') {
          const steps = screen.getByRole('region', { name: '业务故事' });
          fireEvent.click(
            steps.querySelector(
              '[data-story-step="1"] [data-story-step-toggle]',
            )!,
          );
          fireEvent.click(
            steps.querySelector(
              '[data-story-step="2"] [data-story-step-toggle]',
            )!,
          );
        } else {
          act(() =>
            api.agentMock.commitPatch(
              commandPatch(fixture, {
                operator: 'mutate_rules',
                input: {
                  upsert: [
                    {
                      rule: {
                        type: 'rule',
                        kind: 'breach',
                        id: 'rule.newer',
                        label: '独立版本',
                        description: '在另一个编辑中保存的新版本',
                        contextRef: fixture.stories[0]!.contextRef!,
                        resultType: 'bool',
                        trigger: { event: 'on_deadline', subjectRef },
                        bindings: {},
                        expression: 'false',
                      },
                    },
                  ],
                },
              }),
            ),
          );
        }
        await waitFor(() => {
          const current = screen.queryByRole('button', {
            name: '批准本次修改',
          });
          if (current) expect(current).toBeDisabled();
          else expect(approve).not.toBeInTheDocument();
        });
        expect(decide).not.toHaveBeenCalled();
        return;
      }
      const confirm = await screen.findByRole('button', {
        name: outcome === 'denied' ? '拒绝本次修改' : '批准本次修改',
      });
      expect(api.calls.persistence).toHaveLength(0);
      expect(decide).not.toHaveBeenCalled();
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(decide).toHaveBeenCalledWith(handle, taskId, {
          approved: outcome !== 'denied',
          proposalRef,
          digest,
        }),
      );
      if (outcome === 'denied') {
        publish(
          {
            kind: 'task.blocked',
            reason: 'denied',
            code: 'proposal.rejected',
            operationId,
          },
          done,
        );
        expect(await screen.findByText(/已拒绝此项修改/)).toBeVisible();
      } else {
        const rule: RuleAST = {
          type: 'rule',
          kind: 'breach',
          id: 'rule.continue',
          label: outcome === 'partial' ? '已逾期' : '到期后继续交付',
          description: answer,
          contextRef: fixture.stories[0]!.contextRef!,
          resultType: 'bool',
          trigger: { event: 'on_deadline', subjectRef },
          bindings:
            outcome === 'partial'
              ? {
                  asOf: { type: 'timestamp' },
                  request: { ref: subjectRef },
                }
              : {},
          expression:
            outcome === 'partial' ? 'asOf > request.expired_at' : 'false',
        };
        const saved = { ...base, revision: revision + 1 };
        act(() => {
          api.agentMock.commitPatch(
            commandPatch(fixture, {
              operator: 'mutate_rules',
              input: { upsert: [{ rule }] },
            }),
          );
        });
        publish(
          {
            kind: 'model.committed',
            operationId,
            base: saved,
            checkpoint: { kind: 'checkpoint', id: 'changed' },
            changes: [{ kind: 'rule', id: rule.id }],
            checks: [],
          },
          { ...done, status: 'completed', base: saved, saved: true },
        );
        expect(
          await screen.findByRole('button', {
            name: outcome === 'partial' ? '待讨论 1' : '待讨论 0',
          }),
        ).toBeVisible();
        expect(api.calls.persistence[0]?.document.rules).toContainEqual(
          expect.objectContaining({ id: rule.id }),
        );
      }
    }
    fireEvent.click(
      await screen.findByRole('button', { name: '返回审阅记录' }),
    );
    const inbox = within(
      await screen.findByRole('dialog', { name: '审阅收件箱' }),
    );
    if (outcome === 'saved') {
      const history = (await inbox.findByText(deliveryQuestion)).closest('li')!;
      fireEvent.click(
        within(history).getByRole('button', { name: /^查看记录/ }),
      );
      expect(
        await screen.findByText(
          '原问题不在当前检查结果中。历史回答不等于复核通过。',
        ),
      ).toBeVisible();
    } else if (outcome === 'partial') {
      const row = (await inbox.findByText(/出现「已逾期」时/)).closest('li')!;
      fireEvent.click(within(row).getByRole('button', { name: /^回答/ }));
      const pending = within(
        await screen.findByRole('dialog', { name: /业务问题 · 履约请求/ }),
      );
      expect(pending.getByText(/历史回答/)).toHaveTextContent(answer);
      expect(pending.getByRole('textbox', { name: /回答/ })).toHaveValue('');
    } else {
      const row = (await inbox.findByText(deliveryQuestion)).closest('li')!;
      expect(row).toHaveTextContent('已回答 · 异常仍待处理');
      fireEvent.click(within(row).getByRole('button', { name: /^查看回答/ }));
      const restored = within(
        await screen.findByRole('dialog', { name: /业务问题 · 履约请求/ }),
      );
      expect(restored.getByRole('textbox', { name: /回答/ })).toHaveValue(
        answer,
      );
      expect(api.calls.persistence).toHaveLength(0);
    }
    expect(
      (await api.projects.discussion(workspace, { kind: 'read' })).snapshot
        .decisions,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: answer })]),
    );
  },
);

it('Q04/Q07 offers read-only source review for the exact field without changing the preflight blocker', async () => {
  const fixture = createReadyChainStoryFixture();
  const story = fixture.stories[0]!;
  const request = issueScene(story).steps[1]!;
  delete request.values.expired_at;
  const previous = JSON.stringify([
    'step-gap',
    story.id,
    `${story.id}#${request.id}`,
    request.objectRef,
    'missing_required_input',
    'expired_at',
  ]);
  localStorage.setItem(
    key,
    JSON.stringify([
      {
        id: previous,
        fingerprint: 'old-gap',
        decision: 'answered',
        text: '原回答：查看合同附件。',
      },
    ]),
  );
  const api = readyProject(fixture);
  vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
    async (input) => ({
      success: true,
      analysis: await previewDelivery({
        ...api.agentMock.liveModel()!,
        ...input,
      }),
    }),
  );
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath={workspace} />);
  await openProcurementReview();
  const navigation = within(
    await screen.findByRole('navigation', { name: '故事导航' }),
  );
  expect(navigation.queryByRole('treeitem', { name: /采购履约流/ })).toBeNull();
  fireEvent.click(await navigation.findByRole('button', { name: '完整清单' }));
  const list = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  const sourceRow = (await list.findByText('这笔的字段值来自哪里？')).closest(
    'li',
  )!;
  fireEvent.click(within(sourceRow).getByRole('button', { name: /^回答/ }));
  const dialog = within(
    await screen.findByRole('dialog', { name: '业务问题 · 截止时间' }),
  );
  fireEvent.click(dialog.getByRole('button', { name: '向 AI 核对' }));
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'R',
    selection: { flowId: story.id, stepRef: `${story.id}#${request.id}` },
    action: {
      review: {
        target: {
          kind: 'field',
          entityId: request.objectRef,
          fieldName: 'expired_at',
        },
      },
    },
  });
  expect(api.calls.persistence).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: '返回审阅记录' }));
  const restoredInbox = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  fireEvent.click(restoredInbox.getByRole('button', { name: '关闭' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: '审阅收件箱' }),
    ).not.toBeInTheDocument(),
  );
  fireEvent.keyDown(window, { key: 'e', metaKey: true });
  const checks = within(
    await screen.findByRole('region', { name: '交付前检查' }),
  );
  const expand = checks.getByRole('button', { name: '交付前检查' });
  if (expand.getAttribute('aria-expanded') === 'false') fireEvent.click(expand);
  await waitFor(() => {
    const history = within(
      screen.getByRole('region', { name: '交付前检查' }),
    ).getByText('历史回答（未核对）：原回答：查看合同附件。');
    const row = within(history.closest('li')!);
    expect(
      row.getByText(/第 2 步的「截止时间」.*示例单据缺少必填值/),
    ).toBeVisible();
    expect(
      row.getByRole('button', { name: `定位第 ${request.sequence} 步` }),
    ).toBeEnabled();
  });
  expect(requests.starts).toHaveLength(1);
  expect(api.calls.persistence).toHaveLength(0);
});
