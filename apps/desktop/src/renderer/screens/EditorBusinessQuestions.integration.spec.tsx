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
  expect((await row()).getByText(/稍后讨论$/)).toBeVisible();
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
  expect(dialog.getByRole('button', { name: '配置 AI' })).toBeEnabled();
  expect(dialog.getByRole('button', { name: '定位依据' })).toBeEnabled();
  const answer = '到期后仍需继续交付。';
  fireEvent.change(dialog.getByRole('textbox', { name: /^回答/ }), {
    target: { value: answer },
  });
  fireEvent.click(dialog.getByRole('button', { name: '记录回答' }));
  await waitFor(() => expect(localStorage.getItem(key)).toContain(answer));
  expect(requests.starts).toHaveLength(0);
  expect(api.calls.persistence).toHaveLength(0);
});

it('EX12 moves a real gap to preflight, retaining historical text without applying it', async () => {
  const fixture = createReadyChainStoryFixture();
  const story = fixture.stories[0]!;
  const request = story.steps[1]!;
  delete request.values.expired_at;
  const previous = JSON.stringify([
    'step-gap',
    story.id,
    `${story.id}#${request.id}`,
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
    await screen.findByRole('navigation', { name: '业务故事' }),
  );
  expect(navigation.queryByRole('treeitem', { name: /采购履约流/ })).toBeNull();
  fireEvent.click(await navigation.findByRole('button', { name: '完整清单' }));
  const list = within(
    await screen.findByRole('dialog', { name: '审阅收件箱' }),
  );
  expect(list.queryByText(/演练还缺少/)).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: '审阅收件箱' })).toBeNull(),
  );
  fireEvent.keyDown(window, { key: 'e', metaKey: true });
  const checks = within(
    await screen.findByRole('region', { name: '交付前检查' }),
  );
  const expand = checks.getByRole('button', { name: '交付前检查' });
  if (expand.getAttribute('aria-expanded') === 'false') fireEvent.click(expand);
  const history = await checks.findByText(
    '历史回答（未核对）：原回答：查看合同附件。',
  );
  const row = within(history.closest('li')!);
  expect(
    row.getByText(/第 2 步的「截止时间」.*示例单据缺少必填值/),
  ).toBeVisible();
  expect(
    row.getByRole('button', { name: `定位第 ${request.sequence} 步` }),
  ).toBeEnabled();
  expect(requests.starts).toHaveLength(0);
  expect(api.calls.persistence).toHaveLength(0);
});
