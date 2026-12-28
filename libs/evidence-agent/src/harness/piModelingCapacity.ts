import {
  type Api,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  clampMaxTokensToContext,
  MIN_ANSWER_TOKENS,
  thinkingBudgetForLevel,
} from '@earendil-works/pi-ai/api/simple-options';
import { isRecord } from '@evidence/schema';

// Responses clamps up to 16. Legacy Claude thinking requires at least 1,024
// thinking tokens and a strictly larger total (adaptive thinking has no minimum).
const RESPONSES_MIN_OUTPUT = 16;
const MIN_THINKING = 1024;

function outputMinimum(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
  subscription: boolean | undefined,
) {
  if (model.api === 'azure-openai-responses') return RESPONSES_MIN_OUTPUT;
  if (
    model.api === 'openai-responses' ||
    model.api === 'openai-codex-responses'
  ) {
    const { compat } = model as Model<'openai-responses'>;
    // Pi omits this field for Sign in with ChatGPT on the regular Responses API.
    const signIn =
      model.api === 'openai-responses' &&
      model.provider === 'openai' &&
      model.baseUrl === 'https://api.openai.com/v1' &&
      (options?.apiKey === undefined
        ? subscription === true
        : !options.apiKey.startsWith('sk-'));
    return compat?.supportsMaxOutputTokens === false || signIn
      ? 1
      : RESPONSES_MIN_OUTPUT;
  }
  if (model.reasoning && options?.reasoning) {
    if (model.api === 'anthropic-messages') {
      const { compat } = model as Model<'anthropic-messages'>;
      if (!compat?.forceAdaptiveThinking && !compat?.supportsMidConvoEffort)
        return MIN_THINKING + 1;
    }
    if (model.api === 'bedrock-converse-stream') {
      const names = [model.id, model.name].map((name) =>
        name.toLowerCase().replace(/[\s_.:/]+/g, '-'),
      );
      if (
        names.some((name) => name.includes('claude')) &&
        !names.some((name) =>
          /opus-(4-[678]|5)|sonnet-(4-6|5)|haiku-5|fable-5/.test(name),
        )
      ) {
        return MIN_THINKING + 1;
      }
    }
  }
  return 1;
}

export function modelingOutputCapacity(
  model: Model<Api>,
  context: TranscriptContext,
  inputTokens: number,
  options?: SimpleStreamOptions,
  subscription?: boolean,
) {
  const minOutput = outputMinimum(model, options, subscription);
  const room = Math.floor(
    Math.min(
      model.maxTokens,
      model.contextWindow > 0 ? model.contextWindow - inputTokens : Infinity,
    ),
  );
  return {
    minOutput,
    // Pi also applies a conservative context-fit estimate. It is not evidence
    // of overflow: a legal request at the API minimum can still fit the window.
    maxOutput:
      room < minOutput
        ? 0
        : Math.max(minOutput, clampMaxTokensToContext(model, context, room)),
  };
}

export function modelingOutputOptions(
  model: Model<Api>,
  maxTokens: number,
  options?: SimpleStreamOptions,
): SimpleStreamOptions {
  if (
    model.api !== 'anthropic-messages' &&
    model.api !== 'bedrock-converse-stream'
  ) {
    return { maxTokens };
  }
  return {
    maxTokens,
    async onPayload(original, requestModel) {
      const payload =
        (await options?.onPayload?.(original, requestModel)) ?? original;
      if (!isRecord(payload)) return payload;
      const anthropic = model.api === 'anthropic-messages';
      const inference = anthropic ? payload : payload.inferenceConfig;
      if (!isRecord(inference)) return payload;
      // Pi's token-based thinking adapters add their thinking allowance to the
      // supplied maxTokens. Pin the wire total and fit thinking inside it.
      inference[anthropic ? 'max_tokens' : 'maxTokens'] = maxTokens;
      const modelFields = anthropic
        ? payload
        : payload.additionalModelRequestFields;
      const thinking = isRecord(modelFields) ? modelFields.thinking : undefined;
      if (
        isRecord(thinking) &&
        thinking.type === 'enabled' &&
        options?.reasoning
      ) {
        thinking.budget_tokens = Math.min(
          Math.max(
            MIN_THINKING,
            thinkingBudgetForLevel(options.reasoning, options.thinkingBudgets),
          ),
          Math.max(MIN_THINKING, maxTokens - MIN_ANSWER_TOKENS),
        );
      }
      return payload;
    },
  };
}
