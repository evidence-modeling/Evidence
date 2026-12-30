import { compactCanonicalJson } from '@evidence/schema';
import { AcceptancePlanError } from './acceptancePlanError.js';
import type {
  AcceptancePlan,
  AcceptancePlanStep,
  PublishedAcceptancePlan,
} from './acceptancePlanSchema.js';

type Tables = PublishedAcceptancePlan['data'];

/** First use fixes the index. Never intern on operation ID alone: method probes,
 * capture aliases and truncated async polls can change individual calls. */
function table<T>() {
  const rows: T[] = [];
  const index = new Map<string, number>();
  return {
    rows,
    ref(row: T) {
      const key = compactCanonicalJson(row);
      const existing = index.get(key);
      if (existing !== undefined) return existing;
      const ref = rows.length;
      index.set(key, ref);
      rows.push(row);
      return ref;
    },
  };
}

export function packAcceptancePlan(
  plan: AcceptancePlan,
): PublishedAcceptancePlan {
  const operations = table<Tables['operations'][number]>();
  const assertionSets = table<Tables['assertionSets'][number]>();
  const stepDefinitions = table<Tables['stepDefinitions'][number]>();
  const authored = new Map<string, number[]>();
  const flows = plan.data.flows.map(({ steps, ...flow }) => {
    const refs = steps.map(
      ({
        route,
        fields,
        assertions,
        requiredLinkRels,
        forbiddenLinkRels,
        ...call
      }) => {
        const operationRef = operations.ref({
          route,
          ...(fields && { fields }),
        });
        const assertionSetRef = assertionSets.ref({
          assertions,
          requiredLinkRels,
          ...(forbiddenLinkRels && { forbiddenLinkRels }),
        });
        return stepDefinitions.ref({ ...call, operationRef, assertionSetRef });
      },
    );
    const source = flow.derivation ?? flow.counterexample;
    if (!source) authored.set(flow.id, refs);
    else {
      const flowRef = source.sourceFlowId;
      const base = authored.get(flowRef);
      let stepCount = 0;
      while (
        base &&
        stepCount < refs.length - 1 &&
        base[stepCount] === refs[stepCount]
      )
        stepCount++;
      if (stepCount)
        return {
          ...flow,
          prefix: { flowRef, stepCount },
          steps: refs.slice(stepCount),
        };
    }
    return { ...flow, steps: refs };
  });
  return {
    kind: plan.kind,
    source: plan.source,
    data: {
      ...plan.data,
      flows,
      operations: operations.rows,
      assertionSets: assertionSets.rows,
      stepDefinitions: stepDefinitions.rows,
    },
  };
}

function referenceError(message: string): never {
  throw new AcceptancePlanError('REFERENCE', message);
}

/** Resolve each definition once. Prefixes may point only at earlier authored
 * flows. Execution state and captures belong to the runner, never this table. */
export function resolvePublication(
  wire: PublishedAcceptancePlan,
): AcceptancePlan {
  const { operations, assertionSets, stepDefinitions, flows, ...data } =
    wire.data;
  const usedOperations = new Set<number>();
  const usedChecks = new Set<number>();
  const usedSteps = new Set<number>();
  const definitions = stepDefinitions.map(
    ({ operationRef, assertionSetRef, ...step }, index) => {
      const operation = operations[operationRef];
      const checks = assertionSets[assertionSetRef];
      if (!operation || !checks)
        referenceError(
          `Unknown operation or assertion set in definition ${index}`,
        );
      usedOperations.add(operationRef);
      usedChecks.add(assertionSetRef);
      return { ...step, ...operation, ...checks };
    },
  );
  const authored = new Map<string, AcceptancePlanStep[]>();
  const resolved = flows.map(({ prefix, steps: refs, ...flow }) => {
    let steps: AcceptancePlanStep[] = [];
    const source = flow.derivation ?? flow.counterexample;
    if (prefix) {
      const base = authored.get(prefix.flowRef);
      if (
        !base ||
        prefix.flowRef !== source?.sourceFlowId ||
        prefix.stepCount > base.length
      )
        referenceError(`Invalid prefix in ${flow.id}`);
      steps = base.slice(0, prefix.stepCount);
    }
    for (const ref of refs) {
      const step = definitions[ref];
      if (!step) referenceError(`Unknown step ${ref} in ${flow.id}`);
      usedSteps.add(ref);
      steps.push(step);
    }
    if (!source) authored.set(flow.id, steps);
    return { ...flow, steps };
  });
  if (
    usedOperations.size !== operations.length ||
    usedChecks.size !== assertionSets.length ||
    usedSteps.size !== definitions.length
  )
    referenceError('Unreferenced definition in acceptance plan');
  return {
    kind: wire.kind,
    source: wire.source,
    data: { ...data, flows: resolved },
  };
}
