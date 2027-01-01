import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import { previewDelivery } from '@evidence/runtime';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import {
  readyProject,
  showEngineering,
  showBusiness,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';
import { EditorScreen } from './EditorScreen';

function project() {
  const doc = createDesktopStoryFixture();
  const catalog = createCatalogModel();
  doc.entities.push(...catalog.entities);
  doc.relationships.push(...catalog.relationships);
  doc.stories.push(
    {
      type: 'story',
      id: 'check-catalog',
      title: '检索出版方',
      inputs: {},
      contextRef: catalogIds.context,
      rootEntityRef: catalogIds.publisher,
      scenes: [
        {
          id: 'main',
          title: '检索出版方',
          steps: [
            {
              kind: 'operation',
              id: 'publishers',
              operation: { action: 'read', cardinality: 'many' },
              scope: 'public',
              actorRef: catalogIds.admin,
              objectRef: catalogIds.publisher,
              activity: '查找出版方',
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'order',
      title: '采购图书',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'first',
          title: '第一次订购',
          steps: [
            {
              kind: 'reference',
              id: 'lookup',
              storyRef: 'check-catalog',
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'original',
              storyRef: 'procurement',
              bindings: {},
            },
          ],
        },
        {
          id: 'repeat',
          title: '追加订购',
          steps: [
            {
              kind: 'reference',
              id: 'again',
              storyRef: 'procurement',
              bindings: {},
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'discussion',
      title: '先商量一下',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          id: 'plan',
          title: '意向',
          steps: [
            { kind: 'narrative', id: 'note', text: '我们还没有决定购买数量。' },
          ],
        },
      ],
    },
  );
  const api = readyProject(doc);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  return { api, requests };
}

describe('source story reading', () => {
  it('groups related resources without exposing system titles and keeps a repeated scene distinct in read-only discussion', async () => {
    const { api, requests } = project();
    const rail = within(
      await screen.findByRole('navigation', { name: '故事导航' }),
    );
    const acts = within(rail.getByRole('list', { name: '故事步骤' }));
    expect(acts.getAllByRole('button')).toHaveLength(7);
    expect(rail.getByRole('button', { name: '采购履约流' })).toBeVisible();
    expect(rail.getByRole('button', { name: '检索出版方' })).toBeVisible();
    const reading = within(screen.getByRole('region', { name: '故事时间线' }));
    const [first, again] = reading.getAllByRole('button', {
      name: /签署采购协议/,
    });
    fireEvent.click(first!);
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    const sources = within(reading.getByRole('group', { name: '本句依据' }));
    expect(
      sources.queryByText(/领域资源|履约凭证|查找出版方|交付请求/),
    ).toBeNull();
    expect(sources.getByRole('button', { name: '采购协议' })).toBeVisible();
    const [confirmed] = reading.getAllByRole('button', {
      name: /确认交付确认/,
    });
    fireEvent.click(confirmed!);
    expect(reading.queryByText('故事已结束')).toBeNull();
    fireEvent.click(again!);
    expect(acts.getAllByRole('button')[4]).toHaveAttribute(
      'aria-current',
      'step',
    );
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    expect(reading.queryByText('领域资源')).toBeNull();
    const receipt = reading.getByRole('article', { name: '业务单据' });
    expect(receipt.closest('[data-story-step]')).toHaveAttribute(
      'data-story-step-key',
      'again#step-1',
    );
    await showEngineering();
    expect(
      reading
        .getByRole('region', { name: '工程契约 X 光' })
        .closest('[data-story-step]'),
    ).toBe(receipt.closest('[data-story-step]'));
    showBusiness();
    expect(receipt).toBeVisible();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.change(composer.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '这里的数量呢？' },
    });
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(requests.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'order', stepRef: 'again#step-1' },
        action: {
          kind: 'prompt',
          text: expect.stringContaining('签署采购协议'),
        },
      }),
    );
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('follows only the signed agreement for the repeated request in business view', async () => {
    const { api, requests } = project();
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const [, request] = reading.getAllByRole('button', {
      name: /发起交付请求/,
    });
    fireEvent.click(request!);
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    const basis = within(reading.getByRole('group', { name: '本句依据' }));
    expect(basis.queryByText(/交付确认|领域资源|履约凭证/)).toBeNull();
    fireEvent.click(basis.getByRole('button', { name: /第 5 步.*采购协议/ }));
    expect(
      reading
        .getByRole('article', { name: '业务单据' })
        .closest('[data-story-step]'),
    ).toHaveAttribute('data-story-step-key', 'again#step-1');
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('keeps the repeated occurrence, field, scroll and manual camera in both lenses for a read-only question', async () => {
    const { api, requests } = project();
    const pane = await screen.findByRole('region', { name: '业务故事' });
    const reading = within(pane);
    await showEngineering();
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.click(composer.getByRole('radio', { name: '编辑模型' }));
    expect(
      composer.getByRole('radio', { name: '编辑模型', checked: true }),
    ).toBeVisible();
    const [, repeated] = reading.getAllByRole('button', {
      name: /发起交付请求/,
    });
    fireEvent.click(repeated!);
    expect(composer.queryByRole('radio', { name: '编辑模型' })).toBeNull();
    showBusiness();
    const field = reading.getByRole('button', { name: /^截止时间/ });
    fireEvent.click(field);
    const graph = within(
      await screen.findByRole('complementary', { name: '伴随四色图' }),
    );
    const current = graph.getByRole('group', { name: '伴随图当前句' });
    expect(current).toHaveTextContent('第 6 / 7 步');
    expect(current).toHaveTextContent('查看词条 · 截止时间');
    fireEvent.click(graph.getByRole('button', { name: /重置为 100%/ }));
    const world = document.querySelector<HTMLElement>('.react-flow__viewport')!;
    await waitFor(() => expect(world.style.transform).toContain('scale(1)'));
    const transform = world.style.transform;
    const scroll = pane.querySelector<HTMLElement>('[data-story-scroll]')!;
    scroll.scrollTop = 137;
    fireEvent.scroll(scroll);
    await showEngineering();
    expect(repeated).toHaveAttribute('aria-current', 'step');
    expect(reading.getByText('again#step-2')).toBeVisible();
    expect(
      reading
        .getByRole('button', { name: '截止时间', pressed: true })
        .closest('[data-story-field]'),
    ).toHaveAttribute('data-story-field', 'expired_at');
    expect(scroll.scrollTop).toBe(137);
    expect(graph.getByRole('button', { name: '重新跟随' })).toBeVisible();
    expect(world.style.transform).toBe(transform);
    fireEvent.click(graph.getByRole('button', { name: '概念词典' }));
    const glossary = await screen.findByRole('dialog', {
      name: '业务概念词典',
    });
    expect(
      within(glossary).getByRole('heading', { name: '截止时间' }),
    ).toBeVisible();
    fireEvent.keyDown(glossary, { key: 'Escape' });
    await waitFor(() => expect(glossary).not.toBeInTheDocument());
    showBusiness();
    expect(field).toHaveAccessibleName(/截止时间/);
    expect(field).toHaveAttribute('aria-pressed', 'true');
    expect(scroll.scrollTop).toBe(137);
    expect(world.style.transform).toBe(transform);
    fireEvent.click(graph.getByRole('button', { name: '关闭伴随图' }));
    await showEngineering();
    expect(
      screen.queryByRole('complementary', { name: '伴随四色图' }),
    ).toBeNull();
    expect(composer.queryByRole('radio', { name: '编辑模型' })).toBeNull();
    fireEvent.change(composer.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '什么时候到期？' },
    });
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(requests.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'order', stepRef: 'again#step-2' },
        action: {
          kind: 'prompt',
          text: expect.stringMatching(/截止时间.*expired_at/),
        },
      }),
    );
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('discusses the verified dictionary field without sending the previous flow selection', async () => {
    const { api, requests } = project();
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    fireEvent.click(
      reading.getAllByRole('button', { name: /签署采购协议/ })[1]!,
    );
    fireEvent.click(reading.getByRole('button', { name: /^签署时间/ }));
    fireEvent.click(reading.getByRole('button', { name: '概念词典' }));
    const glossary = within(
      await screen.findByRole('dialog', { name: '业务概念词典' }),
    );
    expect(glossary.getByRole('heading', { name: '签署时间' })).toBeVisible();
    expect(glossary.queryByText(/原故事位置.*无法恢复/)).toBeNull();
    fireEvent.click(glossary.getByRole('button', { name: '先讨论' }));
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    const send = await composer.findByRole('button', { name: '仅发送问题' });
    expect(requests.starts).toHaveLength(0);
    expect(composer.getByText(/当前词条 · 采购协议 · 签署时间/)).toBeVisible();
    expect(composer.queryByRole('radio', { name: '编辑模型' })).toBeNull();
    fireEvent.click(send);
    await waitFor(() =>
      expect(requests.starts[0]).toMatchObject({
        mode: 'R',
        action: {
          kind: 'prompt',
          text: expect.stringMatching(/signed_at.*签署时间/),
        },
      }),
    );
    expect(requests.starts[0]?.selection).toBeUndefined();
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('uses the current graph sentence for discussion without granting an edit', async () => {
    const { requests } = project();
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    fireEvent.click(
      reading.getAllByRole('button', { name: /发起交付请求/ })[1]!,
    );
    fireEvent.click(reading.getByRole('button', { name: /^截止时间/ }));
    const graph = within(
      await screen.findByRole('complementary', { name: '伴随四色图' }),
    );
    fireEvent.click(graph.getByRole('button', { name: '放大伴随图' }));
    fireEvent.click(graph.getByRole('button', { name: '先讨论' }));
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    const send = await composer.findByRole('button', { name: '仅发送问题' });
    expect(graph.getByRole('button', { name: '放大伴随图' })).toBeVisible();
    await waitFor(() => expect(composer.getByRole('textbox')).toHaveFocus());
    expect(requests.starts).toHaveLength(0);
    fireEvent.click(send);
    await waitFor(() =>
      expect(requests.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'order', stepRef: 'again#step-2' },
        action: {
          kind: 'prompt',
          text: expect.stringMatching(/发起交付请求.*截止时间/),
        },
      }),
    );
  });

  it('does not reuse a source field or graph step when moving to prose', async () => {
    const { requests } = project();
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    fireEvent.click(
      reading.getAllByRole('button', { name: /发起交付请求/ })[1]!,
    );
    fireEvent.click(reading.getByRole('button', { name: /^截止时间/ }));
    fireEvent.click(screen.getByRole('button', { name: '先商量一下' }));
    fireEvent.click(
      screen.getByRole('button', { name: '我们还没有决定购买数量。' }),
    );
    const graph = within(
      await screen.findByRole('complementary', { name: '伴随四色图' }),
    );
    expect(graph.queryByRole('group', { name: '伴随图当前句' })).toBeNull();
    expect(graph.queryByRole('button', { name: /查看词条/ })).toBeNull();
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', metaKey: true });
    const glossary = await screen.findByRole('dialog', {
      name: '业务概念词典',
    });
    expect(
      within(glossary).queryByRole('heading', {
        name: /截止时间|采购协议|交付请求/,
      }),
    ).toBeNull();
    fireEvent.keyDown(glossary, { key: 'Escape' });
    await waitFor(() => expect(glossary).not.toBeInTheDocument());
    const composer = within(screen.getByRole('region', { name: 'AI 指令' }));
    fireEvent.change(composer.getByRole('textbox', { name: '业务场景' }), {
      target: { value: '我们需要先商量什么？' },
    });
    fireEvent.click(composer.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(requests.starts[0]).toMatchObject({
        mode: 'R',
        selection: { flowId: 'discussion' },
        action: {
          kind: 'prompt',
          text: expect.stringContaining('我们还没有决定购买数量。'),
        },
      }),
    );
    expect(requests.starts[0]?.selection?.stepRef).toBeUndefined();
  });

  it('does not reuse a mismatched observation or keep a green receipt after a failed refresh', async () => {
    const { api } = project();
    const step = { sceneId: 'original', stepId: 'step-1' };
    const run = {
      storyId: 'order',
      status: 'passed' as const,
      observation: 'simulation' as const,
      passed: true,
      steps: [step],
      results: [{ ...step, result: undefined }],
      gaps: [],
    };
    vi.spyOn(api.story, 'verify')
      .mockResolvedValueOnce({
        ...run,
        results: [{ ...step, sceneId: 'again', result: undefined }],
      })
      .mockResolvedValueOnce(run)
      .mockRejectedValueOnce(new Error('无法读取模型'))
      .mockResolvedValueOnce({
        ...run,
        passed: false,
        status: 'failed',
        results: [],
        gaps: [{ code: 'assertion_failed', message: '数量与预期不符' }],
      });
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const verify = reading.getByRole('button', { name: '验证流程' });
    fireEvent.click(verify);
    expect(await reading.findByText(/验证未完成/)).toBeVisible();
    fireEvent.click(verify);
    expect(await reading.findByText(/验证通过/)).toBeVisible();
    fireEvent.click(verify);
    expect(await reading.findByText(/验证未完成：无法读取模型/)).toBeVisible();
    expect(reading.queryByText(/验证通过/)).toBeNull();
    fireEvent.click(reading.getByRole('button', { name: '重试' }));
    expect(await reading.findByText(/验证失败/)).toBeVisible();
    expect(reading.getByText('数量与预期不符')).toBeVisible();
  });

  it('runs the selected occurrence once across both lenses and verifies the whole story separately', async () => {
    const { api, requests } = project();
    const verify = vi.spyOn(api.story, 'verify');
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const [, again] = reading.getAllByRole('button', { name: /签署采购协议/ });
    fireEvent.click(again!);
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    expect(
      await reading.findByRole('region', { name: '本步验证' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: 'order', through: 'again#step-1' }),
      ),
    );
    await showEngineering();
    expect(again).toHaveAttribute('aria-current', 'step');
    expect(verify).toHaveBeenCalledOnce();
    fireEvent.click(reading.getByRole('button', { name: '验证流程' }));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    expect(verify.mock.calls[1]![0].through).toBeUndefined();
    expect(await reading.findByText(/已执行 .*7 步/)).toBeVisible();
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });
  it('keeps narrative prose readable without enabling replay, simulation or acceptance', async () => {
    const { api, requests } = project();
    fireEvent.click(await screen.findByRole('button', { name: '先商量一下' }));
    const reading = within(screen.getByRole('region', { name: '故事时间线' }));
    expect(reading.getByText('我们还没有决定购买数量。')).toBeVisible();
    expect(reading.queryByRole('button', { name: '查看依据' })).toBeNull();
    fireEvent.click(reading.getByRole('button', { name: '验证流程' }));
    expect(await reading.findByText(/故事只有叙述/)).toBeVisible();
    expect(reading.getByRole('region', { name: '流程验证' })).toHaveTextContent(
      '仅叙述',
    );
    await showEngineering();
    expect(screen.queryByRole('button', { name: '查看验收' })).toBeNull();
    expect(reading.getByText('我们还没有决定购买数量。')).toBeVisible();
    expect(reading.queryByRole('article', { name: '业务单据' })).toBeNull();
    const trigger = reading.getByRole('button', { name: '还有其他情况' });
    fireEvent.click(trigger);
    const panel = reading.getByRole('region', { name: '还有其他情况' });
    expect(panel).toHaveFocus();
    const choices = within(panel);
    expect(choices.queryByRole('button', { name: '凭证缺失' })).toBeNull();
    expect(choices.queryByRole('button', { name: '超时与违约' })).toBeNull();
    expect(
      choices.getByRole('button', { name: '补充分支', pressed: true }),
    ).toBeVisible();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(panel).not.toBeInTheDocument();
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('follows the bound occurrence rather than another write of the same type and never treats a 403 example as an observation', async () => {
    const { publisher, chapter, ops, context } = catalogIds;
    const doc = createCatalogModel({
      chapter: [
        {
          operation: 'read',
          scope: 'authorized',
          roleRefs: [ops],
          entitlementTypeRef: publisher,
          condition: 'entitlement.id == actor',
        },
      ],
    });
    doc.stories.push(
      {
        type: 'story',
        id: 'read',
        title: '查看章节',
        contextRef: context,
        rootEntityRef: publisher,
        inputs: { text: chapter, right: publisher },
        scenes: [
          {
            id: 'main',
            title: '查看章节',
            steps: [
              {
                kind: 'operation',
                id: 'view',
                operation: { action: 'read', cardinality: 'one' },
                objectRef: chapter,
                actorRef: ops,
                scope: 'authorized',
                targetRef: 'input.text',
                entitlementRef: 'input.right',
                activity: '试读正文',
                expect: { '$.status': 403 },
              },
            ],
          },
        ],
      },
      {
        type: 'story',
        id: 'checkout',
        title: '两次出版',
        provenance: 'simulation',
        inputs: {},
        scenes: [
          ...['first', 'repeat'].map((id) => ({
            id,
            title: id,
            steps: [
              {
                kind: 'reference' as const,
                id,
                storyRef: 'publish',
                bindings: {},
              },
            ],
          })),
          {
            id: 'access',
            title: '试读',
            steps: [
              {
                kind: 'reference',
                id: 'access',
                storyRef: 'read',
                bindings: { text: 'repeat#add', right: 'repeat#new' },
              },
            ],
          },
        ],
      },
    );
    readyProject(doc);
    render(<EditorScreen rootPath="/models/catalog" />);
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    expect(reading.queryByText('entitlement.id == actor')).toBeNull();
    fireEvent.click(reading.getByRole('button', { name: /试读正文/ }));
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    const basis = within(reading.getByRole('group', { name: '本句依据' }));
    expect(basis.getAllByRole('button', { name: /第 \d+ 步/ })).toHaveLength(2);
    fireEvent.click(basis.getAllByRole('button', { name: /第 \d+ 步/ })[0]!);
    expect(
      reading
        .getByRole('button', { expanded: true, name: 'new' })
        .closest('[data-story-step]'),
    ).toHaveAttribute('data-story-step-key', 'repeat#new');
    await showEngineering();
    const engineering = within(
      screen.getByRole('region', { name: '故事时间线' }),
    );
    fireEvent.click(engineering.getByRole('button', { name: /试读正文/ }));
    fireEvent.click(engineering.getByRole('button', { name: '查看依据' }));
    const details = within(
      engineering.getByRole('region', { name: '操作依据' }),
    );
    expect(details.getByText('entitlement.id == actor')).toBeVisible();
    expect(details.getByText('预期拒绝 403')).toBeVisible();
    expect(details.queryByText(/允许读取|回放通过/)).toBeNull();
    expect(details.queryByText('first#new')).toBeNull();
    fireEvent.click(details.getAllByRole('button', { name: /repeat#new/ })[0]!);
    expect(engineering.getByText('repeat#new')).toBeVisible();
  });

  it('keeps one authored catalog across lenses', async () => {
    project();
    const nav = within(
      await screen.findByRole('navigation', { name: '故事导航' }),
    );
    for (const title of ['采购图书', '检索出版方', '采购履约流', '先商量一下'])
      expect(nav.getByRole('button', { name: title })).toBeVisible();
    await showEngineering();
    expect(nav.getByRole('button', { name: '采购图书' })).toBeVisible();
    expect(nav.queryByText(/^(领域故事|履约故事|业务故事)$/)).toBeNull();
  });
  it('opens fulfillment steps in place and allows the default card to collapse', async () => {
    project();
    await screen.findByRole('navigation', { name: '故事导航' });
    await showEngineering();
    const rail = within(await screen.findByRole('region', { name: '故事' }));
    fireEvent.click(rail.getByRole('button', { name: '采购履约流' }));
    const timeline = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const first = timeline.getByRole('button', {
      name: /签署采购协议/,
      expanded: true,
    });
    fireEvent.click(first);
    expect(rail.getByRole('button', { current: 'step' })).toHaveAccessibleName(
      /01 签署/,
    );
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(rail.getByRole('button', { name: /^02 / }));
    const second = timeline.getByRole('button', {
      name: /发起交付请求/,
      expanded: true,
    });
    expect(second).toHaveFocus();
    expect(
      timeline
        .getByRole('region', { name: '工程契约 X 光' })
        .closest('[data-story-step]'),
    ).toHaveAttribute('data-story-step-key', 'procurement#step-2');
    expect(timeline.queryByRole('button', { name: '详细过程' })).toBeNull();
  });

  it('uses the activated domain binding and retains the selected operation on return to business', async () => {
    const doc = createCatalogModel();
    const api = readyProject(doc);
    vi.spyOn(api.projects, 'deliveryLivePreview').mockImplementation(
      async (input) => ({
        success: true,
        analysis: await previewDelivery({
          ...api.agentMock.liveModel()!,
          ...input,
        }),
      }),
    );
    render(<EditorScreen rootPath="/models/catalog" />);
    await showEngineering();
    const systems = within(await screen.findByRole('region', { name: '故事' }));
    fireEvent.click(systems.getByRole('button', { name: '出版' }));
    const reading = within(
      await screen.findByRole('region', { name: '故事时间线' }),
    );
    const [create] = await reading.findAllByRole('button', { name: /POST \// });
    expect(create).toHaveAttribute('aria-expanded', 'true');
    expect(reading.getByText('publish#new')).toBeVisible();
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    expect(reading.getByText('明确需求')).toBeVisible();
    showBusiness();
    expect(
      reading.getByRole('heading', { name: '出版', level: 1 }),
    ).toBeVisible();
    expect(create).toHaveAttribute('aria-current', 'step');
    expect(reading.queryByText('明确需求')).toBeNull();
    expect(api.calls.persistence).toHaveLength(0);
  });
});
