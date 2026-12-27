import type { CredentialStore, OAuthCredential } from '@earendil-works/pi-ai';
import type {
  ModelRuntime,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createIsolatedPiModelRuntime } from '../completion/modelOptions.js';
import type { GenerationErrorInfo } from '../telemetry/otelHarnessTracer.js';

export interface BuiltinPiLaunchConfig {
  agentDir: string;
  providerId: string;
  modelId: string;
  thinkingLevel?: Parameters<SettingsManager['setDefaultThinkingLevel']>[0];
  /** Provider credential kept in memory; not written into Pi settings or child environments. */
  apiKey?: string;
  subscription?: true;
  /** Bound only inside the desktop CLI host; never serialized over workspace RPC. */
  resolveSubscription?: () => Promise<{
    access: string;
    expires: number;
    availableModelIds?: string[];
  }>;
}

// The desktop owns rotation. Resolve each request against its current grant so
// logout and account changes also invalidate long-running Pi sessions.
function subscriptionStore({
  providerId,
  resolveSubscription,
}: Pick<
  BuiltinPiLaunchConfig,
  'providerId' | 'resolveSubscription'
>): CredentialStore {
  if (!resolveSubscription) throw Error('订阅授权不可用，请重新登录。');
  const read: CredentialStore['read'] = async (id, options) => {
    if (id !== providerId) return undefined;
    options?.signal?.throwIfAborted();
    const { access, expires, availableModelIds } = await resolveSubscription();
    if (!access || !(expires > Date.now()))
      throw Error('订阅授权已失效，请重新登录。');
    return {
      type: 'oauth',
      access,
      expires,
      refresh: '',
      availableModelIds,
    } satisfies OAuthCredential;
  };
  return {
    read,
    list: async () => [{ providerId, type: 'oauth' }],
    // Pi requests modify for a token inside its renewal window. Re-read from
    // the sole owner rather than attempting a second refresh in this process.
    modify: (id, _fn, options) => read(id, options),
    async delete() {
      throw Error('请在 AI 模型服务中退出订阅。');
    },
  };
}

/** The only shared state between short tasks is the isolated provider runtime. */
export async function openPiModelRuntime(
  config: BuiltinPiLaunchConfig,
  provided?: ModelRuntime,
) {
  const { agentDir, providerId, apiKey } = config;
  return (
    provided ??
    (config.subscription
      ? await createIsolatedPiModelRuntime(
          undefined,
          {},
          subscriptionStore(config),
        )
      : await createIsolatedPiModelRuntime(
          agentDir,
          apiKey ? { [providerId]: apiKey } : {},
        ))
  );
}

export function selectPiModel(
  {
    providerId,
    modelId,
  }: Pick<BuiltinPiLaunchConfig, 'providerId' | 'modelId'>,
  modelRuntime: ModelRuntime,
) {
  const model = modelRuntime
    .getAvailableSnapshot()
    .find(({ provider, id }) => provider === providerId && id === modelId);
  if (!model) throw new Error('内置 Pi 模型不可用，请检查 AI 设置。');
  return model;
}

const errorCodeOf = (error: unknown) => {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined;
  return typeof code === 'string' || typeof code === 'number'
    ? String(code)
    : undefined;
};

const subscriptionAuthFailure =
  '订阅授权不可用，请在 AI 模型服务中重新登录或手动切换认证方式。';

export function modelFailureMessage(error: unknown, subscription = false) {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : '';
  const code = errorCodeOf(error);
  if (subscription) {
    if (
      /\b(?:429|insufficient_quota|rate_limit_error|rate_limit_exceeded)\b|usage limit|quota exceeded/iu.test(
        `${code} ${message}`,
      )
    ) {
      return '订阅额度或请求频率受限，请稍后重试或手动切换认证方式。';
    }
    if (
      /\b(?:401|403)\b|credential|oauth|unauthorized|authentication|订阅授权/iu.test(
        `${code} ${message}`,
      )
    ) {
      return subscriptionAuthFailure;
    }
  }
  if (
    code === '529' ||
    /\b(?:overloaded_error|model (?:is )?overloaded|529)\b/iu.test(message)
  )
    return '模型服务过载，请稍后重试；如已发起写入，先核对操作结果。';
  if (
    code === '429' ||
    /\b(?:rate_limit_error|rate_limit_exceeded|429)\b/iu.test(message)
  )
    return '模型服务请求受限，请稍后重试；如已发起写入，先核对操作结果。';
  return '模型请求失败，请检查模型连接。';
}

export function generationErrorInfo(
  error: unknown,
  provider: string,
  startedAt: number,
  receivedChunks: number,
): GenerationErrorInfo {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : 'Model stream failed.';
  let causeCode: string | undefined;
  let cause = error;
  const seen = new Set<unknown>();
  while (
    cause &&
    typeof cause === 'object' &&
    'cause' in cause &&
    !seen.has(cause)
  ) {
    seen.add(cause);
    cause = cause.cause;
    causeCode = errorCodeOf(cause) ?? causeCode;
  }
  // Pi providers can serialize the cause chain into AssistantMessage.errorMessage.
  causeCode ??= message.match(
    /\b(?:UND_ERR_[A-Z_]+|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)\b/u,
  )?.[0];
  return {
    name: error instanceof Error ? error.name : undefined,
    code: errorCodeOf(error),
    message,
    causeCode,
    elapsedMs: Math.round(performance.now() - startedAt),
    provider,
    receivedChunks,
  };
}
