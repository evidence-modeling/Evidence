import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { aiConfigStatus } from '@evidence/desktop-testing/desktopApi';
import { AiConfigurationProvider } from '../state/AiConfiguration';
import { previewDelivery } from '@evidence/runtime';
import {
  createReadyChainStoryFixture,
  readyProject,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';
import { openProcurementReview } from '../../../tests/fulfillmentReview';
import { EditorScreen } from './EditorScreen';

const workspace = '/models/procurement';
const model = createDesktopStoryFixture();
const key = `evidence.businessDiscussions.v1:${JSON.stringify([workspace, model.manifest.id])}`;

afterEach(() => {
  localStorage.removeItem(key);
  sessionStorage.removeItem('modeling-task:editor');
});

it('defers and records a business answer locally, then checks it in a separate read-only turn', async () => {
  const fixture = createDesktopStoryFixture();
  fixture.relationships = fixture.relationships.filter(
    ({ id }) => id !== 'relation.confirmation-references-request',
  );
  const [story] = fixture.stories;
  const request = story!.steps[1]!;
  const api = readyProject(fixture);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath={workspace} />);
  await openProcurementReview();
  await screen.findByRole('navigation', { name: '业务故事' });
  fireEvent.click(screen.getByRole('button', { name: /需要我确认/ }));
  const questionText = '如何确认「交付请求」已履行？谁能出示完成的依据？';
  const row = async () => {
    const inbox = within(
      await screen.findByRole('dialog', { name: '审阅收件箱' }),
    );
    return within((await inbox.findByText(questionText)).closest('li')!);
  };
  const dialog = () =>
    screen.findByRole('dialog', { name: '业务问题 · 履约完成依据' });
  fireEvent.click((await row()).getByRole('button', { name: /^回答/ }));
  fireEvent.click(
    within(await dialog()).getByRole('button', { name: '稍后讨论' }),
  );
  expect((await row()).getByText(/稍后讨论$/)).toBeVisible();
  expect(requests.starts).toHaveLength(0);
  fireEvent.click((await row()).getByRole('button', { name: /^继续回答/ }));
  const answer = '由采购方核对签署的验收回单。';
  const pending = within(await dialog());
  fireEvent.change(pending.getByRole('textbox', { name: /^回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(pending.getByRole('button', { name: '记录回答' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: '业务问题 · 履约完成依据' }),
    ).not.toBeInTheDocument(),
  );
  expect(api.calls.persistence).toHaveLength(0);
  expect(requests.starts).toHaveLength(0);

  expect((await row()).getByText(/已回答$/)).toBeVisible();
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
        target: { kind: 'entity', id: request.workObjectRef },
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
  fireEvent.click(screen.getByRole('button', { name: /需要我确认/ }));
  const inbox = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  const row = (
    await inbox.findByText('如何确认「交付请求」已履行？谁能出示完成的依据？')
  ).closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: /^回答/ }));
  const dialog = within(
    await screen.findByRole('dialog', { name: '业务问题 · 履约完成依据' }),
  );
  expect(dialog.queryByText(/向 AI 核对/)).toBeNull();
  expect(dialog.getByRole('button', { name: '配置 AI' })).toBeEnabled();
  expect(dialog.getByRole('button', { name: '定位依据' })).toBeEnabled();
  const answer = '核对签收回单后确认。';
  fireEvent.change(dialog.getByRole('textbox', { name: /^回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(dialog.getByRole('button', { name: '记录回答' }));
  await waitFor(() => expect(localStorage.getItem(key)).toContain(answer));
  expect(requests.starts).toHaveLength(0);
  expect(api.calls.persistence).toHaveLength(0);
});

it('opens a real step gap from a story with no decisions and keeps its exact review target', async () => {
  const fixture = createReadyChainStoryFixture();
  const story = fixture.stories[0]!;
  const request = story.steps[1]!;
  delete request.values.expired_at;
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
    await screen.findByRole('navigation', { name: '业务故事' }),
  );
  expect(navigation.queryByRole('treeitem', { name: /采购履约流/ })).toBeNull();
  fireEvent.click(
    await navigation.findByRole('button', { name: /需要我确认/ }),
  );
  const openAnswer = async () => {
    const list = within(
      await screen.findByRole('dialog', { name: '审阅收件箱' }),
    );
    const gap = await list.findByText(/^演练还缺少「截止时间」/);
    return within(gap.closest('li')!).getByRole('button', { name: /^回答/ });
  };
  const question = async () =>
    within(
      await screen.findByRole('dialog', { name: '业务问题 · 演练数据来源' }),
    );
  fireEvent.click(await openAnswer());
  fireEvent.click((await question()).getByRole('button', { name: '关闭' }));
  const restored = await openAnswer();
  await waitFor(() => expect(restored).toHaveFocus());
  fireEvent.click(restored);
  fireEvent.click(
    (await question()).getByRole('button', { name: '向 AI 核对' }),
  );
  await waitFor(() => expect(requests.starts).toHaveLength(1));
  expect(requests.starts[0]).toMatchObject({
    mode: 'R',
    selection: { flowId: story.id, stepRef: `${story.id}#${request.id}` },
    action: {
      kind: 'prompt',
      review: {
        revision: api.agentMock.liveModel()!.revision,
        target: {
          kind: 'gap',
          id: `${story.id}-${request.sequence}-missing_required_input-expired_at`,
          entityIds: [request.workObjectRef],
        },
      },
    },
  });
  expect(api.calls.persistence).toHaveLength(0);
});
