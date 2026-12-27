import { randomUUID } from 'node:crypto';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  ModelingInspectResponseSchema,
  sameModelingBase,
  type ModelingBase,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { digestCanonicalJson, equalJsonData, isRecord } from '@evidence/schema';
import { z } from 'zod';

type SourcePage = Extract<
  Extract<
    z.infer<typeof ModelingInspectResponseSchema>,
    { status: 'ok' }
  >['data'],
  { view: 'sources' }
>;
type Source = SourcePage['items'][number];
export type ModelingCitation = Source & { base: ModelingBase };
export type IssuedModelingSource = Source & { citation: string };
export type ModelingCitationResolution =
  | { status: 'ok'; citation: ModelingCitation }
  | { status: 'stale' };
export interface ModelingTaskAnswer {
  answer: string;
  citations: ModelingCitation[];
  unresolved: string[];
}

const finalAnswer = z.strictObject({
  answer: z.string().regex(/\S/).max(16000),
  citations: z.array(z.uuid()).max(24),
  unresolved: z.array(z.string().regex(/\S/).max(1000)).max(10),
});

export function parseModelingAnswer(text: string) {
  if (text.length > 32768) return;
  try {
    return finalAnswer.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export function sameModelingRef(
  a: ModelingRef | null | undefined,
  b: ModelingRef | null | undefined,
) {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

/** The model only sees per-turn keys; it cannot supply a locator or a claimed value. */
export class CitationLedger {
  private readonly issued = new Map<string, ModelingCitation>();
  private readonly keys = new Set<string>();

  collect(base: ModelingBase, sources: Source[]): IssuedModelingSource[] {
    return sources.flatMap((source) => {
      const key = digestCanonicalJson([base, source]);
      if (this.keys.has(key)) return [];
      this.keys.add(key);
      const citation = randomUUID();
      this.issued.set(citation, { ...source, base });
      return [{ ...source, citation }];
    });
  }

  evidence() {
    return [...this.keys];
  }

  async verify(ids: string[], port: ModelingPort, signal?: AbortSignal) {
    const citations: ModelingCitation[] = [];
    const groups = new Map<string, ModelingCitation[]>();
    const cited = new Map<string, ModelingCitation>();
    for (const id of ids) {
      if (cited.has(id)) continue;
      const entry = this.issued.get(id);
      if (!entry) return;
      const group = `${entry.ref.kind}:${entry.ref.id}`;
      const entries = groups.get(group);
      if (entries) entries.push(entry);
      else groups.set(group, [entry]);
      cited.set(id, entry);
      citations.push(entry);
    }
    for (const entries of groups.values()) {
      if (!(await resolve(port, entries, signal))) return;
    }
    return { citations, cited };
  }
}

async function resolve(
  port: ModelingPort,
  entries: ModelingCitation[],
  signal?: AbortSignal,
) {
  const { ref, base } = entries[0];
  const fields = [...new Set(entries.map(({ field }) => field))];
  signal?.throwIfAborted();
  // An item.ref of kind source queries precisely one occurrence; origin.step
  // instead expands ancestry and is not an interchangeable locator.
  const result = ModelingInspectResponseSchema.safeParse(
    await port.call(
      'inspect',
      {
        view: 'sources',
        ref,
        fields,
        depth: 0,
        limit: fields.length,
      },
      signal,
    ),
  ).data;
  if (
    result?.status !== 'ok' ||
    result.data.view !== 'sources' ||
    !sameModelingBase(base, result.base)
  )
    return false;
  const { items } = result.data;
  return entries.every(
    (entry) =>
      sameModelingBase(entry.base, result.base) &&
      items.some(
        (item) =>
          sameModelingRef(item.ref, entry.ref) &&
          item.field === entry.field &&
          equalJsonData(item.value, entry.value) &&
          equalJsonData(item.origin ?? null, entry.origin ?? null),
      ),
  );
}

const yuan = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
});

/** Substitution only uses values re-read at the current base, not figures in prose. */
export function renderModelingAnswer(
  answer: string,
  cited: ReadonlyMap<string, ModelingCitation>,
) {
  let invalid = false;
  const text = answer.replace(/\{\{([^{}]*)\}\}/g, (_match, id: string) => {
    const citation = cited.get(id);
    if (!citation) {
      invalid = true;
      return '';
    }
    const { value } = citation;
    if (
      isRecord(value) &&
      value.currency === 'CNY' &&
      typeof value.minorUnits === 'number' &&
      Number.isSafeInteger(value.minorUnits)
    )
      return yuan.format(value.minorUnits / 100);
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    invalid = true;
    return '';
  });
  if (invalid || /\{\{|\}\}/.test(text)) return;
  return text;
}

/** Recheck scope, snapshot and field on every click; never silently rebind a stale jump. */
export async function resolveModelingCitation(
  port: ModelingPort,
  citation: ModelingCitation,
  signal?: AbortSignal,
): Promise<ModelingCitationResolution> {
  return port.listTools().some(({ name }) => name === 'inspect') &&
    (await resolve(port, [citation], signal))
    ? { status: 'ok' as const, citation }
    : { status: 'stale' as const };
}
