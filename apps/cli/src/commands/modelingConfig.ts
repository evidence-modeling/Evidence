import { isAbsolute } from 'node:path';
import {
  AI_HARNESS_CONFIG_ENV,
  PI_AGENT_DIR_ENV,
  type BuiltinPiLaunchConfig,
} from '@evidence/agent';

export type ResolveModelingConfig = () => Promise<BuiltinPiLaunchConfig>;

/** Read explicit CLI configuration once and keep the provider credential in memory. */
export function modelingConfig(): ResolveModelingConfig {
  const config = process.env[AI_HARNESS_CONFIG_ENV];
  const agentDir = process.env[PI_AGENT_DIR_ENV];
  delete process.env[AI_HARNESS_CONFIG_ENV];
  return async () => {
    if (!config || !agentDir) throw Error('AI_NOT_CONFIGURED');
    let model: Pick<
      BuiltinPiLaunchConfig,
      'providerId' | 'modelId' | 'thinkingLevel' | 'apiKey'
    >;
    try {
      model = JSON.parse(config);
    } catch {
      throw Error('无效的 Pi 模型配置。');
    }
    if (
      !isAbsolute(agentDir) ||
      typeof model?.providerId !== 'string' ||
      !model.providerId ||
      typeof model.modelId !== 'string' ||
      !model.modelId ||
      (model.thinkingLevel !== undefined &&
        !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(
          model.thinkingLevel,
        )) ||
      (model.apiKey !== undefined && typeof model.apiKey !== 'string')
    )
      throw Error('无效的 Pi 模型配置。');
    const { providerId, modelId, thinkingLevel, apiKey } = model;
    return { agentDir, providerId, modelId, thinkingLevel, apiKey };
  };
}
