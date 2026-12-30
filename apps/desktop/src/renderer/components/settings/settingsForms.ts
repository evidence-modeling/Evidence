import { z } from 'zod';
import type {
  AiConfigStatus,
  AiThinkingLevel,
  CustomProviderEndpoint,
} from '@evidence/desktop-contracts/aiConfig';
import {
  customEndpointSchema,
  type modelSelectionSchema,
  providerKeySchema,
} from '@evidence/desktop-contracts/aiConfigSchema';

export type BuiltinSettingsValues = z.input<typeof modelSelectionSchema>;
export type KeyDrafts = { apiKeys: Record<string, string> };

export function builtinSettingsDefaults(
  status: AiConfigStatus | null,
): BuiltinSettingsValues {
  return {
    providerId: status?.activeProviderId ?? 'openai',
    modelId: status?.activeModelId ?? '',
    thinkingLevel: status?.thinkingLevel,
  };
}

export const customEndpointFormSchema = customEndpointSchema.extend({
  id: z.string().trim().pipe(customEndpointSchema.shape.id),
  modelIds: z
    .string()
    .transform((text) =>
      text
        .split(/[,，]/)
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .pipe(customEndpointSchema.shape.modelIds),
  apiKey: providerKeySchema,
});
export type CustomEndpointValues = z.input<typeof customEndpointFormSchema>;

export function customEndpointDefaults(
  endpoint: CustomProviderEndpoint | null,
): CustomEndpointValues {
  return {
    id: endpoint?.id ?? '',
    name: endpoint?.name ?? '',
    baseURL: endpoint?.baseURL ?? '',
    api: endpoint?.api ?? 'openai-completions',
    modelIds: endpoint?.modelIds.join(', ') ?? '',
    apiKey: '',
  };
}

export function modelThinkingLevel(
  available: readonly AiThinkingLevel[],
  preferred: AiThinkingLevel = 'off',
) {
  return available.includes(preferred) ? preferred : available[0];
}
