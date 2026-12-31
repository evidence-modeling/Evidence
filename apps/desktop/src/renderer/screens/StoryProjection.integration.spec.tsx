import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { issueScene } from '@evidence/model-core/testing';
import { previewDelivery } from '@evidence/runtime';
import { upsertStoryComposition } from '@evidence/model-core';
import {
  createReadyChainStoryFixture,
  readyProject,
  showBusiness,
  showEngineering,
} from '../../../tests/editorScreenFixture';
import { EditorScreen } from './EditorScreen';

it('executes the chosen root instead of another presentation of the same operation', async () => {
  const doc = createDesktopStoryFixture();
  const root = doc.stories[0]!;
  doc.stories.push({
    type: 'story',
    id: 'notes',
    title: '采购记录',
    inputs: {},
    provenance: 'record',
    scenes: [
      {
        id: 'purchase',
        title: '采购下单',
        steps: [
          {
            kind: 'reference',
            id: 'purchase',
            storyRef: root.id,
            bindings: {},
          },
        ],
      },
    ],
  });
  upsertStoryComposition(doc, {
    type: 'journey',
    id: 'checkout',
    title: '采购结算',
    rootStoryId: root.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  const api = readyProject(doc);
  const verify = vi.spyOn(api.story, 'verify');
  render(<EditorScreen rootPath="/models/procurement" />);
  const reading = within(
    await screen.findByRole('region', { name: '故事时间线' }),
  );
  expect(reading.getByRole('heading', { name: '采购记录' })).toBeVisible();
  fireEvent.click(reading.getByRole('button', { name: '查看依据' }));
  await vi.waitFor(() =>
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: 'notes', through: 'purchase#step-1' }),
    ),
  );
  await showEngineering();
  const rail = within(screen.getByRole('navigation', { name: '故事导航' }));
  fireEvent.click(rail.getByRole('button', { name: '采购结算' }));
  const source = within(
    await screen.findByRole('region', { name: '故事时间线' }),
  );
  fireEvent.click(source.getByRole('button', { name: '查看依据' }));
  await vi.waitFor(() =>
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        flowId: 'checkout',
        through: 'procurement#step-1',
      }),
    ),
  );
  showBusiness();
  expect(
    source.getByRole('heading', { name: '采购结算', level: 1 }),
  ).toBeVisible();
  expect(source.getByRole('group', { name: '流程分析' })).not.toHaveTextContent(
    /HTTP 绑定|编译/,
  );
  expect(verify).toHaveBeenCalledTimes(2);
});

it('distinguishes HTTP coverage from compilation and keeps the selected source across lenses', async () => {
  const doc = createReadyChainStoryFixture();
  delete issueScene(doc.stories[0]!).steps[1]!.values.expired_at;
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
  const rail = within(screen.getByRole('navigation', { name: '故事导航' }));
  fireEvent.click(rail.getByRole('button', { name: '查阅采购合同' }));
  expect(screen.queryByRole('button', { name: '履约投影' })).toBeNull();
  fireEvent.click(rail.getByRole('button', { name: '采购履约流' }));
  const source = within(screen.getByRole('region', { name: '故事时间线' }));
  expect(await source.findByText('HTTP 绑定 3/3 步')).toBeVisible();
  expect(source.getByText('已编译 1/3 步')).toBeVisible();
  const request = source.getByRole('button', { name: /发起交付请求/ });
  fireEvent.click(request);
  showBusiness();
  expect(source.queryByText(/HTTP 绑定/)).toBeNull();
  expect(request).toHaveAttribute('aria-current', 'step');
});
