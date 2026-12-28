import {
  isContextOverflow,
  type AssistantMessage,
} from '@earendil-works/pi-ai';

const noUsage: AssistantMessage['usage'] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const requiredCounts = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'totalTokens',
] as const;
const optionalCounts = ['reasoning', 'cacheWrite1h'] as const;

export function validModelingUsage(
  usage: AssistantMessage['usage'] | null | undefined,
): usage is AssistantMessage['usage'] {
  if (!usage) return false;
  for (const key of requiredCounts) {
    if (!Number.isSafeInteger(usage[key]) || usage[key] < 0) return false;
  }
  for (const key of optionalCounts) {
    const count = usage[key];
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 0))
      return false;
  }
  const { input, output, cacheRead, cacheWrite } = usage;
  return Number.isSafeInteger(input + output + cacheRead + cacheWrite);
}

export function withoutModelingUsage(
  message: AssistantMessage,
): AssistantMessage {
  return { ...message, usage: noUsage };
}

export function isModelingContextOverflow(
  message: AssistantMessage,
  window: number,
) {
  if (message.stopReason === 'error') return isContextOverflow(message);
  if (window <= 0 || !validModelingUsage(message.usage)) return false;
  const { input, cacheRead, cacheWrite, output } = message.usage;
  const promptTokens = input + cacheRead + cacheWrite;
  if (message.stopReason === 'stop' || message.stopReason === 'toolUse') {
    return promptTokens > window;
  }
  // Some providers accept the oversize prompt, then return a zero-token
  // length stop with the input filling the window (Pi's 99% threshold).
  return (
    message.stopReason === 'length' &&
    output === 0 &&
    promptTokens >= window * 0.99
  );
}
