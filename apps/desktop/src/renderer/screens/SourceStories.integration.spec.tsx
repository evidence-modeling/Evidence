import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { applyStorySources, storySources } from '@evidence/model-core';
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
  const set = storySources(doc);
  set.domainStories.push({
    type: 'domain_story',
    id: 'check-catalog',
    title: '检索出版方',
    inputs: {},
    contextRef: catalogIds.context,
    rootEntityRef: catalogIds.publisher,
    steps: [
      {
        id: 'publishers',
        operation: 'list',
        scope: 'public',
        actorRef: catalogIds.admin,
        entityRef: catalogIds.publisher,
        activity: '查找出版方',
      },
    ],
  });
  set.businessStories.push(
    {
      type: 'business_story',
      id: 'order',
      title: '采购图书',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          kind: 'domain',
          id: 'lookup',
          sectionId: 'first',
          title: '第一次订购',
          storyRef: 'check-catalog',
          bindings: {},
        },
        {
          kind: 'fulfillment',
          id: 'original',
          sectionId: 'first',
          title: '第一次订购',
          storyRef: 'procurement',
          bindings: {},
        },
        {
          kind: 'fulfillment',
          id: 'again',
          sectionId: 'repeat',
          title: '追加订购',
          storyRef: 'procurement',
          bindings: {},
        },
      ],
    },
    {
      type: 'business_story',
      id: 'discussion',
      title: '先商量一下',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          kind: 'narrative',
          id: 'note',
          sectionId: 'plan',
          title: '意向',
          text: '我们还没有决定购买数量。',
        },
      ],
    },
  );
  applyStorySources(doc, set);
  const api = readyProject(doc);
  const requests = spyModelingRequests(api);
  render(<EditorScreen rootPath="/models/procurement" />);
  return { api, requests };
}

describe('source story reading', () => {
  it('groups related resources without exposing system titles and keeps a repeated scene distinct in read-only discussion', async () => {
    const { api, requests } = project();
    const rail = within(
      await screen.findByRole('navigation', { name: '业务故事' }),
    );
    const acts = within(rail.getByRole('list', { name: '故事分幕' }));
    expect(
      acts
        .getAllByRole('button')
        .map((item) => item.getAttribute('aria-label')),
    ).toEqual(['01 第一次订购', '02 追加订购']);
    expect(rail.queryByText('采购履约流')).toBeNull();
    expect(rail.queryByText('检索出版方')).toBeNull();
    const reading = within(
      screen.getByRole('region', { name: '业务故事复述' }),
    );
    const [first, again] = reading.getAllByRole('button', {
      name: /签署采购协议/,
    });
    fireEvent.click(first!);
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    const sources = within(reading.getByRole('group', { name: '本句依据' }));
    expect(sources.getByText('领域资源')).toBeVisible();
    expect(sources.getByRole('button', { name: '采购协议' })).toBeVisible();
    fireEvent.click(again!);
    expect(acts.getByRole('button', { name: /追加订购/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
    expect(reading.queryByText('领域资源')).toBeNull();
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

  it.each(['回放当前选区', '假设推演'])(
    'limits %s to the second occurrence through the selected sentence, read-only',
    async (name) => {
      const { api, requests } = project();
      const reading = within(
        await screen.findByRole('region', { name: '业务故事复述' }),
      );
      const [, again] = reading.getAllByRole('button', {
        name: /签署采购协议/,
      });
      fireEvent.click(again!);
      fireEvent.click(reading.getByText('故事操作', { selector: 'summary' }));
      fireEvent.click(reading.getByRole('button', { name }));
      if (name === '假设推演') {
        const tool = within(await screen.findByRole('region', { name }));
        expect(tool.getAllByRole('checkbox')).toHaveLength(4);
        fireEvent.click(tool.getByRole('checkbox', { name: '5. 采购协议' }));
        fireEvent.click(tool.getByRole('button', { name: '进行假设推演' }));
      }
      await waitFor(() =>
        expect(requests.starts[0]).toMatchObject({
          mode: 'R',
          selection: { flowId: 'order', stepRef: 'again#step-1' },
          action:
            name === '假设推演'
              ? { kind: 'what_if', omit: ['again#step-1'] }
              : { kind: 'replay' },
        }),
      );
      expect(api.calls.persistence).toHaveLength(0);
    },
  );
  it('keeps narrative prose readable and confirmable without enabling replay, simulation or acceptance', async () => {
    const { api, requests } = project();
    fireEvent.click(await screen.findByRole('button', { name: '先商量一下' }));
    const reading = within(
      screen.getByRole('region', { name: '业务故事复述' }),
    );
    expect(reading.getByText('我们还没有决定购买数量。')).toBeVisible();
    fireEvent.click(reading.getByText('故事操作', { selector: 'summary' }));
    expect(
      reading.getByRole('button', { name: '回放当前选区' }),
    ).toBeDisabled();
    expect(reading.getByRole('button', { name: '假设推演' })).toBeDisabled();
    fireEvent.click(reading.getByRole('button', { name: '故事说得对' }));
    expect(reading.getByText('本机已核对这段叙述')).toBeVisible();
    fireEvent.click(reading.getByRole('button', { name: '撤销确认' }));
    await showEngineering();
    expect(screen.queryByRole('button', { name: '查看验收' })).toBeNull();
    expect(screen.getByText('仅叙述，不产生接口')).toBeVisible();
    expect(requests.starts).toHaveLength(0);
    expect(api.calls.persistence).toHaveLength(0);
  });

  it('uses the activated domain binding and drops the technical selection on return to business', async () => {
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
    const systems = within(
      await screen.findByRole('region', { name: '领域故事' }),
    );
    fireEvent.click(systems.getByRole('button', { name: '出版' }));
    const reading = within(
      await screen.findByRole('region', { name: '领域故事详情' }),
    );
    const [create] = await reading.findAllByRole('button', { name: /POST \// });
    fireEvent.click(create!);
    expect(reading.getByText('publish#new')).toBeVisible();
    expect(reading.getByText('明确需求')).toBeVisible();
    showBusiness();
    expect(
      await screen.findByRole('heading', { name: '还没有业务故事' }),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: '领域故事详情' })).toBeNull();
    expect(api.calls.persistence).toHaveLength(0);
  });
});
