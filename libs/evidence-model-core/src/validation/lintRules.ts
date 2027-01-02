import { isContractContext, type DomainModelDocument } from '@evidence/schema';
import {
  deriveContextMapGraph,
  isContractDependency,
} from '../model/contextMap.js';
import { createDomainGraph } from '../model/graph.js';
import type { FmCheckReport } from './fmCheckSchema.js';

export type ModelAdvisory = FmCheckReport['advisories'][number];

const ANTHROPOMORPHIC_SUFFIXES: readonly string[] = [
  '员',
  '器',
  '师',
  '官',
  '者',
];

const IMPLEMENTATION_SUFFIXES: readonly {
  suffix: string;
  replacement: string;
}[] = [
  { suffix: '算法', replacement: '计算器' },
  { suffix: '计算', replacement: '计算器' },
  { suffix: '逻辑', replacement: '规则器' },
  { suffix: '判定', replacement: '判定器' },
  { suffix: '校验', replacement: '检查器' },
  { suffix: '核算', replacement: '核算员' },
];

const suggestionFor = (label: string): string => {
  const implementation = IMPLEMENTATION_SUFFIXES.find((candidate) =>
    label.endsWith(candidate.suffix),
  );

  if (implementation !== undefined) {
    return `${label.slice(0, -implementation.suffix.length)}${implementation.replacement}`;
  }

  return `${label}器`;
};

export const auditDomainRoleNaming = (
  model: DomainModelDocument,
): ModelAdvisory[] =>
  model.entities
    .filter((entity) => entity.category === 'role' && entity.kind === 'domain')
    .flatMap((entity) => {
      const label = entity.label.trim();
      if (ANTHROPOMORPHIC_SUFFIXES.some((suffix) => label.endsWith(suffix))) {
        return [];
      }

      const suggestion = suggestionFor(label);

      return [
        {
          code: 'ROLE_DOMAIN_NAME_NOT_ANTHROPOMORPHIC' as const,
          entityId: entity.id,
          message: `领域角色「${label}」建议改成能承担动作的名字（如「${suggestion}」），让它是合同可以依赖的能力，而不是一段算法。`,
          suggestion,
        },
      ];
    });

export function auditContractContextConnectivity(
  model: DomainModelDocument,
): ModelAdvisory[] {
  const contracts = model.entities.filter(isContractContext);
  if (contracts.length < 2) return [];

  const graph = createDomainGraph(model);
  const connected = new Set<string>();
  const consumersByDomain = new Map<string, Set<string>>();
  for (const edge of deriveContextMapGraph(graph).edges) {
    if (isContractDependency(graph, edge)) {
      connected.add(edge.sourceRef);
      connected.add(edge.targetRef);
    } else if (
      edge.kind === 'domain' &&
      isContractContext(graph.getEntity(edge.sourceRef))
    ) {
      const consumers =
        consumersByDomain.get(edge.targetRef) ?? new Set<string>();
      consumers.add(edge.sourceRef);
      consumersByDomain.set(edge.targetRef, consumers);
    }
  }
  for (const consumers of consumersByDomain.values())
    if (consumers.size >= 2) for (const id of consumers) connected.add(id);

  return contracts
    .filter(({ id }) => !connected.has(id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, label }) => ({
      code: 'CONTRACT_CONTEXT_ISOLATED',
      entityId: id,
      message: `合同上下文「${label}」与模型内其他合同既无能力供给或凭证依赖，也未共享领域标的物上下文；请确认是否遗漏了跨合同协作关系，或应将其拆分为独立模型。`,
      suggestion:
        '通过能力插槽（plays_role）、跨合同凭证引用或共享领域上下文建立协同，或在独立项目中维护该合同。',
    }));
}

export function auditUnpairedRequests(
  model: DomainModelDocument,
): ModelAdvisory[] {
  return createDomainGraph(model)
    .fulfillmentDefinitions()
    .filter(
      (definition) =>
        !definition.confirmations.length &&
        !definition.confirmationRoles.length,
    )
    .map(({ request }) => ({
      code: 'UNPAIRED_FULFILLMENT_REQUEST',
      entityId: request.id,
      message: `${request.label} 尚无履约确认。`,
      suggestion: '补充确认故事。',
    }));
}
