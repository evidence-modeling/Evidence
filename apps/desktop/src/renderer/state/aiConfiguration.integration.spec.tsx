import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  aiConfigStatus,
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { evidenceScene } from '@evidence/model-core/testing';
import type { AiConfigStatus } from '@evidence/desktop-contracts/aiConfig';
import { AiConfigurationProvider } from './AiConfiguration';
import {
  openCanvasFlowReview,
  showEngineering,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import { spyModelingRequests } from '../../../tests/modelingFixture';
import { EditorScreen } from '../screens/EditorScreen';

const setup = async () => {
  const document = createDesktopStoryFixture();
  evidenceScene(document.stories[0]!).steps[0]!.narration =
    '双方签署采购协议。';
  const api = installDesktopApi({
    openResult: {
      success: true,
      project: projectSummary(),
      document,
      issues: [],
    },
  });
  const status = aiConfigStatus({
    isConfigured: false,
    activeProviderId: null,
    activeModelId: null,
    activeModelName: null,
    thinkingLevel: 'off',
    availableModels: [],
  });
  let publishStatus: (next: AiConfigStatus) => void = () => undefined;
  api.aiConfig.getStatus = async () => status;
  api.aiConfig.onChanged = (listener) => {
    publishStatus = listener;
    return () => undefined;
  };
  const modeling = spyModelingRequests(api);
  render(
    <AiConfigurationProvider>
      <EditorScreen rootPath="/models/procurement" />
    </AiConfigurationProvider>,
  );
  await screen.findByRole('textbox', { name: '业务场景' });
  return { api, publishStatus, modeling };
};

describe('AI model onboarding integration', () => {
  it('keeps the business question through setup and sends it read-only when a model becomes available', async () => {
    const { api, publishStatus, modeling } = await setup();
    expect(screen.getByRole('radio', { name: '业务视角' })).toBeChecked();
    fireEvent.keyDown(window, { key: 'k', metaKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('业务场景'), {
      target: { value: '澄清付款条件' },
    });
    const send = screen.getByRole('button', { name: '发送' });
    expect(send).toBeDisabled();
    expect(screen.getByLabelText('业务场景')).toHaveValue('澄清付款条件');
    fireEvent.click(screen.getByRole('button', { name: '配置 AI' }));
    expect(
      await screen.findByRole('combobox', { name: '模型提供商' }),
    ).toBeVisible();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    act(() =>
      publishStatus(
        aiConfigStatus({
          isConfigured: true,
          activeProviderId: 'magpie',
          activeModelId: 'routing/flash',
          activeModelName: 'Flash Gateway',
          thinkingLevel: 'off',
          availableModels: [],
        }),
      ),
    );
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.getByRole('radio', { name: '先讨论' })).toBeChecked();
    expect(screen.getByLabelText('业务场景')).toHaveValue('澄清付款条件');
    expect(modeling.starts).toEqual([]);
    fireEvent.click(send);
    await waitFor(() => expect(modeling.starts).toHaveLength(1));
    expect(modeling.starts[0]).toMatchObject({
      mode: 'R',
      action: { kind: 'prompt', text: '澄清付款条件', business: true },
    });
    await showEngineering();
    expect(
      screen.getByRole('button', { name: '配置 AI：Flash Gateway' }),
    ).toHaveTextContent('Flash Gateway');
    expect(api.calls.open).toHaveLength(1);
    expect(api.calls.persistence).toEqual([]);
  });
  it('plays recorded narration and baseline prose with no AI configured', async () => {
    const { modeling } = await setup();
    await openCanvasFlowReview();
    const story = await showStoryDetails();
    expect(
      await story.findByRole('article', { name: '业务单据' }),
    ).toHaveTextContent('采购协议');
    expect(story.getByRole('article', { name: '本幕叙事' })).toHaveTextContent(
      '双方签署采购协议。',
    );
    fireEvent.click(story.getByRole('button', { name: /发起.*交付请求/ }));
    expect(story.getByRole('article', { name: '本幕叙事' })).toHaveTextContent(
      '交付请求',
    );
    expect(modeling.starts).toEqual([]);
  });
  it('exposes model settings through the command palette', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: '打开快速命令' }));
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'AI Settings' },
    });
    fireEvent.click(await screen.findByRole('option', { name: /配置 AI/ }));
    expect(
      await screen.findByRole('dialog', { name: '设置' }),
    ).toHaveTextContent('当前生效：尚未配置');
  });
});
