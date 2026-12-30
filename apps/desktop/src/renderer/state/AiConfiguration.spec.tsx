import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  aiConfigStatus,
  installDesktopApi,
} from '@evidence/desktop-testing/desktopApi';
import type { AiConfigStatus } from '@evidence/desktop-contracts/aiConfig';
import { AiConfigurationProvider, useAiConfiguration } from './AiConfiguration';
import { AiModelStatusPill } from '../components/settings/AiModelStatusPill';
const empty = aiConfigStatus({
  isConfigured: false,
  activeProviderId: null,
  activeModelId: null,
  activeModelName: null,
  thinkingLevel: 'off',
  availableModels: [],
});
const Harness = () => {
  const ai = useAiConfiguration();
  return (
    <button onClick={ai?.openSettings}>
      {ai?.aiConfigured ? 'configured' : 'needs setup'}
    </button>
  );
};
describe('AI application shell', () => {
  it('distinguishes a rejected read from loading and keeps a newer settings change ahead of a late retry', async () => {
    const api = installDesktopApi();
    const retry = Promise.withResolvers<AiConfigStatus>();
    api.aiConfig.getStatus = vi.fn().mockRejectedValue(new Error('IPC failed'));
    api.aiConfig.reload = () => retry.promise;
    let publish!: (status: AiConfigStatus) => void;
    api.aiConfig.onChanged = (listener) => {
      publish = listener;
      return vi.fn();
    };
    const Retry = () => {
      const ai = useAiConfiguration();
      return ai?.readError && <button onClick={ai.retry}>重试</button>;
    };
    render(
      <AiConfigurationProvider>
        <AiModelStatusPill />
        <Retry />
      </AiConfigurationProvider>,
    );
    const retryButton = await screen.findByRole('button', { name: '重试' });
    const model = screen.getByRole('button', { name: '配置 AI：配置异常' });
    expect(model).toHaveTextContent('AI · 配置异常');
    fireEvent.click(retryButton);
    expect(model).toHaveTextContent('AI · 正在检测');
    act(() => publish(aiConfigStatus({ activeModelName: '新模型' })));
    await act(async () => retry.reject(new Error('late rejection')));
    expect(model).toHaveTextContent('新模型');
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
  });
  it('onboards a clean installation via shortcut, updates on change and unsubscribes', async () => {
    const api = installDesktopApi();
    api.aiConfig.getStatus = async () => empty;
    let listener: (status: AiConfigStatus) => void = () => undefined;
    const unsubscribe = vi.fn();
    api.aiConfig.onChanged = (next) => {
      listener = next;
      return unsubscribe;
    };
    const view = render(
      <AiConfigurationProvider>
        <Harness />
      </AiConfigurationProvider>,
    );
    expect(await screen.findByText('needs setup')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: '设置' })).toBeVisible();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    act(() =>
      listener({
        ...empty,
        isConfigured: true,
        activeProviderId: 'deepseek',
        activeModelId: 'deepseek-chat',
        activeModelName: 'DeepSeek Chat',
      }),
    );
    expect(screen.getByText('configured')).toBeInTheDocument();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
