import { useEffect, useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Badge,
  Button,
  Input,
  Label,
  SelectField,
  SelectItem,
} from '@evidence/desktop-ui-kit';
import {
  AI_ENDPOINT_APIS,
  type CustomProviderEndpoint,
} from '@evidence/desktop-contracts/aiConfig';
import {
  customEndpointDefaults,
  customEndpointFormSchema,
} from './settingsForms';

type EndpointAction = (
  endpoint: CustomProviderEndpoint,
  apiKey: string,
) => Promise<void>;

export function CustomEndpointFields({
  endpoint,
  immediateHintId,
  disabled,
  onSave,
  onTest,
  onCancel,
  onDirtyChange,
}: {
  endpoint: CustomProviderEndpoint | null;
  immediateHintId: string;
  disabled: boolean;
  onSave: EndpointAction;
  onTest: EndpointAction;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const id = useId();
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isDirty, isSubmitting },
  } = useForm({
    defaultValues: customEndpointDefaults(endpoint),
    resolver: zodResolver(customEndpointFormSchema, undefined, {
      mode: 'sync',
    }),
  });
  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);
  const submit = (action: EndpointAction) =>
    handleSubmit(({ apiKey, ...endpoint }) => action(endpoint, apiKey));
  const messages = {
    id: errors.id && '请输入有效的提供商 ID。',
    name: errors.name && '请输入最多 120 个字符的显示名称。',
    baseURL:
      errors.baseURL && '请输入不含凭据、查询参数或片段的 HTTP 或 HTTPS 地址。',
    modelIds: errors.modelIds && '请输入 1–100 个有效的模型 ID。',
    apiKey: errors.apiKey && '请输入有效的 API Key。',
  };
  return (
    <form method="post" noValidate onSubmit={(event) => event.preventDefault()}>
      <fieldset
        disabled={disabled}
        className="flex flex-col gap-3 rounded-md border border-border p-3"
      >
        <legend className="px-1 text-sm font-medium">
          自定义端点 {isDirty && <Badge variant="warning">未保存</Badge>}
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-id`}>提供商 ID</Label>
            <Input
              id={`${id}-id`}
              readOnly={endpoint !== null}
              placeholder="local-ollama"
              aria-invalid={messages.id ? true : undefined}
              aria-describedby={messages.id ? `${id}-id-error` : undefined}
              {...register('id')}
            />
            {messages.id && (
              <p id={`${id}-id-error`} className="text-xs text-destructive">
                {messages.id}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-name`}>显示名称</Label>
            <Input
              id={`${id}-name`}
              placeholder="Ollama"
              aria-invalid={messages.name ? true : undefined}
              aria-describedby={messages.name ? `${id}-name-error` : undefined}
              {...register('name')}
            />
            {messages.name && (
              <p id={`${id}-name-error`} className="text-xs text-destructive">
                {messages.name}
              </p>
            )}
          </div>
        </div>
        <Label htmlFor={`${id}-url`}>API 端点 URL</Label>
        <Input
          id={`${id}-url`}
          type="url"
          placeholder="http://127.0.0.1:11434/v1"
          aria-invalid={messages.baseURL ? true : undefined}
          aria-describedby={messages.baseURL ? `${id}-url-error` : undefined}
          {...register('baseURL')}
        />
        {messages.baseURL && (
          <p id={`${id}-url-error`} className="text-xs text-destructive">
            {messages.baseURL}
          </p>
        )}
        <Label htmlFor={`${id}-format`}>API 格式</Label>
        <Controller
          name="api"
          control={control}
          render={({ field }) => (
            <SelectField
              id={`${id}-format`}
              name={field.name}
              disabled={disabled}
              value={field.value}
              onValueChange={field.onChange}
            >
              {AI_ENDPOINT_APIS.map((api) => (
                <SelectItem key={api} value={api}>
                  {api}
                </SelectItem>
              ))}
            </SelectField>
          )}
        />
        <Label htmlFor={`${id}-ids`}>模型 ID（逗号分隔）</Label>
        <Input
          id={`${id}-ids`}
          aria-invalid={messages.modelIds ? true : undefined}
          aria-describedby={messages.modelIds ? `${id}-ids-error` : undefined}
          {...register('modelIds')}
        />
        {messages.modelIds && (
          <p id={`${id}-ids-error`} className="text-xs text-destructive">
            {messages.modelIds}
          </p>
        )}
        <Label htmlFor={`${id}-key`}>端点 API Key（可选）</Label>
        <Input
          id={`${id}-key`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={endpoint ? '留空沿用已保存的密钥' : undefined}
          aria-invalid={messages.apiKey ? true : undefined}
          aria-describedby={messages.apiKey ? `${id}-key-error` : undefined}
          {...register('apiKey')}
        />
        {messages.apiKey && (
          <p id={`${id}-key-error`} className="text-xs text-destructive">
            {messages.apiKey}
          </p>
        )}
        <div className="text-xs leading-relaxed text-muted-foreground">
          <span id={`${id}-scope`}>此处填写的密钥随端点保存。</span>
          <span id={`${id}-test`}>
            测试会向此 URL 发送请求，可能使用该提供商已保存或尚未保存的密钥。
          </span>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            取消编辑
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isSubmitting}
            aria-describedby={`${id}-test`}
            onClick={submit(onTest)}
          >
            测试第一个模型
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isSubmitting}
            aria-describedby={`${id}-scope ${immediateHintId}`}
            onClick={submit(onSave)}
          >
            保存端点
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
