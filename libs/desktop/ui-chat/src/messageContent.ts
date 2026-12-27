import type { ThreadMessageLike } from '@assistant-ui/react';

type Part = Exclude<ThreadMessageLike['content'], string>[number];
type AttachmentPart = NonNullable<
  ThreadMessageLike['attachments']
>[number]['content'][number];

export const unsupportedContentName = 'evidence-unsupported-content';
export const unsupportedHistoryPart = {
  type: `data-${unsupportedContentName}`,
  data: null,
} as const;

// Only assistant image parts go through assistant-ui's base64 URL validator.
const assistantImageUrl =
  /^(data:image\/[^;,]+(?:;[^;,]+)*;base64,|https:\/\/|blob:)/i;

function readablePart(part: AttachmentPart): AttachmentPart;
function readablePart(
  part: Part,
  assistant: boolean,
  dataPartNames?: readonly string[],
): Part;
function readablePart(
  part: Part,
  assistant = false,
  dataPartNames?: readonly string[],
): Part {
  switch (part?.type) {
    case 'text':
      if (typeof part.text === 'string') return part;
      break;
    case 'image':
      if (
        typeof part.image === 'string' &&
        (assistant ? assistantImageUrl.test(part.image) : part.image.trim())
      )
        return part;
      break;
    case 'file':
      if (typeof part.data === 'string' && typeof part.mimeType === 'string')
        return part;
      break;
    case 'reasoning':
      if (
        assistant &&
        (typeof part.text === 'string' ||
          typeof part.unstable_summary === 'string')
      )
        return part;
      break;
    case 'tool-call':
      if (assistant && typeof part.toolName === 'string') return part;
      break;
    case 'source':
      if (
        assistant &&
        typeof part.id === 'string' &&
        (part.sourceType === 'url'
          ? typeof part.url === 'string'
          : part.sourceType === 'document' &&
            typeof part.title === 'string' &&
            typeof part.mediaType === 'string')
      )
        return part;
      break;
    default:
      if (
        assistant &&
        dataPartNames?.length &&
        typeof part?.type === 'string' &&
        part.type.startsWith('data-') &&
        'data' in part &&
        typeof part.data === 'number' &&
        Number.isSafeInteger(part.data) &&
        part.data >= 0 &&
        dataPartNames.includes(part.type.slice(5))
      )
        return part;
  }
  return unsupportedHistoryPart;
}

function mapChanged<T>(
  items: readonly T[],
  convert: (item: T) => T,
): readonly T[] {
  let changed: T[] | undefined;
  for (const [index, item] of items.entries()) {
    const next = convert(item);
    if (next !== item) changed ??= items.slice(0, index);
    changed?.push(next);
  }
  return changed ?? items;
}

/** Keep unsupported history visible without handing it to upstream renderers or copy. */
export function readableMessage(
  message: ThreadMessageLike,
  dataPartNames?: readonly string[],
): ThreadMessageLike {
  if (message.role === 'system') return message;
  const { role, content, attachments } = message;
  const parts =
    typeof content === 'string'
      ? content
      : mapChanged(content, (part) =>
          readablePart(part, role === 'assistant', dataPartNames),
        );
  const materials =
    attachments &&
    mapChanged(attachments, (attachment) => {
      const parts = mapChanged(attachment.content, (part) =>
        readablePart(part),
      );
      return parts === attachment.content
        ? attachment
        : { ...attachment, content: parts };
    });
  return parts === content && materials === attachments
    ? message
    : { ...message, content: parts, attachments: materials };
}
