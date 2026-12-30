import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { previewDelivery } from '@evidence/runtime';
import {
  createReadyChainStoryFixture,
  expandNavigatorGroup,
  readyProject,
  showBusiness,
  showEngineering,
} from '../../../tests/editorScreenFixture';
import { EditorScreen } from './EditorScreen';

it('opens the assembly only from its own business story, not another presentation of the same root', async () => {
  const doc = createDesktopStoryFixture();
  const root = doc.stories[0]!;
  doc.businessStories = [
    {
      type: 'business_story',
      id: 'notes',
      title: '采购记录',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          kind: 'fulfillment',
          id: 'purchase',
          sectionId: 'purchase',
          title: '采购下单',
          storyRef: root.id,
          bindings: {},
        },
      ],
    },
  ];
  doc.journeys.push({
    type: 'journey',
    id: 'checkout',
    title: '采购结算',
    rootStoryId: root.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  readyProject(doc);
  render(<EditorScreen rootPath="/models/procurement" />);
  const reading = within(
    await screen.findByRole('region', { name: '业务故事复述' }),
  );
  expect(reading.getByRole('heading', { name: '采购记录' })).toBeVisible();
  await showEngineering();
  expect(reading.queryByRole('button', { name: '装配旅程' })).toBeNull();
  const rail = within(screen.getByRole('region', { name: '业务故事导航' }));
  fireEvent.click(rail.getByRole('button', { name: '采购结算' }));
  expect(screen.getByRole('button', { name: '装配旅程' })).toBeEnabled();
  showBusiness();
  const source = within(screen.getByRole('region', { name: '业务故事复述' }));
  expect(source.queryByRole('button', { name: '装配旅程' })).toBeNull();
  expect(source.getByRole('group', { name: '流程分析' })).not.toHaveTextContent(
    /HTTP 绑定|编译/,
  );
  fireEvent.click(source.getByRole('button', { name: '收藏故事' }));
  await showEngineering();
  expect(source.getByRole('button', { name: '取消收藏故事' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  fireEvent.click(source.getByRole('button', { name: '装配旅程' }));
  expect(await rail.findByRole('list', { name: '装配分幕' })).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: '取消收藏流程' }));
  expect(screen.queryByRole('region', { name: '收藏' })).toBeNull();
});

it('shows HTTP coverage separately from compilation and opens only a matching fulfillment projection', async () => {
  const doc = createReadyChainStoryFixture();
  delete doc.stories[0]!.steps[1]!.values.expired_at;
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
  render(<EditorScreen rootPath="/models/procurement" />);
  await showEngineering();
  expandNavigatorGroup('履约故事');
  const rail = within(screen.getByRole('region', { name: '履约故事' }));
  fireEvent.click(rail.getByRole('button', { name: '查阅采购合同' }));
  expect(screen.queryByRole('button', { name: '履约投影' })).toBeNull();
  fireEvent.click(rail.getByRole('button', { name: '采购履约流' }));
  const source = within(screen.getByRole('region', { name: '履约故事详情' }));
  expect(await source.findByText('HTTP 绑定 3/3 步')).toBeVisible();
  expect(source.getByText('已编译 1/3 步')).toBeVisible();
  fireEvent.click(source.getByRole('button', { name: '履约投影' }));
  expect(
    await rail.findByRole('treeitem', { name: /采购履约流/, selected: true }),
  ).toBeVisible();
  const projection = within(screen.getByRole('region', { name: '业务故事' }));
  expect(await projection.findByText('HTTP 绑定 3/3 步')).toBeVisible();
  showBusiness();
  expect(projection.queryByText(/HTTP 绑定/)).toBeNull();
});
