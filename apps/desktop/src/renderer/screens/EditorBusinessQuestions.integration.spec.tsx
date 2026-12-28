import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { previewDelivery } from '@evidence/runtime';
import {
  createReadyChainStoryFixture,
  readyCanvas,
  readyProject,
  selectCanvasFlow,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';
import { EditorScreen } from './EditorScreen';

const workspace = '/models/procurement';
const model = createDesktopStoryFixture();
const key = `evidence.businessDiscussions.v1:${JSON.stringify([workspace, model.manifest.id])}`;

afterEach(() => {
  localStorage.removeItem(key);
  sessionStorage.removeItem('modeling-task:v3:editor');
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
  await readyCanvas();
  const inbox = within(await screen.findByRole('region', { name: '待讨论' }));
  fireEvent.click(inbox.getByRole('button', { name: /^待讨论/ }));
  const questionText = '如何确认「交付请求」已履行？谁能出示完成的依据？';
  const row = async () =>
    within((await inbox.findByText(questionText)).closest('li')!);

  fireEvent.click((await row()).getByRole('button', { name: /^稍后讨论/ }));
  expect(inbox.queryByText(questionText)).not.toBeInTheDocument();
  fireEvent.click(inbox.getByText(/^稍后讨论 \d+$/));
  fireEvent.click((await row()).getByRole('button', { name: /^继续回答/ }));
  const answer = '由采购方核对签署的验收回单。';
  const dialog = () =>
    screen.findByRole('dialog', { name: '业务问题 · 履约完成依据' });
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

  fireEvent.click(inbox.getByText(/^已回答 \d+$/));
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
  await readyCanvas();
  await selectCanvasFlow();
  fireEvent.click(
    await screen.findByRole('button', { name: /^业务问题 \d+ 项$/ }),
  );
  const openAnswer = async () => {
    const list = within(
      await screen.findByRole('dialog', { name: '本故事审阅清单' }),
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
