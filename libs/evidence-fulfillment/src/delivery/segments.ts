import type { EvidenceEntityAST } from '@evidence/schema';

export interface SegmentAllocator {
  segmentOf(id: string): string;
}

import { rawSegmentOf, pluralSegmentOf } from '@evidence/model-core';
export { rawSegmentOf, pluralSegmentOf };

export const itemParameterOf = (
  entityKey: string,
  style: 'contract' | 'evidence' | 'domain',
): string => {
  if (style === 'contract') return 'contractId';
  const noun = rawSegmentOf(entityKey);
  return (
    (style === 'evidence' ? operationIdFor('', noun) : noun.split('-').at(-1)) +
    'Id'
  );
};

const stableSuffix = (seed: string): string => {
  let hash = 2166136261;
  for (const character of seed)
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
};

interface SegmentCandidate {
  id: string;
  base: string;
  seed: string;
}

export const createSegmentAllocator = (
  candidates: readonly SegmentCandidate[],
  reserved: readonly string[] = [],
): SegmentAllocator => {
  const groups = new Map<string, Map<string, string>>();
  for (const { id, base, seed } of candidates) {
    const group = groups.get(base) ?? new Map<string, string>();
    group.set(id, seed);
    groups.set(base, group);
  }
  const assignment = new Map<string, string>();
  for (const [base, group] of groups) {
    for (const [id, seed] of group)
      assignment.set(
        id,
        group.size === 1 && !reserved.includes(base)
          ? base
          : base + '-' + stableSuffix(seed),
      );
  }
  if (
    new Set([...assignment.values(), ...reserved]).size !==
    assignment.size + reserved.length
  )
    throw new Error('API segment allocation collision');
  return {
    segmentOf: (id) => {
      const segment = assignment.get(id);
      if (segment === undefined)
        throw new Error(`No API segment allocated for '${id}'.`);
      return segment;
    },
  };
};

export const createEntitySegmentAllocator = (
  refs: readonly string[],
  keyOf: (ref: string) => string,
  segmentFor: (key: string, ref: string) => string = rawSegmentOf,
  reserved?: readonly string[],
): SegmentAllocator =>
  createSegmentAllocator(
    refs.map((id) => {
      const key = keyOf(id);
      return { id, base: segmentFor(key, id), seed: key };
    }),
    reserved,
  );

const evidenceQualifiers: Record<EvidenceEntityAST['kind'], string> = {
  rfp: 'rfp',
  proposal: 'proposal',
  contract: 'contract',
  fulfillment_request: 'request',
  fulfillment_confirmation: 'confirmation',
  other_evidence: 'evidence',
};

export function allocateResourceRoots(
  roots: readonly {
    id: string;
    key: string;
    evidenceKind?: EvidenceEntityAST['kind'];
  }[],
) {
  const counts = new Map<string, number>();
  for (const { key } of roots) {
    const plural = pluralSegmentOf(key);
    counts.set(plural, (counts.get(plural) ?? 0) + 1);
  }
  const nouns = new Map(
    roots.map(({ id, key, evidenceKind }) => [
      id,
      evidenceKind !== undefined && counts.get(pluralSegmentOf(key))! > 1
        ? `${rawSegmentOf(key)}-${evidenceQualifiers[evidenceKind]}`
        : rawSegmentOf(key),
    ]),
  );
  const segments = createSegmentAllocator(
    roots.map(({ id, key }) => ({
      id,
      base: pluralSegmentOf(nouns.get(id)!),
      seed: key,
    })),
  );
  return { segments, nounOf: (id: string) => nouns.get(id)! };
}

export const operationIdFor = (verb: string, businessName: string): string => {
  const words =
    `${verb} ${businessName.replaceAll('.', ' ').replaceAll('-', ' ')}`
      .split(/\s+/)
      .filter((word) => word !== '');

  return words
    .map((word, index) =>
      index === 0
        ? word.toLowerCase()
        : `${word.charAt(0).toUpperCase()}${word.slice(1)}`,
    )
    .join('');
};
