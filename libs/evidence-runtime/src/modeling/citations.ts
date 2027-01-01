import { randomUUID } from 'node:crypto';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from '@evidence/model-core';
import {
  ModelingInspectResponseSchema,
  sameModelingBase,
  type ModelingBase,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import {
  digestCanonicalJson,
  equalJsonData,
  isRecord,
  JSON_VALUE_SCHEMAS,
} from '@evidence/schema';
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
  citationMarks?: { end: number; sources: number[] }[];
  unresolved: string[];
  candidates?: string[];
  intent?: 'modify_story';
}

const citationKey = z.string().regex(/^[\w-]{1,64}$/);
const calculation = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  op: z.literal('multiply'),
  operands: z.tuple([citationKey, citationKey]),
});
const finalAnswer = z.strictObject({
  answer: z.string().regex(/\S/).max(16000),
  citations: z.array(citationKey).max(24),
  unresolved: z.array(z.string().regex(/\S/).max(1000)).max(10),
  candidates: z.array(z.string().trim().min(1).max(160)).max(5).optional(),
  intent: z.literal('modify_story').optional(),
  calculations: z.array(calculation).max(4).optional(),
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

export class CitationLedger {
  private readonly issued = new Map<string, ModelingCitation>();
  private readonly keys = new Map<string, string>();
  private readonly prefix = `src_${randomUUID().slice(0, 8)}_`;

  collect(
    base: ModelingBase,
    sources: Source[],
    includeKnown = false,
  ): IssuedModelingSource[] {
    return sources.flatMap((source) => {
      const key = digestCanonicalJson([base, source]);
      let citation = this.keys.get(key);
      if (citation && !includeKnown) return [];
      if (!citation) {
        citation = this.prefix + this.issued.size;
        this.keys.set(key, citation);
        this.issued.set(citation, { ...source, base });
      }
      return [{ ...source, citation }];
    });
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
  if (entries.some((entry) => !sameModelingBase(entry.base, base)))
    return false;
  const missing = new Set(entries);
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const result = ModelingInspectResponseSchema.safeParse(
      await port.call(
        'inspect',
        {
          view: 'sources',
          ref,
          fields,
          depth: 0,
          limit: fields.length,
          cursor,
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
    for (const item of result.data.items) {
      for (const entry of missing) {
        if (
          sameModelingRef(item.ref, entry.ref) &&
          item.field === entry.field &&
          item.fieldLabel === entry.fieldLabel &&
          item.valueType === entry.valueType &&
          item.provenance === entry.provenance &&
          equalJsonData(item.value, entry.value) &&
          equalJsonData(item.declaration ?? null, entry.declaration ?? null) &&
          equalJsonData(item.origin ?? null, entry.origin ?? null)
        )
          missing.delete(entry);
      }
    }
    cursor = result.data.nextCursor;
    if (cursor && seen.has(cursor)) return false;
    if (cursor) seen.add(cursor);
  } while (cursor && missing.size);
  return !missing.size;
}

function numericSource(value: ModelingCitation['value']) {
  if (isRecord(value)) {
    const money = JSON_VALUE_SCHEMAS.money.safeParse(value);
    if (!money.success) return;
    return {
      units: BigInt(money.data.minorUnits),
      scale: 0,
      currency: money.data.currency,
    };
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (Number.isInteger(value) && !Number.isSafeInteger(value))
  )
    return;
  const [coefficient, exponent = '0'] = String(value).split('e');
  const scale = (coefficient.split('.')[1]?.length ?? 0) - Number(exponent);
  return { units: BigInt(coefficient.replace('.', '')), scale };
}

function multiplySources(a: ModelingCitation, b: ModelingCitation) {
  if (
    !a.origin ||
    !b.origin ||
    !sameModelingRef(a.ref, b.ref) ||
    !sameModelingBase(a.base, b.base) ||
    a.field === b.field
  )
    return;
  const left = numericSource(a.value);
  const right = numericSource(b.value);
  if (!left || !right || (left.currency && right.currency)) return;
  let units = left.units * right.units;
  let scale = left.scale + right.scale;
  if (scale < 0) {
    units *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale--;
  }
  const currency = left.currency ?? right.currency;
  if (currency) {
    const minorUnits = Number(units);
    if (scale !== 0 || !Number.isSafeInteger(minorUnits)) return;
    return formatBusinessQuantity(
      { valueType: 'money' },
      { currency, minorUnits },
      'symbol',
    );
  }
  if (scale === 0) return String(units);
  const digits = String(units < 0n ? -units : units).padStart(scale + 1, '0');
  return `${units < 0n ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

export function renderModelingAnswer(
  answer: string,
  cited: ReadonlyMap<string, ModelingCitation>,
  calculations?: z.infer<typeof finalAnswer>['calculations'],
  rehearsedSimulation = false,
) {
  const positions = new Map<string, number>();
  let hasSimulation = rehearsedSimulation;
  let hasOtherSource = false;
  for (const [key, citation] of cited) {
    positions.set(key, positions.size + 1);
    if (citation.provenance === 'simulation') hasSimulation = true;
    else hasOtherSource = true;
  }
  const marks: NonNullable<ModelingTaskAnswer['citationMarks']> = [];
  let computed: Map<string, { value: string; sources: number[] }> | undefined;
  const simulationLabel = hasOtherSource ? '（模拟样例）' : '';
  const caveat = hasSimulation
    ? '本回答使用了模拟样例，不能据此确认实际业务记录。\n\n'
    : '';
  for (const {
    id,
    operands: [left, right],
  } of calculations ?? []) {
    computed ??= new Map();
    if (computed.has(id)) return;
    const a = cited.get(left);
    const b = cited.get(right);
    const value = a && b && multiplySources(a, b);
    if (value === undefined) return;
    computed.set(id, {
      value:
        a?.provenance === 'simulation' || b?.provenance === 'simulation'
          ? value + simulationLabel
          : value,
      sources: [positions.get(left)!, positions.get(right)!],
    });
  }
  let invalid = false;
  let shift = caveat.length;
  function mark(end: number, sources: number[]) {
    const previous = marks.at(-1);
    if (previous?.end === end) {
      for (const source of sources)
        if (!previous.sources.includes(source)) previous.sources.push(source);
    } else marks.push({ end, sources });
  }
  const text = answer.replace(
    /\{\{([^{}]*)\}\}/g,
    (match, id: string, offset: number) => {
      const substitute = (value: string, sources: number[]) => {
        shift += value.length - match.length;
        if (value.length) mark(offset + match.length + shift, sources);
        return value;
      };
      if (id.startsWith('calc:')) {
        const result = computed?.get(id.slice(5));
        if (result) return substitute(result.value, result.sources);
      }
      const markOnly = id.startsWith('cite:');
      const key = markOnly ? id.slice(5) : id;
      const citation = cited.get(key);
      if (!citation) {
        invalid = true;
        return '';
      }
      if (markOnly) {
        if (!answer.slice(0, offset).trim()) {
          invalid = true;
          return '';
        }
        mark(offset + shift, [positions.get(key)!]);
        return substitute('', []);
      }
      const { value: sourceValue, provenance } = citation;
      const label = provenance === 'simulation' ? simulationLabel : '';
      if (
        isRecord(sourceValue) &&
        JSON_VALUE_SCHEMAS.money.safeParse(sourceValue).success
      ) {
        const amount = formatBusinessQuantity(
          { valueType: 'money' },
          sourceValue,
          'symbol',
        );
        if (amount !== undefined)
          return substitute(amount + label, [positions.get(id)!]);
      }
      if (typeof sourceValue === 'string' || typeof sourceValue === 'number') {
        const time =
          typeof sourceValue === 'string' &&
          (citation.valueType === 'timestamp' || citation.field === 'asOf')
            ? formatBusinessTimestamp(sourceValue)
            : undefined;
        return substitute((time ?? String(sourceValue)) + label, [
          positions.get(id)!,
        ]);
      }
      invalid = true;
      return '';
    },
  );
  if (invalid || /\{\{|\}\}|src_[a-f0-9]{8}_\d+/i.test(text)) return;
  if (!text) return;
  return {
    answer: caveat + text,
    ...(marks.length && { citationMarks: marks }),
  };
}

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
