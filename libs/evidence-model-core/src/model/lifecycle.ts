import {
  EvidenceKind,
  EvidenceStage,
  type ContextEntityAST,
  type EntityAST,
  type EvidenceEntityAST,
} from '@evidence/schema';

const stageOfKind = (kind: EvidenceKind): EvidenceStage | null =>
  kind === 'other_evidence' ? null : EvidenceKind.entries[kind].stage;

export const lifecycleStageRank = (stage: EvidenceStage): number =>
  EvidenceStage.ids.indexOf(stage);

export const furthestLifecycleStage = (
  a: EvidenceStage | null,
  b: EvidenceStage | null,
): EvidenceStage | null => {
  if (a === null) {
    return b;
  }

  if (b === null) {
    return a;
  }

  return lifecycleStageRank(a) >= lifecycleStageRank(b) ? a : b;
};

export const lifecycleStageOf = (entity: EntityAST): EvidenceStage | null =>
  entity.category === 'evidence' ? stageOfKind(entity.kind) : null;

export const lifecycleStageOfContext = (
  context: ContextEntityAST,
  members: readonly EntityAST[] = [],
): EvidenceStage | null => {
  if (context.kind === 'contract') {
    return 'contract';
  }

  if (context.kind === 'domain') {
    return null;
  }

  let stage: EvidenceStage | null = null;

  for (const member of members) {
    if (member.category !== 'evidence') {
      continue;
    }

    stage = furthestLifecycleStage(stage, stageOfKind(member.kind));
  }

  return stage ?? 'rfp';
};

export function evidenceStageOf(
  entity: EvidenceEntityAST,
  context?: ContextEntityAST,
  options?: {
    readonly contextMembers?: readonly EntityAST[];
    readonly referencedStages?: readonly EvidenceStage[];
  },
): EvidenceStage | undefined {
  if (context?.kind === 'domain') return undefined;
  if (entity.kind !== 'other_evidence')
    return EvidenceKind.entries[entity.kind].stage;
  if (entity.stage !== undefined || context === undefined) return entity.stage;
  if (context.kind !== 'pre_contract') return 'fulfillment';

  if (options?.referencedStages?.includes('proposal')) return 'proposal';
  if (options?.referencedStages?.includes('rfp')) return 'rfp';
  return lifecycleStageOfContext(context, options?.contextMembers) ?? undefined;
}
