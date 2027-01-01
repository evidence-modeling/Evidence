import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  aiConfigStatus,
  installDesktopApi,
} from '@evidence/desktop-testing/desktopApi';
import type { WorkspaceSettingsSnapshot } from '@evidence/desktop-contracts/settings';
import type {
  AiConfigStatus,
  ProviderCredentialStatus,
  SubscriptionLoginProgress,
} from '@evidence/desktop-contracts/aiConfig';
import { SettingsModal } from './SettingsModal';

const status = aiConfigStatus({
  activeProviderId: 'openai',
  activeModelId: 'gpt-fixture',
  activeModelName: 'OpenAI Fixture',
  availableModels: [
    {
      provider: 'openai',
      id: 'gpt-fixture',
      name: 'OpenAI Fixture',
      thinkingLevels: ['off', 'low'],
    },
  ],
  providerCredentials: [
    {
      providerId: 'openai',
      hasStoredKey: true,
      maskedKey: '••••1234',
      hasEnvKey: false,
    },
  ],
});
const withGateway: AiConfigStatus = {
  ...status,
  activeProviderId: 'team',
  activeModelId: 'gateway-model',
  activeModelName: 'Gateway',
  availableModels: [
    ...status.availableModels,
    {
      provider: 'team',
      id: 'gateway-model',
      name: 'Gateway',
      thinkingLevels: ['off'],
    },
  ],
  providerCredentials: [
    ...status.providerCredentials,
    { providerId: 'team', hasStoredKey: true, hasEnvKey: false },
  ],
  customEndpoints: [
    {
      id: 'team',
      name: '团队网关',
      baseURL: 'https://gateway.example.org/v1',
      api: 'openai-completions',
      modelIds: ['gateway-model'],
    },
  ],
};
const setup = (configuration = status) => {
  const api = installDesktopApi().aiConfig;
  const onClose = vi.fn();
  const onStatus = vi.fn();
  api.reload = vi.fn(async () => configuration);
  api.selectModel = vi.fn(async () => configuration);
  api.saveProviderKey = vi.fn(async () => configuration);
  api.saveCustomEndpoint = vi.fn(async () => configuration);
  api.deleteCustomEndpoint = vi.fn(async () => status);
  api.testConnection = vi.fn(async () => ({ success: true, latencyMs: 142 }));
  const modal = (configuration: AiConfigStatus) => (
    <SettingsModal
      settings={window.evidenceAPI.settings}
      shortcut="Ctrl+,"
      api={api}
      status={configuration}
      onStatus={onStatus}
      onClose={onClose}
    />
  );
  const view = render(modal(configuration));
  return {
    api,
    onStatus,
    onClose,
    updateStatus: (next: AiConfigStatus) => view.rerender(modal(next)),
    unmount: view.unmount,
  };
};

const subscriptionStatus = (
  state: NonNullable<ProviderCredentialStatus['subscription']>['state'],
  selected: boolean,
): AiConfigStatus => ({
  ...status,
  providerCredentials: [
    {
      ...status.providerCredentials[0],
      hasStoredKey: !selected,
      maskedKey: selected ? undefined : status.providerCredentials[0].maskedKey,
      hasEnvKey: true,
      envVarName: 'OPENAI_API_KEY',
      subscription: { state, selected, label: 'ChatGPT' },
    },
  ],
});

const selectAuthentication = (name: string) =>
  fireEvent.click(
    within(screen.getByRole('group', { name: '认证方式' })).getByRole('radio', {
      name,
    }),
  );
const testConnection = () => screen.getByRole('button', { name: '测试连接' });

const setupSubscription = (configuration: AiConfigStatus) => {
  const fixture = setup(configuration);
  fixture.onStatus.mockImplementation(fixture.updateStatus);
  const progress = new Set<(event: SubscriptionLoginProgress) => void>();
  fixture.api.onSubscriptionLogin = (listener) => {
    progress.add(listener);
    return () => progress.delete(listener);
  };
  return { ...fixture, progress };
};

function emitProgress(
  listeners: Set<(event: SubscriptionLoginProgress) => void>,
  event: Omit<SubscriptionLoginProgress, 'providerId'>,
) {
  act(() => {
    for (const listener of listeners)
      listener({ providerId: 'openai', ...event });
  });
}

describe('subscription authentication', () => {
  it('completes manual authorization, refreshes the catalog and applies a model without sending a draft key', async () => {
    const { api, progress } = setupSubscription(
      subscriptionStatus('signed-out', false),
    );
    const login = Promise.withResolvers<AiConfigStatus>();
    const connected = {
      ...subscriptionStatus('connected', true),
      activeModelId: null,
      availableModels: [
        {
          provider: 'openai',
          id: 'subscription-fixture',
          name: 'Subscription Model',
          thinkingLevels: ['off' as const],
        },
      ],
    };
    api.loginSubscription = vi.fn(() => login.promise);
    api.submitSubscriptionCode = vi.fn(async () => undefined);
    const application = Promise.withResolvers<AiConfigStatus>();
    vi.mocked(api.selectModel).mockReturnValue(application.promise);

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^API Key ·/), {
        target: { value: 'unsaved-fixture-key' },
      });
    });
    await act(async () => selectAuthentication('订阅登录'));
    expect(
      screen.queryByLabelText(/^API Key/, { selector: 'input[type=password]' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('搜索模型')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    expect(save()).toBeDisabled();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    const signIn = screen.getByRole('button', { name: '使用 ChatGPT 登录' });
    expect(signIn).toHaveAccessibleDescription(
      /替换此提供商已保存的 API Key.*不会自动改用 API Key 计费/,
    );
    await act(async () => {
      fireEvent.click(signIn);
    });
    expect(api.loginSubscription).toHaveBeenCalledExactlyOnceWith('openai');
    expect(screen.getByRole('button', { name: '取消登录' })).toBeEnabled();
    await act(async () => emitProgress(progress, { type: 'manual_code' }));
    const input = screen.getByLabelText('粘贴完整回调地址');
    const callback =
      'http://localhost:1455/auth/callback?code=fixture&state=fixture';
    expect(input).toHaveAttribute('type', 'password');
    await act(async () => {
      fireEvent.change(input, { target: { value: callback } });
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    expect(api.submitSubscriptionCode).toHaveBeenCalledExactlyOnceWith(
      callback,
    );
    expect(input).toHaveValue('');
    expect(api.selectModel).not.toHaveBeenCalled();

    await act(async () => login.resolve(connected));
    expect(progress.size).toBe(0);
    expect(input).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '订阅登录' })).toBeChecked();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('option', { name: 'Subscription Model' }),
      );
    });
    await act(async () => {
      fireEvent.click(testConnection());
    });
    expect(api.testConnection).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      modelId: 'subscription-fixture',
      apiKey: undefined,
      endpoint: undefined,
    });
    fireEvent.click(save());
    await waitFor(() => {
      expect(api.selectModel).toHaveBeenCalledExactlyOnceWith({
        providerId: 'openai',
        modelId: 'subscription-fixture',
        thinkingLevel: undefined,
      });
    });
    await act(async () => {
      application.resolve({
        ...connected,
        activeModelId: 'subscription-fixture',
      });
    });
    expect(
      screen.getByRole('option', { name: /Subscription Model/ }),
    ).toHaveAttribute('aria-current', 'true');
    expect(api.saveProviderKey).not.toHaveBeenCalled();
  });

  it('clears device authorization on cancellation, ignores late events, and stays closable during authorization', async () => {
    const { api, progress, onClose, onStatus, unmount } = setupSubscription(
      subscriptionStatus('signed-out', true),
    );
    const first = Promise.withResolvers<AiConfigStatus>();
    const second = Promise.withResolvers<AiConfigStatus>();
    api.loginSubscription = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const closeFirst = Promise.withResolvers<void>();
    api.cancelSubscriptionLogin = vi
      .fn()
      .mockReturnValueOnce(closeFirst.promise)
      .mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '使用 ChatGPT 登录' }));
    const [previousListener] = progress;
    const verificationUri = 'https://auth.openai.com/device';
    emitProgress(progress, {
      type: 'device_code',
      verificationUri,
      userCode: 'ABCD-EFGH',
    });
    expect(screen.getByText(verificationUri)).toBeVisible();
    expect(screen.getByText('ABCD-EFGH')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '取消登录' }));
    expect(screen.queryByText('ABCD-EFGH')).not.toBeInTheDocument();
    expect(progress.size).toBe(0);
    expect(
      screen.getByRole('button', { name: '使用 ChatGPT 登录' }),
    ).toBeDisabled();
    await act(async () => {
      first.reject(new Error('已取消订阅登录。'));
      closeFirst.resolve();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '使用 ChatGPT 登录' }));
    act(() =>
      previousListener?.({ type: 'manual_code', providerId: 'openai' }),
    );
    expect(screen.queryByLabelText('粘贴完整回调地址')).not.toBeInTheDocument();
    emitProgress(progress, { type: 'manual_code' });
    fireEvent.change(screen.getByLabelText('粘贴完整回调地址'), {
      target: { value: 'unsubmitted-code' },
    });
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /取消正在进行的订阅登录/,
    );
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.getByLabelText('粘贴完整回调地址')).toHaveValue(
      'unsubmitted-code',
    );
    expect(api.cancelSubscriptionLogin).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '放弃更改' }));
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(
      screen.queryByDisplayValue('unsubmitted-code'),
    ).not.toBeInTheDocument();
    expect(progress.size).toBe(0);
    unmount();
    await act(() => second.resolve(subscriptionStatus('connected', true)));
    expect(api.cancelSubscriptionLogin).toHaveBeenCalledTimes(2);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it('does not fall back to the environment after logout until the user confirms the switch', async () => {
    const { api } = setupSubscription(subscriptionStatus('connected', true));
    api.logoutSubscription = vi.fn(async () =>
      subscriptionStatus('signed-out', true),
    );
    vi.mocked(api.saveProviderKey).mockResolvedValue(
      subscriptionStatus('signed-out', false),
    );
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    await screen.findByRole('button', { name: '使用 ChatGPT 登录' });
    expect(api.logoutSubscription).toHaveBeenCalledExactlyOnceWith('openai');
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    expect(save()).toBeDisabled();
    selectAuthentication('API Key');
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    expect(save()).toBeDisabled();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    const switchToEnv = screen.getByRole('button', { name: '使用环境变量' });
    fireEvent.click(switchToEnv);
    const dialogName = '使用环境变量并切换计费？';
    const dialog = screen.getByRole('alertdialog', { name: dialogName });
    expect(dialog).toHaveAccessibleDescription(
      /移除 OpenAI 的本机订阅授权.*OPENAI_API_KEY.*按 API 用量计费/,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(switchToEnv).toHaveFocus());
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    fireEvent.click(switchToEnv);
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: dialogName })).getByRole(
        'button',
        { name: '确认切换' },
      ),
    );
    await waitFor(() => expect(testConnection()).toBeEnabled());
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      apiKey: null,
    });
  });

  it('blocks model actions when a probe expires authorization and requires an explicit switch to a key', async () => {
    const { api, updateStatus } = setupSubscription(
      subscriptionStatus('connected', true),
    );
    const privateError = 'oauth provider error: secret-fixture';
    vi.mocked(api.testConnection).mockImplementationOnce(async () => {
      updateStatus(subscriptionStatus('expired', true));
      return { success: false, error: privateError };
    });
    api.loginSubscription = vi.fn(async () => {
      throw new Error(privateError);
    });
    fireEvent.click(testConnection());
    expect(await screen.findByRole('alert')).not.toHaveTextContent(
      privateError,
    );
    expect(screen.queryByLabelText('搜索模型')).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新登录' }));
    });
    expect(api.loginSubscription).toHaveBeenCalledExactlyOnceWith('openai');
    expect(screen.getByRole('alert')).not.toHaveTextContent(privateError);
    expect(screen.getByRole('button', { name: '重新登录' })).toBeEnabled();
    selectAuthentication('API Key');
    fireEvent.change(
      screen.getByLabelText('API Key', { selector: 'input[type=password]' }),
      { target: { value: 'explicit-fixture-api-key' } },
    );
    expect(save()).toBeDisabled();
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '切换并保存 API Key' }));
    await waitFor(() =>
      expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
        providerId: 'openai',
        apiKey: 'explicit-fixture-api-key',
      }),
    );
  });
});

describe('managed AI settings', () => {
  it('shows effective settings and a single footer, and cancels without applying', () => {
    const { api, onClose } = setup();
    const dialog = screen.getByRole('dialog', { name: '设置' });
    expect(dialog).toHaveAccessibleDescription(/AI 模型和本机偏好分别保存/);
    expect(dialog).toHaveTextContent('当前生效：OpenAI · OpenAI Fixture');
    expect(
      within(dialog).getByRole('form', { name: 'AI 模型服务' }),
    ).toBeVisible();
    const tabs = within(dialog).getByRole('tablist');
    expect(tabs).toHaveAttribute('aria-orientation', 'vertical');
    expect(
      within(tabs).getByRole('tab', { name: 'AI 模型服务' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      within(tabs).getByRole('tab', { name: '工作台与通用' }),
    ).toBeVisible();
    const save = within(dialog).getByRole('button', { name: '保存默认模型' });
    expect(save).not.toHaveAccessibleDescription();
    const footer = save.closest('[data-slot="dialog-footer"]');
    expect(footer).toContainElement(
      within(dialog).getByRole('button', { name: '刷新配置' }),
    );
    expect(save).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.selectModel).not.toHaveBeenCalled();
  });

  it('reveals a draft key, tests it without saving, and applies the chosen thinking level from the footer', async () => {
    const { api } = setup();
    const draftKey = `test-value-${Date.now()}`;
    const key = screen.getByLabelText(/^API Key/);
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toHaveValue('');
    fireEvent.change(key, { target: { value: draftKey } });
    fireEvent.click(screen.getByRole('button', { name: '显示 API Key' }));
    expect(key).toHaveAttribute('type', 'text');
    expect(key).toHaveValue(draftKey);
    fireEvent.click(screen.getByRole('button', { name: '隐藏 API Key' }));
    expect(key).toHaveAttribute('type', 'password');
    const thinking = within(
      screen.getByRole('radiogroup', { name: '思考深度' }),
    );
    expect(thinking.getByRole('radio', { name: '关闭' })).toBeChecked();
    const low = thinking.getByRole('radio', { name: '低' });
    fireEvent.click(low);
    fireEvent.click(low);
    expect(low).toBeChecked();
    expect(testConnection()).toHaveAccessibleDescription(
      /输入的密钥发给提供商，不会保存/,
    );
    fireEvent.click(testConnection());
    const result = await screen.findByRole('status');
    expect(result).toHaveClass('text-success');
    expect(result).toHaveTextContent('连接测试通过 · 延迟 142 ms');
    expect(result).toHaveTextContent(
      '已验证 gpt-fixture 流式响应与工具调用链路可用。',
    );
    expect(api.testConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'openai',
        modelId: 'gpt-fixture',
        apiKey: draftKey,
      }),
    );
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(api.selectModel).not.toHaveBeenCalled();
    expect(save()).toHaveAccessibleDescription(/密钥和端点需单独保存/);
    fireEvent.click(save());
    expect(await screen.findByText('已应用默认模型。')).toBeVisible();
    expect(api.selectModel).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      modelId: 'gpt-fixture',
      thinkingLevel: 'low',
    });
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(key).toHaveValue(draftKey);
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
    expect(await screen.findByText('已保存 API Key。')).toBeVisible();
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      apiKey: draftKey,
    });
    expect(key).toHaveValue('');
    expect(
      screen.getByRole('tab', { name: 'AI 模型服务' }),
    ).not.toHaveAccessibleDescription();
  });

  it('protects a key-only draft on outside click, Escape and close, returning focus without revealing the draft', async () => {
    const user = userEvent.setup();
    const { api, onClose } = setup();
    const key = screen.getByLabelText(/^API Key/);
    await user.click(key);
    fireEvent.change(key, { target: { value: 'private-key-draft' } });
    await user.keyboard('{Escape}');
    const prompt = screen.getByRole('alertdialog', {
      name: '放弃未保存的更改？',
    });
    expect(prompt).toHaveAccessibleDescription(/API 密钥尚未保存/);
    expect(prompt).not.toHaveTextContent('private-key-draft');
    expect(
      within(prompt).getByRole('button', { name: '继续编辑' }),
    ).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(key).toHaveFocus());
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    if (!overlay) throw Error('Expected the modal backdrop');
    await user.click(overlay);
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '关闭设置' }));
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '关闭设置' })).toHaveFocus(),
    );
    expect(key).toHaveValue('private-key-draft');
    fireEvent.change(key, { target: { value: '' } });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
  });

  it('keeps other providers’ draft keys masked and unsaved after a key save and a refresh', async () => {
    const { api, onStatus, updateStatus, onClose } = setup(withGateway);
    onStatus.mockImplementation(updateStatus);
    fireEvent.change(screen.getByLabelText('API Key'), {
      target: { value: 'team-draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: '显示 API Key' }));
    await selectSetting('模型提供商', 'OpenAI');
    const other = screen.getByLabelText(/^API Key ·/);
    expect(other).toHaveAttribute('type', 'password');
    expect(other).toHaveValue('');
    fireEvent.change(other, { target: { value: 'second-key' } });
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
    await screen.findByText('已保存 API Key。');
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      apiKey: 'second-key',
    });
    fireEvent.click(screen.getByRole('button', { name: '刷新配置' }));
    await screen.findByText('已刷新模型配置。');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /API 密钥尚未保存/,
    );
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    await selectSetting('模型提供商', '团队网关 · 密钥未保存');
    const restored = screen.getByLabelText('API Key');
    expect(restored).toHaveAttribute('type', 'password');
    expect(restored).toHaveValue('team-draft');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps unsaved endpoint values when saving a model, including after an immediate key write fails', async () => {
    const { api, onStatus, onClose } = setup(withGateway);
    vi.mocked(api.saveProviderKey).mockRejectedValueOnce(
      new Error('private-draft'),
    );
    fireEvent.click(screen.getByRole('button', { name: '编辑端点' }));
    const key = screen.getByLabelText('端点 API Key（可选）');
    fireEvent.change(key, { target: { value: 'private-draft' } });
    fireEvent.click(save());
    expect(await screen.findByText('已应用默认模型。')).toBeVisible();
    expect(api.saveCustomEndpoint).not.toHaveBeenCalled();
    expect(key).toHaveValue('private-draft');
    fireEvent.click(screen.getByRole('button', { name: '保存端点' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '端点已保存，但密钥未保存',
    );
    expect(onStatus).toHaveBeenLastCalledWith(withGateway);
    expect(document.body).not.toHaveTextContent('private-draft');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /自定义端点尚未保存/,
    );
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(key).toHaveValue('private-draft');
    fireEvent.click(screen.getByRole('button', { name: '保存端点' }));
    expect(await screen.findByText('已保存自定义端点。')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.deleteCustomEndpoint).not.toHaveBeenCalled();
  });

  it('uses a valid default thinking level when switching to another model', async () => {
    const configuration = aiConfigStatus({
      activeProviderId: 'openai',
      activeModelId: 'model-a',
      activeModelName: 'Model A',
      thinkingLevel: 'high',
      availableModels: [
        {
          provider: 'openai',
          id: 'model-a',
          name: 'Model A',
          thinkingLevels: ['off', 'high'],
        },
        {
          provider: 'openai',
          id: 'model-b',
          name: 'Model B',
          thinkingLevels: ['off', 'high'],
        },
      ],
      providerCredentials: [
        {
          providerId: 'openai',
          hasStoredKey: false,
          hasEnvKey: false,
        },
      ],
    });
    const { api } = setup(configuration);
    expect(screen.getByRole('radio', { name: '高' })).toBeChecked();
    fireEvent.click(screen.getByRole('option', { name: 'Model B' }));
    fireEvent.click(screen.getByRole('button', { name: '保存默认模型' }));
    expect(await screen.findByText('已应用默认模型。')).toBeVisible();
    expect(api.selectModel).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      modelId: 'model-b',
      thinkingLevel: 'off',
    });
  });
  it('keeps the selected model settings and masked key after a failed apply', async () => {
    const { api, onClose } = setup();
    vi.mocked(api.selectModel).mockRejectedValueOnce(
      new Error('模型暂时不可用。'),
    );
    const draftKey = ['model', 'fixture', 'value'].join('-');
    const key = screen.getByLabelText(/^API Key/);
    fireEvent.change(key, { target: { value: draftKey } });
    fireEvent.click(screen.getByRole('radio', { name: '低' }));
    selectTab('工作台与通用');
    await screen.findByRole('radio', { name: '工程视角' });
    selectTab('AI 模型服务');
    expect(key).toHaveValue(draftKey);
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    fireEvent.click(save());
    expect(await screen.findByText('模型暂时不可用。')).toBeVisible();
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toHaveValue(draftKey);
    expect(screen.getByRole('radio', { name: '低' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /默认模型、API 密钥尚未保存/,
    );
    fireEvent.click(screen.getByRole('button', { name: '放弃更改' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(key).toHaveValue('');
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(api.selectModel).toHaveBeenCalledOnce();
  });

  it('validates and tests an unsaved endpoint, keeps it after a failed save, and discards it on cancel', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByRole('button', { name: '添加自定义端点' }));
    const editor = within(screen.getByRole('group', { name: '自定义端点' }));
    const field = (name: string) => editor.getByLabelText(name);
    const url = field('API 端点 URL');
    const key = field('端点 API Key（可选）');
    const draftKey = ['endpoint', 'fixture', 'value'].join('-');
    fireEvent.change(field('提供商 ID'), {
      target: { value: 'local-fixture' },
    });
    fireEvent.change(field('显示名称'), { target: { value: 'Local fixture' } });
    fireEvent.change(url, {
      target: { value: 'http://name@127.0.0.1:11434/v1' },
    });
    fireEvent.change(field('模型 ID（逗号分隔）'), {
      target: { value: 'one， two, one' },
    });
    fireEvent.change(key, { target: { value: draftKey } });
    const test = editor.getByRole('button', { name: '测试第一个模型' });
    expect(test).toHaveAccessibleDescription(/向此 URL 发送请求.*密钥/);
    expect(
      editor.getByRole('button', { name: '保存端点' }),
    ).toHaveAccessibleDescription(/密钥随端点保存.*立即生效.*关闭设置不会撤销/);
    fireEvent.click(test);
    await waitFor(() => expect(url).toHaveAccessibleDescription(/不含凭据/));
    expect(api.testConnection).not.toHaveBeenCalled();
    expect(api.saveCustomEndpoint).not.toHaveBeenCalled();
    fireEvent.change(url, { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.click(test);
    expect(await screen.findByText('连接测试通过 · 延迟 142 ms')).toBeVisible();
    expect(api.testConnection).toHaveBeenCalledExactlyOnceWith({
      providerId: 'local-fixture',
      modelId: 'one',
      apiKey: draftKey,
      endpoint: {
        id: 'local-fixture',
        name: 'Local fixture',
        baseURL: 'http://127.0.0.1:11434/v1',
        api: 'openai-completions',
        modelIds: ['one', 'two'],
      },
    });
    expect(api.saveCustomEndpoint).not.toHaveBeenCalled();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    vi.mocked(api.saveCustomEndpoint).mockRejectedValueOnce(
      new Error('端点写入失败。'),
    );
    fireEvent.click(editor.getByRole('button', { name: '保存端点' }));
    expect(await screen.findByText('端点写入失败。')).toBeVisible();
    expect(key).toHaveValue(draftKey);
    selectTab('工作台与通用');
    await screen.findByRole('radio', { name: '工程视角' });
    selectTab('AI 模型服务');
    expect(url).toHaveValue('http://127.0.0.1:11434/v1');
    fireEvent.click(editor.getByRole('button', { name: '取消编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '添加自定义端点' }));
    expect(screen.getByLabelText('端点 API Key（可选）')).toHaveValue('');
    expect(screen.getByLabelText('提供商 ID')).toHaveValue('');
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(api.selectModel).not.toHaveBeenCalled();
  });

  it('does not write an endpoint or credential on implicit submit', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByRole('button', { name: '添加自定义端点' }));
    const editor = within(screen.getByRole('group', { name: '自定义端点' }));
    const model = editor.getByLabelText('模型 ID（逗号分隔）');
    const credential = ['endpoint', 'test', 'value'].join('-');
    for (const [label, value] of [
      ['提供商 ID', 'local-fixture'],
      ['显示名称', 'Local'],
      ['API 端点 URL', 'http://127.0.0.1:11434/v1'],
      ['端点 API Key（可选）', credential],
    ]) {
      fireEvent.change(editor.getByLabelText(label), { target: { value } });
    }
    fireEvent.change(model, { target: { value: 'one' } });
    const form = model.closest('form');
    if (!form) throw Error('Expected the custom endpoint form');
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(api.saveCustomEndpoint).not.toHaveBeenCalled();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(api.selectModel).not.toHaveBeenCalled();
    expect(model).toHaveValue('one');
    fireEvent.click(editor.getByRole('button', { name: '保存端点' }));
    expect(await screen.findByText('已保存自定义端点。')).toBeVisible();
    expect(api.saveCustomEndpoint).toHaveBeenCalledExactlyOnceWith({
      id: 'local-fixture',
      name: 'Local',
      baseURL: 'http://127.0.0.1:11434/v1',
      api: 'openai-completions',
      modelIds: ['one'],
    });
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'local-fixture',
      apiKey: credential,
    });
  });

  it('names the endpoint and its local impact, and only removes it after explicit keyboard confirmation', async () => {
    const user = userEvent.setup();
    const { api, onStatus, updateStatus, onClose } = setup(withGateway);
    onStatus.mockImplementation(updateStatus);
    const provider = screen.getByRole('combobox', { name: '模型提供商' });
    const remove = screen.getByRole('button', { name: '移除端点' });
    await user.click(remove);
    const dialog = screen.getByRole('alertdialog', {
      name: '移除自定义端点「团队网关」？',
    });
    expect(dialog).toHaveAccessibleDescription(
      /https:\/\/gateway\.example\.org\/v1.*team.*本机.*配置和已保存的密钥.*重新添加端点/,
    );
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(remove).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Enter}{Enter}');
    await waitFor(() => expect(remove).toHaveFocus());
    expect(api.deleteCustomEndpoint).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalled();
    await user.keyboard('{Enter}{Tab}');
    expect(screen.getByRole('button', { name: '确认移除' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('已删除自定义端点。')).toBeVisible();
    expect(api.deleteCustomEndpoint).toHaveBeenCalledExactlyOnceWith('team');
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    expect(api.selectModel).not.toHaveBeenCalled();
    expect(provider).toHaveTextContent('OpenAI');
    await waitFor(() => expect(provider).toHaveFocus());
    expect(remove).not.toBeInTheDocument();
  });

  it('dismisses stale confirmations when the provider or endpoint changes', async () => {
    const { api, updateStatus } = setup(withGateway);
    fireEvent.click(screen.getByRole('button', { name: '移除端点' }));
    expect(screen.getByRole('alertdialog')).toBeVisible();
    updateStatus({
      ...withGateway,
      customEndpoints: [
        {
          ...withGateway.customEndpoints[0],
          baseURL: 'https://new.example.org',
        },
      ],
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除本机密钥' }));
    expect(
      screen.getByRole('alertdialog', {
        name: '清除「团队网关」的本机 API Key？',
      }),
    ).toHaveAccessibleDescription(/https:\/\/new\.example\.org/);
    updateStatus({
      ...withGateway,
      activeProviderId: status.activeProviderId,
      activeModelId: status.activeModelId,
      activeModelName: status.activeModelName,
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.deleteCustomEndpoint).not.toHaveBeenCalled();
    expect(api.saveProviderKey).not.toHaveBeenCalled();
  });

  it('does not claim an unsaved endpoint key was stored and keeps the draft after failed removal', async () => {
    const { api, onStatus } = setup({
      ...withGateway,
      providerCredentials: [
        { providerId: 'team', hasStoredKey: false, hasEnvKey: false },
      ],
    });
    const draft = 'fixture-private-draft';
    vi.mocked(api.deleteCustomEndpoint).mockRejectedValueOnce(new Error(draft));
    const key = screen.getByLabelText('API Key');
    fireEvent.change(key, { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: '显示 API Key' }));
    fireEvent.click(screen.getByRole('button', { name: '移除端点' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).not.toHaveTextContent('和已保存的密钥');
    expect(dialog).not.toHaveTextContent(draft);
    expect(dialog).toHaveTextContent('尚未保存的 API Key 也会清空');
    expect(key).toHaveAttribute('type', 'password');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移除' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法移除端点');
    expect(document.body).not.toHaveTextContent(draft);
    expect(key).toHaveValue(draft);
    expect(onStatus).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '移除端点' })).toBeEnabled();
  });

  it('distinguishes a stored key from the environment and never sends or reveals the draft on clear', async () => {
    const user = userEvent.setup();
    const config = subscriptionStatus('signed-out', false);
    const { api, onStatus, updateStatus, onClose } = setup(config);
    onStatus.mockImplementation(updateStatus);
    vi.mocked(api.saveProviderKey).mockResolvedValue({
      ...config,
      providerCredentials: [
        {
          ...config.providerCredentials[0],
          hasStoredKey: false,
          maskedKey: undefined,
        },
      ],
    });
    const draft = 'private-fixture-value';
    const key = screen.getByLabelText(/^API Key ·/);
    fireEvent.change(key, { target: { value: draft } });
    const clear = screen.getByRole('button', { name: '清除本机密钥' });
    await user.click(clear);
    const dialog = screen.getByRole('alertdialog', {
      name: '清除 OpenAI 的本机 API Key？',
    });
    expect(dialog).toHaveAccessibleDescription(/仍可使用 OPENAI_API_KEY/);
    expect(dialog).not.toHaveTextContent(/重新输入|1234|private-fixture-value/);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(clear).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
    expect(key).toHaveValue(draft);
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    await user.keyboard('{Enter}{Tab}{Enter}');
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      apiKey: null,
    });
    await waitFor(() => expect(key).toHaveFocus());
    expect(key).toHaveValue('');
    expect(clear).not.toBeInTheDocument();
    expect(screen.getByText(/已检测到 OPENAI_API_KEY/)).toBeVisible();
  });

  it('keeps the selected provider and draft on a rejected clear and does not display private errors', async () => {
    const { api, onStatus } = setup(withGateway);
    const result = Promise.withResolvers<AiConfigStatus>();
    vi.mocked(api.saveProviderKey).mockReturnValueOnce(result.promise);
    const draft = 'private-test-draft';
    const key = screen.getByLabelText('API Key');
    fireEvent.change(key, { target: { value: draft } });
    const clear = screen.getByRole('button', { name: '清除本机密钥' });
    fireEvent.click(clear);
    fireEvent.click(screen.getByRole('button', { name: '确认清除' }));
    expect(clear).toBeDisabled();
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'team',
      apiKey: null,
    });
    await act(() => result.reject(new Error(draft)));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法清除');
    expect(document.body).not.toHaveTextContent(draft);
    expect(onStatus).not.toHaveBeenCalled();
    expect(api.deleteCustomEndpoint).not.toHaveBeenCalled();
    expect(key).toHaveValue(draft);
    expect(clear).toBeEnabled();
    await waitFor(() => expect(key).toHaveFocus());
  });

  it('offers separate clear and recovery actions', async () => {
    const { api } = setup({ ...status, error: '无法读取配置' });
    expect(screen.getByRole('alert')).toHaveTextContent('无法读取配置');
    const clear = screen.getByRole('button', { name: '清除本机密钥' });
    fireEvent.click(clear);
    const confirmation = screen.getByRole('alertdialog', {
      name: '清除 OpenAI 的本机 API Key？',
    });
    expect(confirmation).toHaveAccessibleDescription(
      /只清除本机保存的密钥.*不会撤销提供商处的密钥.*不会删除环境变量.*重新输入/,
    );
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(clear).toHaveFocus());
    expect(api.saveProviderKey).not.toHaveBeenCalled();
    fireEvent.click(clear);
    fireEvent.click(screen.getByRole('button', { name: '确认清除' }));
    expect(await screen.findByText('已清除保存的 API Key。')).toBeVisible();
    expect(api.saveProviderKey).toHaveBeenCalledExactlyOnceWith({
      providerId: 'openai',
      apiKey: null,
    });
    fireEvent.click(screen.getByRole('button', { name: '刷新配置' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '刷新配置' })).toBeEnabled(),
    );
    expect(api.reload).toHaveBeenCalledOnce();
  });

  it('uses an error alert when the model does not pass the connection test', async () => {
    const { api } = setup();
    vi.mocked(api.testConnection).mockResolvedValueOnce({
      success: false,
      error: '端点不支持工具调用。',
    });
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass('text-destructive');
    expect(alert).toHaveTextContent('连接测试失败');
    expect(alert).toHaveTextContent('端点不支持工具调用。');
  });
});

const workspace = { rootPath: '/models/workspace', name: '示例工作区' };
const setupWorkspace = () => {
  const api = installDesktopApi();
  const saved = vi.fn();
  const update = vi.spyOn(api.settings, 'updateWorkspace');
  render(
    <SettingsModal
      settings={api.settings}
      api={api.aiConfig}
      status={status}
      initialTab="delivery"
      shortcut="Ctrl+,"
      workspace={workspace}
      onStatus={vi.fn()}
      onWorkspaceSaved={saved}
      onClose={vi.fn()}
    />,
  );
  return { api, update, saved };
};
const selectTab = (name: string) =>
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
const save = () =>
  screen.getByRole('button', { name: /^保存(项目设置|本机偏好|默认模型)$/ });
const selectSetting = async (label: string, option: string) => {
  fireEvent.keyDown(await screen.findByRole('combobox', { name: label }), {
    key: 'ArrowDown',
  });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

it('opens the two local tabs without a workspace and saves machine preferences independently', async () => {
  const api = installDesktopApi();
  const read = vi.spyOn(api.settings, 'getWorkspace');
  const update = vi.spyOn(api.settings, 'updateAppPreferences');
  render(
    <SettingsModal
      settings={api.settings}
      api={api.aiConfig}
      status={status}
      initialTab="delivery"
      shortcut="Ctrl+,"
      onStatus={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect(screen.getByRole('tab', { name: 'AI 模型服务' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(read).not.toHaveBeenCalled();
  selectTab('工作台与通用');
  fireEvent.click(await screen.findByRole('radio', { name: '工程视角' }));
  expect(
    screen.getByRole('tab', { name: '工作台与通用' }),
  ).toHaveAccessibleDescription('未保存');
  const business = screen.getByRole('radio', { name: '业务视角' });
  expect(business).toHaveAccessibleDescription(/业务故事/);
  expect(
    screen.getByRole('radio', { name: '工程视角' }),
  ).toHaveAccessibleDescription(/核对字段、约束和 API/);
  fireEvent.click(screen.getByRole('button', { name: '保存本机偏好' }));
  expect(await screen.findByText('本机偏好已保存。')).toBeVisible();
  expect(update).toHaveBeenCalledExactlyOnceWith({ canvasLens: 'engineering' });
  fireEvent.click(business);
  expect(screen.queryByText('本机偏好已保存。')).toBeNull();
  expect(save()).toBeEnabled();
});

it('groups both project tabs and protects independent local, model, key and endpoint drafts across saves', async () => {
  const { api, update } = setupWorkspace();
  const preferences = vi.spyOn(api.settings, 'updateAppPreferences');
  const model = vi.spyOn(api.aiConfig, 'selectModel');
  const key = vi
    .spyOn(api.aiConfig, 'saveProviderKey')
    .mockResolvedValue(status);
  const tab = (name: string) => screen.getByRole('tab', { name });
  fireEvent.click(
    await screen.findByRole('switch', { name: '发布 API 根入口' }),
  );
  selectTab('验收与门禁');
  const drift = screen.getByRole('switch', { name: '允许响应 Schema 漂移' });
  expect(drift).toHaveAccessibleDescription(
    /仅影响 CLI 验收.*工作台联调仍严格检查/,
  );
  fireEvent.click(drift);
  selectTab('工作台与通用');
  fireEvent.click(await screen.findByRole('radio', { name: '工程视角' }));
  selectTab('AI 模型服务');
  fireEvent.click(screen.getByRole('radio', { name: '低' }));
  const input = screen.getByLabelText(/^API Key/);
  fireEvent.change(input, { target: { value: 'fixture-draft' } });
  fireEvent.click(screen.getByRole('button', { name: '添加自定义端点' }));
  const url = screen.getByLabelText('API 端点 URL');
  fireEvent.change(url, {
    target: { value: 'https://models.example.test/v1' },
  });
  for (const name of [
    '交付与契约',
    '验收与门禁',
    '工作台与通用',
    'AI 模型服务',
  ]) {
    expect(tab(name)).toHaveAccessibleDescription('未保存');
  }
  selectTab('交付与契约');
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
    /当前项目、本机偏好、默认模型、API 密钥、自定义端点尚未保存/,
  );
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(save()).toHaveAccessibleDescription(/交付与验收一起保存/);
  fireEvent.click(screen.getByRole('button', { name: '保存项目设置' }));
  await screen.findByText(/项目设置已保存/);
  expect(update.mock.calls[0]?.[0].config.acceptance.allowDrift).toBe(true);
  expect(
    update.mock.calls[0]?.[0].config.delivery.hypermedia.exposeApiRoot,
  ).toBe(false);
  expect(preferences).not.toHaveBeenCalled();
  expect(model).not.toHaveBeenCalled();
  expect(tab('验收与门禁')).not.toHaveAccessibleDescription();
  expect(tab('工作台与通用')).toHaveAccessibleDescription('未保存');
  selectTab('工作台与通用');
  expect(screen.getByRole('radio', { name: '工程视角' })).toBeChecked();
  fireEvent.click(save());
  await screen.findByText('本机偏好已保存。');
  expect(tab('工作台与通用')).not.toHaveAccessibleDescription();
  selectTab('AI 模型服务');
  expect(input).toHaveValue('fixture-draft');
  expect(url).toHaveValue('https://models.example.test/v1');
  fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
  await screen.findByText('已保存 API Key。');
  expect(key).toHaveBeenCalledOnce();
  expect(screen.getByRole('radio', { name: '低' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
  expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
    /默认模型、自定义端点尚未保存/,
  );
  fireEvent.click(screen.getByRole('button', { name: '放弃更改' }));
  expect(key).toHaveBeenCalledOnce();
  expect(model).not.toHaveBeenCalled();
});

it('previews delivery policy, warns before saving and notifies the workspace after IPC succeeds', async () => {
  const { update, saved } = setupWorkspace();
  expect(screen.getAllByRole('tab')).toHaveLength(4);
  expect(
    await screen.findByRole('combobox', { name: '认证方案' }),
  ).toHaveTextContent('Bearer');
  expect(screen.getByRole('combobox', { name: '集合分页' })).toHaveTextContent(
    '偏移',
  );
  fireEvent.click(screen.getByRole('switch', { name: '发布 API 根入口' }));
  const template = screen.getByRole('textbox', { name: '关系文档地址模板' });
  fireEvent.change(template, {
    target: { value: 'https://docs.example/rels/' },
  });
  fireEvent.click(save());
  await waitFor(() => expect(template).toHaveAccessibleDescription(/占位符/));
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(template, {
    target: { value: 'https://docs.example/rels/{rel}' },
  });
  await waitFor(() => expect(template).not.toHaveAttribute('aria-invalid'));
  const sunset = screen.getByRole('textbox', { name: '停止服务时间' });
  fireEvent.change(screen.getByRole('textbox', { name: '弃用时间' }), {
    target: { value: '2027-01-01T00:00:00Z' },
  });
  fireEvent.change(sunset, { target: { value: '2026-01-01T00:00:00Z' } });
  fireEvent.click(save());
  await waitFor(() => expect(sunset).toHaveAccessibleDescription(/不能早于/));
  fireEvent.change(screen.getByRole('textbox', { name: '弃用时间' }), {
    target: { value: '2026-01-01T00:00:00Z' },
  });
  await waitFor(() => expect(sunset).not.toHaveAttribute('aria-invalid'));
  expect(screen.queryByText('请修正工作区配置后再保存')).toBeNull();
  expect(screen.getByText(/Breaking Change/)).toBeVisible();
  expect(screen.getByText('evidence export --verify')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '预览 config.json' }));
  const preview = screen.getByRole('region', { name: '工作区配置预览' });
  expect(preview).toHaveTextContent('"scheme": "bearer"');
  fireEvent.click(save());
  expect(await screen.findByText(/项目设置已保存/)).toBeVisible();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      rootPath: workspace.rootPath,
      config: expect.objectContaining({
        delivery: expect.objectContaining({
          auth: expect.objectContaining({ scheme: 'bearer' }),
          hypermedia: expect.objectContaining({
            exposeApiRoot: false,
            curieHrefTemplate: 'https://docs.example/rels/{rel}',
            sunset: '2026-01-01T00:00:00Z',
          }),
        }),
      }),
    }),
  );
  expect(saved).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Breaking Change/)).not.toBeInTheDocument();
});

it('independently saves and disables development products without a contract warning', async () => {
  const { update } = setupWorkspace();
  const types = await screen.findByRole('switch', { name: 'TypeScript 类型' });
  const http = screen.getByRole('switch', { name: '本地 HTTP Mock' });
  const msw = screen.getByRole('switch', { name: 'MSW 处理器' });
  const bruno = screen.getByRole('switch', { name: '生成 Bruno 集合' });
  const docs = screen.getByRole('switch', { name: '生成离线 API 文档' });
  for (const input of [types, http, msw, bruno, docs]) {
    expect(input).not.toBeChecked();
    fireEvent.click(input);
  }
  fireEvent.click(http);
  expect(screen.queryByText(/Breaking Change/)).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(update.mock.calls[0]![0].config.delivery).toMatchObject({
    bruno: true,
    docs: true,
  });
  expect(update.mock.calls[0]![0].config.delivery.development).toEqual({
    types: ['typescript'],
    mock: ['msw'],
  });
  await screen.findByText(/项目设置已保存/);
  expect(msw).toBeChecked();
  expect(http).not.toBeChecked();
  fireEvent.click(types);
  fireEvent.click(msw);
  fireEvent.click(bruno);
  fireEvent.click(docs);
  fireEvent.click(save());
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1]![0].config.delivery).not.toHaveProperty(
    'development',
  );
});

it('saves delivery policy and polling changes together with a contract warning', async () => {
  const { update } = setupWorkspace();
  await selectSetting('认证方案', 'Bearer');
  await selectSetting('集合分页', '游标');
  expect(screen.getByText(/Breaking Change/)).toBeVisible();
  selectTab('验收与门禁');
  fireEvent.change(
    screen.getByRole('spinbutton', { name: '异步轮询最大尝试次数' }),
    { target: { value: '36' } },
  );
  await selectSetting('实例归属校验', '严格');
  fireEvent.click(save());
  await waitFor(() =>
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          delivery: expect.objectContaining({
            auth: expect.objectContaining({ scheme: 'bearer' }),
            pagination: expect.objectContaining({ style: 'cursor' }),
          }),
          acceptance: expect.objectContaining({
            asyncPoll: expect.objectContaining({ maxAttempts: 36 }),
            ownership: { mode: 'strict', rejectionStatus: 404 },
          }),
        }),
      }),
    ),
  );
});

it('makes explanations accessible for all visible workspace fields, including mode-specific fields', async () => {
  setupWorkspace();
  const described = (form: string) => {
    const settings = within(screen.getByRole('form', { name: form }));
    const controls = [
      'radio',
      'combobox',
      'textbox',
      'spinbutton',
      'switch',
    ].flatMap((role) => settings.queryAllByRole(role));
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls)
      expect(control).toHaveAccessibleDescription(/\S/);
  };
  await screen.findByRole('combobox', { name: '认证方案' });
  described('交付与契约');
  await selectSetting('认证方案', 'API Key');
  await selectSetting('集合写入幂等键', '必填');
  await selectSetting('集合分页', '游标');
  described('交付与契约');
  expect(
    screen.getByRole('textbox', { name: 'API Key 请求头' }),
  ).toHaveAccessibleDescription(/不填密钥本身/);
  expect(
    screen.getByRole('spinbutton', { name: '最大分页大小' }),
  ).toHaveAccessibleDescription(/1–10000/);
  selectTab('验收与门禁');
  await selectSetting('实例归属校验', '严格');
  described('验收与门禁');
  expect(
    screen.getByRole('combobox', { name: '跨主体拒绝状态码' }),
  ).toHaveAccessibleDescription(/不向调用方透露实例是否存在/);
});

it('rejects an invalid URL and an empty polling interval before calling IPC', async () => {
  const { update } = setupWorkspace();
  await screen.findByRole('combobox', { name: '认证方案' });
  selectTab('验收与门禁');
  const host = screen.getByRole('textbox', { name: '默认目标地址' });
  const interval = screen.getByRole('spinbutton', {
    name: '异步轮询间隔（ms）',
  });
  fireEvent.change(host, { target: { value: 'http://localhost:8080/api' } });
  fireEvent.change(interval, { target: { value: '' } });
  expect(interval).toHaveValue(null);
  expect(host).not.toHaveAttribute('aria-invalid');
  fireEvent.click(save());
  await waitFor(() => expect(host).toHaveFocus());
  expect(host).toHaveAccessibleDescription(/不含凭据、路径/);
  expect(interval).toHaveAttribute('aria-invalid', 'true');
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(host, { target: { value: 'https://example.test' } });
  await waitFor(() => expect(host).not.toHaveAttribute('aria-invalid'));
  fireEvent.click(save());
  await waitFor(() => expect(interval).toHaveFocus());
  fireEvent.change(interval, { target: { value: '1000' } });
  fireEvent.click(save());
  await waitFor(() =>
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          acceptance: expect.objectContaining({
            targetHost: 'https://example.test',
            asyncPoll: expect.objectContaining({ intervalMs: 1000 }),
          }),
        }),
      }),
    ),
  );
});

it('returns to the default page size when it exceeds the maximum and saves normalized lists', async () => {
  const { update } = setupWorkspace();
  await selectSetting('集合分页', '游标');
  fireEvent.change(screen.getByRole('spinbutton', { name: '默认分页大小' }), {
    target: { value: '101' },
  });
  fireEvent.change(
    screen.getByRole('textbox', { name: '公开读取上下文（逗号分隔）' }),
    { target: { value: 'domain,  pre_contract, ' } },
  );
  fireEvent.click(
    screen.getByRole('switch', { name: '同步 AI 助手的工作区指引' }),
  );
  selectTab('验收与门禁');
  fireEvent.click(save());
  const pageSize = await screen.findByRole('spinbutton', {
    name: '默认分页大小',
  });
  await waitFor(() => expect(pageSize).toHaveFocus());
  expect(pageSize).toHaveAccessibleDescription(
    /默认分页大小不能超过最大分页大小/,
  );
  expect(update).not.toHaveBeenCalled();
  const maxPageSize = screen.getByRole('spinbutton', {
    name: '最大分页大小',
  });
  fireEvent.change(maxPageSize, { target: { value: '200' } });
  await waitFor(() =>
    expect(pageSize).not.toHaveAccessibleDescription(
      /默认分页大小不能超过最大分页大小/,
    ),
  );
  expect(screen.queryByText('请修正工作区配置后再保存')).toBeNull();
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(save());
  await waitFor(() =>
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          delivery: expect.objectContaining({
            agentsMd: false,
            auth: expect.objectContaining({
              publicReadContexts: ['domain', 'pre_contract'],
            }),
            pagination: expect.objectContaining({
              defaultPageSize: 101,
              maxPageSize: 200,
            }),
          }),
        }),
      }),
    ),
  );
});

it('explains cross-tab requirements and focuses existing conflicts without discarding settings', async () => {
  const { update } = setupWorkspace();
  await screen.findByRole('combobox', { name: '认证方案' });
  selectTab('验收与门禁');
  await selectSetting('实例归属校验', '严格');
  fireEvent.click(screen.getByRole('switch', { name: '验证条件 GET（304）' }));
  selectTab('交付与契约');
  await selectSetting('ETag 范围', '禁用');
  await selectSetting('认证方案', '无认证');
  fireEvent.click(save());
  const conditional = await screen.findByRole('switch', {
    name: '验证条件 GET（304）',
  });
  const ownership = screen.getByRole('combobox', { name: '实例归属校验' });
  await waitFor(() => expect(conditional).toHaveFocus());
  expect(conditional).toBeChecked();
  expect(conditional).toHaveAccessibleDescription(
    /请先在「交付与契约」启用 ETag/,
  );
  expect(ownership).toHaveAccessibleDescription(
    /请先在「交付与契约」启用身份认证/,
  );
  expect(ownership).toHaveTextContent('严格');
  expect(update).not.toHaveBeenCalled();
  selectTab('交付与契约');
  await selectSetting('ETag 范围', '所有 GET');
  expect(screen.getByRole('combobox', { name: 'ETag 范围' })).toHaveTextContent(
    '所有 GET',
  );
  await selectSetting('认证方案', 'Bearer');
  await waitFor(() =>
    expect(screen.queryByText('请修正工作区配置后再保存')).toBeNull(),
  );
  expect(update).not.toHaveBeenCalled();
  selectTab('验收与门禁');
  await waitFor(() => {
    const currentConditional = screen.getByRole('switch', {
      name: '验证条件 GET（304）',
    });
    const currentOwnership = screen.getByRole('combobox', {
      name: '实例归属校验',
    });
    expect(currentConditional).toBeEnabled();
    expect(currentConditional).not.toHaveAttribute('aria-invalid');
    expect(currentOwnership).not.toHaveAttribute('aria-invalid');
  });
  fireEvent.click(save());
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
});

it('revalidates a form-level header conflict across pages', async () => {
  const { update } = setupWorkspace();
  await selectSetting('认证方案', 'API Key');
  fireEvent.change(screen.getByRole('textbox', { name: 'API Key 请求头' }), {
    target: { value: 'X-Fixture' },
  });
  selectTab('验收与门禁');
  const clock = screen.getByRole('textbox', { name: /测试时钟请求头/ });
  fireEvent.change(clock, { target: { value: 'x-fixture' } });
  expect(screen.queryByText('请修正工作区配置后再保存')).toBeNull();
  fireEvent.click(save());
  expect(await screen.findByText(/请求头名称不能重复/)).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  await waitFor(() => expect(save()).toBeEnabled());
  selectTab('验收与门禁');
  fireEvent.change(screen.getByRole('textbox', { name: /测试时钟请求头/ }), {
    target: { value: 'X-Clock' },
  });
  await waitFor(() =>
    expect(screen.queryByText('请修正工作区配置后再保存')).toBeNull(),
  );
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(save());
  expect(await screen.findByText(/项目设置已保存/)).toBeVisible();
  expect(update).toHaveBeenCalledOnce();
});

it('retains workspace edits across tabs and focuses an out-of-range field without writing', async () => {
  const { update } = setupWorkspace();
  await screen.findByRole('combobox', { name: '认证方案' });
  selectTab('验收与门禁');
  const concurrency = screen.getByRole('spinbutton', {
    name: '最大并发场景流数',
  });
  fireEvent.change(concurrency, { target: { value: '33' } });
  selectTab('交付与契约');
  fireEvent.click(save());
  expect(await screen.findByRole('alert')).toHaveTextContent('1–32');
  const invalid = screen.getByRole('spinbutton', { name: '最大并发场景流数' });
  await waitFor(() => expect(invalid).toHaveFocus());
  expect(invalid).toHaveAttribute('aria-invalid', 'true');
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(invalid, { target: { value: '8' } });
  fireEvent.click(save());
  expect(await screen.findByText(/项目设置已保存/)).toBeVisible();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      config: expect.objectContaining({
        acceptance: expect.objectContaining({ concurrency: 8 }),
      }),
    }),
  );
});

it('preserves both project pages on save failure and uses the returned settings and revision as the next baseline', async () => {
  const { api, update, saved } = setupWorkspace();
  await screen.findByRole('combobox', { name: '认证方案' });
  const initial = await api.settings.getWorkspace(workspace.rootPath);
  if (!initial.success) throw Error(initial.error);
  update.mockResolvedValueOnce({ success: false, error: '设置文件无法写入。' });
  await selectSetting('集合分页', '游标');
  selectTab('验收与门禁');
  fireEvent.change(
    screen.getByRole('spinbutton', { name: '最大并发场景流数' }),
    { target: { value: '8' } },
  );
  fireEvent.click(save());
  expect(await screen.findByText('设置文件无法写入。')).toBeVisible();
  expect(saved).not.toHaveBeenCalled();
  expect(
    screen.getByRole('tab', { name: '交付与契约' }),
  ).toHaveAccessibleDescription('未保存');
  selectTab('交付与契约');
  expect(screen.getByRole('combobox', { name: '集合分页' })).toHaveTextContent(
    '游标',
  );
  update.mockImplementationOnce(async ({ config }) => ({
    success: true,
    data: {
      ...initial.data,
      revision: 'persisted-revision',
      config: {
        ...config,
        acceptance: { ...config.acceptance, concurrency: 6 },
      },
    },
  }));
  fireEvent.click(save());
  expect(await screen.findByText(/项目设置已保存/)).toBeVisible();
  expect(
    screen.getByRole('tab', { name: '验收与门禁' }),
  ).not.toHaveAccessibleDescription();
  expect(screen.queryByText(/Breaking Change/)).toBeNull();
  selectTab('验收与门禁');
  const concurrency = screen.getByRole('spinbutton', {
    name: '最大并发场景流数',
  });
  expect(concurrency).toHaveValue(6);
  fireEvent.change(concurrency, { target: { value: '7' } });
  fireEvent.click(save());
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedRevision: 'persisted-revision' }),
  );
});

it('isolates a late save receipt from a new project and discards canceled edits without writing', async () => {
  const api = installDesktopApi();
  const initial = await api.settings.getWorkspace(workspace.rootPath);
  if (!initial.success) throw Error(initial.error);
  const first = initial.data;
  const second = {
    ...first,
    revision: 'second-project',
    config: {
      ...first.config,
      acceptance: { ...first.config.acceptance, concurrency: 12 },
    },
  };
  const other = { rootPath: '/models/other', name: '第二个工作区' };
  const read = vi
    .spyOn(api.settings, 'getWorkspace')
    .mockImplementation(async (path) => ({
      success: true,
      data: path === workspace.rootPath ? first : second,
    }));
  let finishSave:
    | ((result: { success: true; data: WorkspaceSettingsSnapshot }) => void)
    | undefined;
  const update = vi
    .spyOn(api.settings, 'updateWorkspace')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        }),
    );
  const onWorkspaceSaved = vi.fn();
  const onClose = vi.fn();
  const modal = (project: typeof workspace) => (
    <SettingsModal
      api={api.aiConfig}
      settings={api.settings}
      status={status}
      workspace={project}
      initialTab="acceptance"
      shortcut="Ctrl+,"
      onStatus={vi.fn()}
      onWorkspaceSaved={onWorkspaceSaved}
      onClose={onClose}
    />
  );
  const { rerender } = render(modal(workspace));
  const concurrency = () =>
    screen.findByRole('spinbutton', { name: '最大并发场景流数' });
  fireEvent.change(await concurrency(), { target: { value: '8' } });
  fireEvent.click(save());
  await waitFor(() =>
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        rootPath: workspace.rootPath,
        expectedRevision: first.revision,
      }),
    ),
  );
  rerender(modal(other));
  expect(await concurrency()).toHaveValue(12);
  await act(async () => {
    if (!finishSave) throw Error('Expected a request for the first project');
    finishSave({ success: true, data: first });
  });
  expect(await concurrency()).toHaveValue(12);
  expect(onWorkspaceSaved).not.toHaveBeenCalled();
  expect(read).toHaveBeenLastCalledWith(other.rootPath);
  fireEvent.change(await concurrency(), { target: { value: '13' } });
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '放弃更改' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(await concurrency()).toHaveValue(12);
  expect(update).toHaveBeenCalledOnce();
});
