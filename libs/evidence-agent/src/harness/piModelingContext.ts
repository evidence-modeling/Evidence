import {
  getCurrentSystemPrompt,
  getCurrentTools,
  normalizeContext,
  type Message,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { isRecord } from '@evidence/schema';
import type { PiInputEstimate, PiModelingTurn } from './piModelingRunner.js';
import { validModelingUsage, withoutModelingUsage } from './piModelingUsage.js';

// Count non-ASCII bytes conservatively for multilingual Evidence inputs.
function estimate(value: unknown) {
  return Math.ceil(Buffer.byteLength(JSON.stringify(value) ?? '') / 3) + 8;
}

export function estimateModelingContext(
  context: TranscriptContext,
  input: PiModelingTurn['input'],
): PiInputEstimate {
  const parts: PiInputEstimate = {
    instructions: estimate(getCurrentSystemPrompt(context.messages)),
    tools: estimate(getCurrentTools(context.messages)),
    user: 0,
    state: 0,
    generation: 0,
    model: 0,
    guide: 0,
  };
  let firstUser = true;
  for (const message of context.messages) {
    switch (message.role) {
      case 'system':
        break;
      case 'user': {
        if (firstUser) {
          const { state, currentSlice, carriedSources, ...user } = input;
          parts.state += estimate(state);
          parts.model += estimate(currentSlice) + estimate(carriedSources);
          parts.user += estimate(user);
          firstUser = false;
        } else parts.user += estimate(message.content);
        break;
      }
      case 'assistant':
        for (const part of message.content) {
          if (part.type === 'toolCall') {
            parts.generation += estimate(part.name) + estimate(part.arguments);
          } else {
            parts.generation += estimate(
              part.type === 'thinking' ? part.thinking : part.text,
            );
          }
        }
        break;
      case 'toolResult': {
        // Write receipts and diagnostics describe the generated candidate,
        // not additional source material selected by a read.
        const part =
          message.toolName === 'execute'
            ? 'generation'
            : message.toolName === 'read_guide'
              ? 'guide'
              : 'model';
        parts[part] += estimate(message.content);
        break;
      }
    }
  }
  return parts;
}

function isRetrievableRead(message: Message, readTools: ReadonlySet<string>) {
  if (
    message.role !== 'toolResult' ||
    message.isError ||
    !readTools.has(message.toolName) ||
    (message.toolName !== 'read_guide' && message.toolName !== 'inspect') ||
    !isRecord(message.details)
  ) {
    return false;
  }
  if (message.details.status === 'duplicate_read') return true;
  if (message.details.status !== 'ok' || !isRecord(message.details.data))
    return false;
  return (
    message.toolName === 'read_guide' ||
    (typeof message.details.data.view === 'string' &&
      message.details.data.view !== 'operation')
  );
}

interface ReadExchange {
  start: number;
  end: number;
  calls: string[];
}

/** A provider-only projection. Pi's history and recorded tool receipts are never edited. */
export class ModelingContextProjection {
  // A modeling run uses one append-only transcript with Pi compaction and
  // context edits disabled. Its positions survive Pi rebuilding message objects.
  private readonly omitted = new Set<number>();
  private staleUsageBefore = 0;

  constructor(
    private readonly readTools: ReadonlySet<string>,
    private readonly forgetReadResults?: (ids: readonly string[]) => void,
  ) {}

  get changed() {
    return this.omitted.size !== 0;
  }

  apply(context: TranscriptContext): TranscriptContext {
    let messages: Message[] | undefined;
    for (const [index, original] of context.messages.entries()) {
      if (this.omitted.has(index)) {
        messages ??= context.messages.slice(0, index);
        continue;
      }
      // Invalid counts or counts for a pre-eviction prefix cannot size this request.
      if (
        original.role === 'assistant' &&
        (!validModelingUsage(original.usage) || index < this.staleUsageBefore)
      ) {
        messages ??= context.messages.slice(0, index);
        messages.push(withoutModelingUsage(original));
      } else messages?.push(original);
    }
    return messages ? normalizeContext({ messages }) : context;
  }

  // Keep the latest exchange, mixed read/write batches, permission/state and
  // operation receipts. Older guide and inspect reads can be fetched again.
  findOlderExchange(context: TranscriptContext): ReadExchange | undefined {
    const messages = context.messages;
    const latest = messages.findLastIndex(({ role }) => role === 'assistant');
    let occurrences: Map<string, number> | undefined;
    for (let start = 0; start < latest; start++) {
      const message = messages[start];
      if (
        message.role !== 'assistant' ||
        this.omitted.has(start) ||
        message.stopReason !== 'toolUse' ||
        message.content.some((part) => part.type === 'text' && part.text.trim())
      ) {
        continue;
      }
      const expected = new Map<string, string>();
      for (const part of message.content) {
        if (part.type === 'toolCall') expected.set(part.id, part.name);
      }
      if (expected.size === 0) continue;
      const calls: string[] = [];
      let end = start + 1;
      for (; end < latest && expected.size > 0; end++) {
        const result = messages[end];
        if (
          result.role !== 'toolResult' ||
          expected.get(result.toolCallId) !== result.toolName ||
          !isRetrievableRead(result, this.readTools)
        ) {
          break;
        }
        expected.delete(result.toolCallId);
        calls.push(result.toolCallId);
      }
      if (expected.size !== 0 || messages[end]?.role === 'toolResult') continue;
      // Loop's release callback addresses visible reads by call ID. Don't
      // release empty or ambiguous IDs, even though positions identify the batch.
      if (!occurrences) {
        const counts = new Map<string, number>();
        const record = (id: string) =>
          counts.set(id, (counts.get(id) ?? 0) + 1);
        for (const [index, entry] of messages.entries()) {
          if (this.omitted.has(index)) continue;
          if (entry.role === 'toolResult') record(entry.toolCallId);
          if (entry.role === 'assistant') {
            for (const part of entry.content) {
              if (part.type === 'toolCall') record(part.id);
            }
          }
        }
        occurrences = counts;
      }
      if (calls.every((id) => id.trim() && occurrences?.get(id) === 2)) {
        return { start, end, calls };
      }
    }
    return undefined;
  }

  evictExchange(context: TranscriptContext, exchange: ReadExchange) {
    for (let index = exchange.start; index < exchange.end; index++) {
      this.omitted.add(index);
    }
    this.staleUsageBefore = context.messages.length;
    this.forgetReadResults?.(exchange.calls);
  }

  evictOldRead(context: TranscriptContext): boolean {
    const exchange = this.findOlderExchange(context);
    if (!exchange) return false;
    this.evictExchange(context, exchange);
    return true;
  }
}
