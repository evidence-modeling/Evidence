import {
  EVIDENCE_KIND_DEFINITIONS,
  vocabularyIds,
  type ContextEntityAST,
  type EntityAST,
  type EvidenceEntityAST,
  type EvidenceKind,
  type EvidenceStage,
} from '@evidence/schema';

export interface LifecycleStageDefinition {
  readonly label: string;
  readonly caption: string;
  readonly englishLabel: string;
}

export const LIFECYCLE_STAGE_DEFINITIONS = {
  rfp: {
    label: '邀请投标',
    caption: '时段：询价、比价、方案征询',
    englishLabel: 'Request for Proposal',
  },
  proposal: {
    label: '投标',
    caption: '时段：报价、方案、套餐',
    englishLabel: 'Proposal',
  },
  contract: {
    label: '合同签约',
    caption: '时刻：签署生效，权责成立',
    englishLabel: 'Contract',
  },
  fulfillment: {
    label: '履约履行',
    caption: '请求是时段，确认是时刻',
    englishLabel: 'Fulfillment',
  },
} as const satisfies Record<string, LifecycleStageDefinition>;

export type LifecycleStage = keyof typeof LIFECYCLE_STAGE_DEFINITIONS;

export const LIFECYCLE_STAGES = vocabularyIds(LIFECYCLE_STAGE_DEFINITIONS);

const stageOfKind = (kind: EvidenceKind): LifecycleStage | null =>
  kind === 'other_evidence' ? null : EVIDENCE_KIND_DEFINITIONS[kind].stage;

export const lifecycleStageRank = (stage: LifecycleStage): number =>
  LIFECYCLE_STAGES.indexOf(stage);

export const furthestLifecycleStage = (
  a: LifecycleStage | null,
  b: LifecycleStage | null,
): LifecycleStage | null => {
  if (a === null) {
    return b;
  }

  if (b === null) {
    return a;
  }

  return lifecycleStageRank(a) >= lifecycleStageRank(b) ? a : b;
};

export const lifecycleStageOf = (entity: EntityAST): LifecycleStage | null =>
  entity.category === 'evidence' ? stageOfKind(entity.kind) : null;

export const lifecycleStageOfContext = (
  context: ContextEntityAST,
  members: readonly EntityAST[] = [],
): LifecycleStage | null => {
  if (context.kind === 'contract') {
    return 'contract';
  }

  if (context.kind === 'domain') {
    return null;
  }

  let stage: LifecycleStage | null = null;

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
    return EVIDENCE_KIND_DEFINITIONS[entity.kind].stage;
  if (entity.stage !== undefined || context === undefined) return entity.stage;
  if (context.kind !== 'pre_contract') return 'fulfillment';

  if (options?.referencedStages?.includes('proposal')) return 'proposal';
  if (options?.referencedStages?.includes('rfp')) return 'rfp';
  return lifecycleStageOfContext(context, options?.contextMembers) ?? undefined;
}
