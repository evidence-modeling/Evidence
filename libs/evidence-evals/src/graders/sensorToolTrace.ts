import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';

export type ToolEvents = Readonly<EvidenceMetadata['toolCalls']>;
export type ToolCall = Extract<
  ToolEvents[number],
  { sessionUpdate: 'tool_call' }
>;
export type IsWrite = (call: ToolCall) => boolean;

export const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
export const objects = (v: unknown) =>
  Array.isArray(v) ? v.filter(object) : [];

export function parseResult(output: unknown): unknown {
  if (typeof output !== 'string') return output;
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

export function completed(call: ToolCall, trace: ToolEvents) {
  return trace.some(
    (e) =>
      e.sessionUpdate === 'tool_call_update' &&
      e.toolCallId === call.toolCallId &&
      e.status === 'completed',
  );
}
