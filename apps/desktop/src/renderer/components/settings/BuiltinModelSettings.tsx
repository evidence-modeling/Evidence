import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useController, type UseFormReturn } from 'react-hook-form';
import { Eye, EyeOff, FlaskConical, Plus } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Input,
  Label,
  SelectField,
  SelectItem,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '@evidence/desktop-ui-kit';
import type {
  AiModelDescriptor,
  CustomProviderEndpoint,
} from '@evidence/desktop-contracts/aiConfig';
import { providerKeySchema } from '@evidence/desktop-contracts/aiConfigSchema';
import { CustomEndpointFields } from './CustomEndpointFields';
import { SubscriptionSettings } from './SubscriptionSettings';
import type { SubscriptionLogin } from './useSubscriptionLogin';
import {
  aiProviderLabel,
  connectionTestFeedback,
  thinkingLevelLabels,
} from './aiSettingsCopy';
import type { AiSettingsTabProps } from './SettingsModal';
import {
  builtinSettingsDefaults,
  modelThinkingLevel,
  type BuiltinSettingsValues,
  type KeyDrafts,
} from './settingsForms';

export type EndpointEditor = CustomProviderEndpoint | 'new' | null;

function ProviderConfirmation({
  trigger,
  title,
  children,
  confirm,
  busy,
  onOpen,
  onConfirm,
  onConfirmedClose,
}: {
  trigger: string;
  title: string;
  children: ReactNode;
  confirm: string;
  busy: boolean;
  onOpen: () => void;
  onConfirm: () => void;
  onConfirmedClose: () => void;
}) {
  const confirmed = useRef(false);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" disabled={busy} onClick={onOpen}>
          {trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        className="flex max-h-[calc(100dvh-2rem)] w-[min(27rem,calc(100%-2rem))] flex-col gap-3 overflow-y-auto p-4 [overflow-wrap:anywhere]"
        onCloseAutoFocus={(event) => {
          if (!confirmed.current) return;
          confirmed.current = false;
          event.preventDefault();
          onConfirmedClose();
        }}
      >
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription className="flex flex-col gap-3 leading-5 text-foreground">
          {children}
        </AlertDialogDescription>
        <AlertDialogFooter className="border-0 p-0">
          <AlertDialogCancel asChild>
            <Button type="button" variant="outline">
              取消
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              type="button"
              variant="default"
              disabled={busy}
              onClick={() => {
                confirmed.current = true;
                onConfirm();
              }}
            >
              {confirm}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export const BuiltinModelSettings = ({
  api,
  status,
  onStatus,
  pending,
  run,
  formId,
  busy,
  authMode,
  authBlocked,
  setAuthMode,
  subscriptionLogin,
  form,
  providerId,
  model,
  modelDirty,
  keyForm,
  pendingKeys,
  maskKey,
  endpointEditor,
  setEndpointEditor,
  onEndpointDirtyChange,
}: AiSettingsTabProps & {
  formId: string;
  busy: boolean;
  authMode: 'api-key' | 'subscription';
  authBlocked: boolean;
  setAuthMode: (mode: 'api-key' | 'subscription' | null) => void;
  subscriptionLogin: SubscriptionLogin;
  form: UseFormReturn<BuiltinSettingsValues>;
  providerId: string;
  model: AiModelDescriptor | undefined;
  modelDirty: boolean;
  keyForm: UseFormReturn<KeyDrafts>;
  pendingKeys: string[];
  maskKey: boolean;
  onEndpointDirtyChange: (dirty: boolean) => void;
  endpointEditor: EndpointEditor;
  setEndpointEditor: (endpoint: EndpointEditor) => void;
}) => {
  const id = useId();
  const deferredFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [showKey, setShowKey] = useState(false);
  const keyPath = `apiKeys.${providerId}` as const;
  const { field: key, fieldState: keyState } = useController({
    control: keyForm.control,
    name: keyPath,
    defaultValue: '',
    rules: {
      validate: (value) =>
        providerKeySchema.safeParse(value).success || '请输入有效的 API Key。',
    },
  });
  const { field: level } = useController({
    control: form.control,
    name: 'thinkingLevel',
  });

  useEffect(() => {
    if (maskKey) setShowKey(false);
  }, [maskKey]);

  const focusWhenReady = (field: 'provider' | 'key') => {
    const target = document.getElementById(`${id}-${field}`);
    if (target?.matches(':disabled')) deferredFocus.current = target;
    else target?.focus();
  };
  useEffect(() => {
    if (!busy) {
      deferredFocus.current?.focus();
      deferredFocus.current = null;
    }
  }, [busy]);

  if (!status) return null;
  const providerOptions = status.providerCredentials;
  const credentials = providerOptions.find(
    (entry) => entry.providerId === providerId,
  );
  const endpoint = status.customEndpoints.find(({ id }) => id === providerId);
  const models = authBlocked
    ? []
    : status.availableModels.filter(({ provider }) => provider === providerId);
  const subscription = credentials?.subscription;
  const useSubscription = authMode === 'subscription';
  const switchingToKey = subscription?.selected === true;
  const activeModelId =
    status.activeProviderId === providerId ? status.activeModelId : null;
  const thinkingLevel =
    model && modelThinkingLevel(model.thinkingLevels, level.value);
  const keyDraft = key.value ?? '';
  const selectProvider = (next: string, persisted = status) => {
    const isActive = next === persisted.activeProviderId;
    form.setValue('providerId', next, { shouldDirty: true });
    form.setValue('modelId', isActive ? (persisted.activeModelId ?? '') : '', {
      shouldDirty: true,
    });
    form.setValue(
      'thinkingLevel',
      isActive ? (persisted.thinkingLevel ?? 'off') : 'off',
      { shouldDirty: true },
    );
    setQuery('');
    setShowKey(false);
    setAuthMode(null);
  };
  const clearKeyDraft = () => {
    keyForm.resetField(keyPath, { defaultValue: '' });
    setShowKey(false);
  };
  const saveKey = (apiKey: string | null) =>
    run(
      apiKey === null ? 'clear-key' : 'save-key',
      async () => {
        if (
          apiKey !== null &&
          !(await keyForm.trigger(keyPath, { shouldFocus: true }))
        ) {
          return null;
        }
        onStatus(await api.saveProviderKey({ providerId, apiKey }));
        clearKeyDraft();
        if (switchingToKey) setAuthMode(null);
        return {
          tone: 'success',
          title: switchingToKey
            ? '已切换为 API Key 认证。'
            : apiKey === null
              ? '已清除保存的 API Key。'
              : '已保存 API Key。',
        };
      },
      switchingToKey
        ? '无法切换为 API Key 认证，请重试。'
        : apiKey === null
          ? '无法清除本机 API Key，请刷新配置后重试。'
          : '无法保存 API Key，请重试。',
    );
  const removeEndpoint = () => {
    void run(
      'delete',
      async () => {
        const saved = await api.deleteCustomEndpoint(providerId);
        onStatus(saved);
        clearKeyDraft();
        selectProvider(saved.activeProviderId ?? 'openai', saved);
        return { tone: 'success', title: '已删除自定义端点。' };
      },
      '无法移除端点，请刷新配置并检查端点和密钥。',
    );
  };
  const test = (
    modelId: string,
    providerId: string,
    endpoint?: CustomProviderEndpoint,
    apiKey?: string,
    subscription = false,
  ) =>
    run(
      'test',
      async () => {
        const result = await api.testConnection({
          modelId,
          providerId,
          apiKey: apiKey || undefined,
          endpoint,
        });
        return connectionTestFeedback(
          subscription && !result.success ? { success: false } : result,
          `已验证 ${modelId} 流式响应与工具调用链路可用。`,
        );
      },
      subscription ? '连接测试失败' : undefined,
    );
  const apply = form.handleSubmit(({ providerId, modelId, thinkingLevel }) => {
    if (!model || busy) return;
    return run(
      null,
      async () => {
        const saved = await api.selectModel({
          providerId,
          modelId,
          thinkingLevel:
            model.thinkingLevels.length > 1
              ? modelThinkingLevel(model.thinkingLevels, thinkingLevel)
              : undefined,
        });
        onStatus(saved);
        form.reset(builtinSettingsDefaults(saved));
        setShowKey(false);
        return { tone: 'success', title: '已应用默认模型。' };
      },
      useSubscription ? '无法应用默认模型，请重试。' : undefined,
    );
  });
  const providerName = endpoint
    ? `「${endpoint.name}」`
    : ` ${aiProviderLabel(providerId, status.customEndpoints)} `;
  const environment = credentials?.envVarName ?? '环境变量';
  const target = endpoint
    ? `${endpoint.id}:${endpoint.name}:${endpoint.baseURL}:${credentials?.hasStoredKey}`
    : providerId;
  const endpointIdentity = endpoint && (
    <span>
      {endpoint.baseURL}（{endpoint.id}）
    </span>
  );
  const draftWarning = keyDraft && <span>尚未保存的 API Key 也会清空。</span>;
  const keyHint = switchingToKey
    ? '切换会移除本机的订阅授权，并改用提供商的 API 计费。'
    : credentials?.hasEnvKey
      ? `已检测到 ${environment}。`
      : null;
  const testWithDraft = Boolean(keyDraft && model && !endpointEditor);
  const keyHintId =
    keyHint || testWithDraft || !status.credentialsPersisted
      ? `${id}-key-hint`
      : undefined;
  return (
    <div className="flex flex-col gap-4 p-1">
      {status.notice ? (
        <p className="text-sm text-muted-foreground">{status.notice}</p>
      ) : null}
      <div className="flex flex-col gap-4 rounded-md border border-border p-3">
        <p
          id={`${id}-immediate`}
          className="text-xs leading-relaxed text-muted-foreground"
        >
          保存或移除密钥和端点、登录或退出订阅均立即生效，关闭设置不会撤销。
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-provider`}>模型提供商</Label>
          <SelectField
            id={`${id}-provider`}
            value={providerId}
            onValueChange={(next) => {
              if (next) selectProvider(next);
            }}
            disabled={busy}
          >
            {providerOptions.map(({ providerId }) => (
              <SelectItem key={providerId} value={providerId}>
                {aiProviderLabel(providerId, status.customEndpoints)}
                {pendingKeys.includes(providerId) && ' · 密钥未保存'}
              </SelectItem>
            ))}
          </SelectField>
        </div>
        {subscription ? (
          <fieldset disabled={busy} className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">认证方式</legend>
            <div className="grid grid-cols-2 rounded-md bg-muted p-0.5">
              {(['api-key', 'subscription'] as const).map((mode) => (
                <div key={mode}>
                  <input
                    id={`${id}-${mode}`}
                    className="peer sr-only"
                    name={`${id}-authentication`}
                    type="radio"
                    value={mode}
                    checked={authMode === mode}
                    onChange={() => {
                      setShowKey(false);
                      setAuthMode(mode);
                    }}
                  />
                  <Label
                    htmlFor={`${id}-${mode}`}
                    className="flex min-h-7 cursor-pointer justify-center rounded-sm px-2 py-1 text-xs text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:outline-2 peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed"
                  >
                    {mode === 'api-key' ? 'API Key' : '订阅登录'}
                  </Label>
                </div>
              ))}
            </div>
          </fieldset>
        ) : null}
        {useSubscription && subscription ? (
          <SubscriptionSettings
            subscription={subscription}
            hasStoredKey={credentials?.hasStoredKey === true}
            disabled={busy || !!endpointEditor}
            progress={subscriptionLogin.progress}
            submittingCode={subscriptionLogin.submittingCode}
            onLogin={() =>
              void subscriptionLogin.start(providerId, (saved) => {
                const previous = form.getValues('modelId');
                if (
                  saved.availableModels.some(
                    ({ provider, id }) =>
                      provider === providerId && id === previous,
                  )
                ) {
                  setAuthMode(null);
                  setQuery('');
                } else {
                  selectProvider(providerId, saved);
                }
                onStatus(saved);
              })
            }
            onLogout={() =>
              void run(
                'logout',
                async () => {
                  onStatus(await api.logoutSubscription(providerId));
                  setAuthMode(null);
                  return { tone: 'success', title: '已退出订阅登录。' };
                },
                '无法退出订阅登录，请重试。',
              )
            }
            onCancel={() => void subscriptionLogin.cancel()}
            onSubmitCode={(code) => void subscriptionLogin.submitCode(code)}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-key`}>
              API Key
              {credentials?.maskedKey ? ` · ${credentials.maskedKey}` : ''}
            </Label>
            {keyHintId && (
              <p id={keyHintId} className="text-xs text-muted-foreground">
                {keyHint}
                {testWithDraft &&
                  '测试连接会将输入的密钥发给提供商，不会保存。'}
                {!status.credentialsPersisted &&
                  '系统密钥环不可用，密钥仅在本次运行中生效。'}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-36 flex-1">
                <Input
                  id={`${id}-key`}
                  ref={key.ref}
                  name={key.name}
                  className="w-full pe-8"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby={
                    keyState.invalid
                      ? `${keyHintId ?? ''} ${id}-key-error`.trimStart()
                      : keyHintId
                  }
                  aria-invalid={keyState.invalid || undefined}
                  value={keyDraft}
                  placeholder={
                    credentials?.hasStoredKey
                      ? status.credentialsPersisted
                        ? '已加密保存，留空则保持不变'
                        : '已保存在本次会话'
                      : '输入 API Key'
                  }
                  disabled={busy || !credentials}
                  onChange={key.onChange}
                  onBlur={key.onBlur}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute end-0.5 top-0.5"
                  disabled={busy || !credentials}
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                  aria-controls={`${id}-key`}
                  onClick={() => setShowKey((visible) => !visible)}
                >
                  {showKey ? (
                    <EyeOff aria-hidden="true" className="size-3.5" />
                  ) : (
                    <Eye aria-hidden="true" className="size-3.5" />
                  )}
                </Button>
              </div>
              <Button
                type="button"
                variant="outline"
                aria-describedby={
                  keyHintId ? `${id}-immediate ${keyHintId}` : `${id}-immediate`
                }
                disabled={busy || !keyDraft.trim()}
                loading={pending === 'save-key'}
                onClick={() => void saveKey(keyDraft)}
              >
                {switchingToKey ? '切换并保存 API Key' : '保存密钥'}
              </Button>
              {(
                switchingToKey
                  ? credentials?.hasEnvKey
                  : credentials?.hasStoredKey
              ) ? (
                <ProviderConfirmation
                  key={`${target}:${switchingToKey}:${environment}`}
                  trigger={switchingToKey ? '使用环境变量' : '清除本机密钥'}
                  title={
                    switchingToKey
                      ? '使用环境变量并切换计费？'
                      : `清除${providerName}的本机 API Key？`
                  }
                  confirm={switchingToKey ? '确认切换' : '确认清除'}
                  busy={busy}
                  onOpen={() => setShowKey(false)}
                  onConfirm={() => void saveKey(null)}
                  onConfirmedClose={() => focusWhenReady('key')}
                >
                  {endpointIdentity}
                  {switchingToKey ? (
                    <span>
                      切换后会移除{providerName}的本机订阅授权，改用{' '}
                      {environment} 按 API 用量计费。
                    </span>
                  ) : (
                    <>
                      <span>
                        只清除本机保存的密钥，不会撤销提供商处的密钥，也不会删除环境变量。
                      </span>
                      <span className="text-muted-foreground">
                        {credentials?.hasEnvKey
                          ? `清除后仍可使用 ${environment} 中的密钥。`
                          : '要再次使用此密钥，需要重新输入。'}
                      </span>
                    </>
                  )}
                  {draftWarning}
                </ProviderConfirmation>
              ) : null}
            </div>
            {keyState.error ? (
              <p id={`${id}-key-error`} className="text-xs text-destructive">
                {keyState.error.message}
              </p>
            ) : null}
          </div>
        )}
      </div>
      <form
        id={formId}
        aria-label="AI 模型服务"
        method="post"
        noValidate
        className="flex flex-col gap-4"
        onSubmit={apply}
      >
        {models.length ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`${id}-model`}>默认模型</Label>
              {modelDirty && <Badge variant="warning">未保存</Badge>}
            </div>
            <Command
              label="搜索模型"
              className="rounded-md border border-border"
            >
              <CommandInput
                id={`${id}-model`}
                aria-label="搜索模型"
                placeholder="搜索模型名称或 ID…"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={query}
                onValueChange={setQuery}
                disabled={busy}
              />
              <CommandList label="模型目录" className="max-h-36">
                <CommandEmpty>没有匹配的模型</CommandEmpty>
                {models.map((entry) => (
                  <CommandItem
                    key={entry.id}
                    value={entry.id}
                    keywords={[entry.name]}
                    aria-current={
                      entry.id === activeModelId ? 'true' : undefined
                    }
                    className={cn(entry.id === model?.id && 'bg-accent')}
                    disabled={busy}
                    onSelect={() => {
                      form.setValue('modelId', entry.id, { shouldDirty: true });
                      form.setValue(
                        'thinkingLevel',
                        modelThinkingLevel(
                          entry.thinkingLevels,
                          entry.id === activeModelId
                            ? status.thinkingLevel
                            : undefined,
                        ),
                        { shouldDirty: true },
                      );
                    }}
                  >
                    <span className="truncate">{entry.name}</span>
                    {entry.id === model?.id ? (
                      <span className="ms-auto shrink-0 text-primary">
                        {entry.id === activeModelId ? '当前模型' : '待应用'}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </div>
        ) : null}
        {useSubscription && !authBlocked && !models.length ? (
          <p className="text-sm text-muted-foreground">
            此订阅目前没有可用模型。
          </p>
        ) : null}
        {model && model.thinkingLevels.length > 1 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span id={`${id}-thinking`} className="text-xs font-medium">
              思考深度
            </span>
            <ToggleGroup
              type="single"
              orientation="horizontal"
              role="radiogroup"
              aria-labelledby={`${id}-thinking`}
              className="max-w-full flex-wrap"
              value={thinkingLevel}
              disabled={busy}
              onValueChange={(value) => {
                const next = model.thinkingLevels.find(
                  (level) => value === level,
                );
                if (next) level.onChange(next);
              }}
            >
              {model.thinkingLevels.map((option) => (
                <ToggleGroupItem key={option} value={option} type="button">
                  {thinkingLevelLabels[option]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ) : null}
        {!endpointEditor && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setEndpointEditor('new')}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                添加自定义端点
              </Button>
              {endpoint ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setEndpointEditor(endpoint)}
                  >
                    编辑端点
                  </Button>
                  <ProviderConfirmation
                    key={target}
                    trigger="移除端点"
                    title={`移除自定义端点${providerName}？`}
                    confirm="确认移除"
                    busy={busy}
                    onOpen={() => setShowKey(false)}
                    onConfirm={removeEndpoint}
                    onConfirmedClose={() => focusWhenReady('provider')}
                  >
                    {endpointIdentity}
                    <span>
                      将从本机移除该端点的配置
                      {credentials?.hasStoredKey ? '和已保存的密钥' : ''}。
                      要再次使用，需要重新添加端点。
                    </span>
                    {draftWarning}
                  </ProviderConfirmation>
                </>
              ) : null}
            </div>
            {model && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                loading={pending === 'test'}
                aria-describedby={useSubscription ? undefined : keyHintId}
                onClick={form.handleSubmit(async ({ modelId, providerId }) => {
                  if (busy) return;
                  if (!useSubscription && !(await keyForm.trigger(keyPath)))
                    return;
                  return test(
                    modelId,
                    providerId,
                    undefined,
                    useSubscription ? undefined : keyDraft,
                    useSubscription,
                  );
                })}
              >
                <FlaskConical aria-hidden="true" className="size-3.5" />
                测试连接
              </Button>
            )}
          </div>
        )}
      </form>
      {endpointEditor && (
        <CustomEndpointFields
          endpoint={endpointEditor === 'new' ? null : endpointEditor}
          immediateHintId={`${id}-immediate`}
          disabled={busy}
          onCancel={() => setEndpointEditor(null)}
          onDirtyChange={onEndpointDirtyChange}
          onTest={(draft, apiKey) =>
            test(
              draft.modelIds[0],
              draft.id,
              draft,
              apiKey || keyForm.getValues(`apiKeys.${draft.id}`),
            )
          }
          onSave={(draft, apiKey) =>
            run('endpoint', async () => {
              let saved = await api.saveCustomEndpoint(draft);
              if (apiKey) {
                try {
                  saved = await api.saveProviderKey({
                    providerId: draft.id,
                    apiKey,
                  });
                } catch {
                  onStatus(saved);
                  return {
                    tone: 'destructive',
                    title: '端点已保存，但密钥未保存。请重新保存端点。',
                  };
                }
              }
              onStatus(saved);
              if (!modelDirty) selectProvider(draft.id, saved);
              setEndpointEditor(null);
              return { tone: 'success', title: '已保存自定义端点。' };
            })
          }
        />
      )}
    </div>
  );
};
