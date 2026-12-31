import { renderBrunoPlan } from '@evidence/acceptance';
import type { AcceptancePlanStep } from '@evidence/acceptance-compiler';
import { withoutContractExamples } from '@evidence/api/delivery';
import {
  projectDeliverables,
  readWorkspaceDeliverableInputs,
  simulationReadPolicy,
} from '@evidence/delivery-pipeline';
import {
  workspacePaths,
  type ModelDeliveryProjection,
  type ResolvedWorkspaceConfig,
} from '@evidence/model-io';
import {
  digestBytes,
  digestCanonicalJson as digest,
  type DomainModelDocument,
} from '@evidence/schema';

/** Compare two model revisions under one export policy. Do not publish, grant
 * access, or substitute an existing release for either side of the comparison. */
export function migrationDeliveryProjector(root: string) {
  let effectiveConfig: ResolvedWorkspaceConfig | undefined;
  return async (
    model: DomainModelDocument,
  ): Promise<ModelDeliveryProjection> => {
    effectiveConfig ??= readWorkspaceDeliverableInputs(
      workspacePaths(root),
    ).effectiveConfig;
    const ruleResults = new Map<string, string>();
    const { contract, delivery, compiledAcceptance } =
      await projectDeliverables(model, {
        effectiveConfig,
        openapi: true,
        tests: true,
        authorizeEntitlement: simulationReadPolicy(root),
        observeRules(story, ref, outcomes, transitions) {
          const key = `${story}/${ref}`;
          for (const [i, outcome] of outcomes.entries())
            ruleResults.set(`${key}/${i}:${outcome.ruleRef}`, digest(outcome));
          for (const [i, transition] of transitions?.entries() ?? [])
            ruleResults.set(`${key}/deadline:${i}`, digest(transition));
        },
      });
    if (!compiledAcceptance) throw Error('Missing compiled acceptance plan.');

    const operations = new Map<string, string>();
    const requestSchemas = new Map<string, string>();
    const responseSchemas = new Map<string, string>();
    const componentSchemas = new Map<string, string>();
    const authorization = new Map<string, string>();
    const routes = new Map(delivery.routes.map((r) => [r.operationId, r]));
    for (const [path, item] of Object.entries(contract.paths)) {
      for (const [verb, operation] of Object.entries(item)) {
        const key = `${verb.toUpperCase()} ${path}`;
        const { operationId, requestBody, parameters, responses, security } =
          operation;
        operations.set(key, digest(operationId));
        if (requestBody || parameters)
          requestSchemas.set(
            key,
            digest(withoutContractExamples({ parameters, requestBody })),
          );
        responseSchemas.set(
          key,
          digest(withoutContractExamples({ responses })),
        );
        const route = operationId && routes.get(operationId);
        authorization.set(
          key,
          digest({
            security: security ?? contract.security,
            schemes: contract.components.securitySchemes,
            ...(route && {
              requiresAuth: route.requiresAuth,
              parties: route.allowedPartyRoleRefs,
              callbacks: route.allowedCallbackRoleRefs,
              owners: route.domainWrite?.ownerRoleRefs,
              access: route.access,
            }),
          }),
        );
      }
    }
    // Retain referenced schema bodies as well as the operation-local pointers.
    for (const [key, schema] of Object.entries(contract.components.schemas))
      componentSchemas.set(
        key,
        digest(withoutContractExamples(schema, 'schema')),
      );

    const { plan, result } = renderBrunoPlan(compiledAcceptance, delivery);
    const positiveSteps = new Map<string, string>();
    const negativeSteps = new Map<string, string>();
    const stepDigests = new WeakMap<AcceptancePlanStep, string>();
    for (const { steps, ...flow } of plan.data.flows) {
      const context = digest(flow);
      for (const [index, step] of steps.entries()) {
        const key = `${flow.id}/${index}:${step.occurrenceId}`;
        let content = stepDigests.get(step);
        if (!content) {
          content = digest(step);
          stepDigests.set(step, content);
        }
        const target =
          flow.origin !== 'authored' || step.status >= 400
            ? negativeSteps
            : positiveSteps;
        target.set(key, digest([context, content]));
        // The compiler only emits a rule case after checking the actual
        // rejection status, problem code and failed rule on the isolated prefix.
        if (flow.counterexample && step.provenance.purpose === 'negative')
          ruleResults.set(
            `${key}/${flow.counterexample.ruleRef}`,
            digest([step.status, step.assertions]),
          );
      }
    }
    const bruno = new Map<string, string>();
    for (const [path, content] of Object.entries(result.data.files))
      if (path.endsWith('.bru') || path === 'bruno.json')
        bruno.set(path, digestBytes(content));
    // The model/plan digests change with the source format, not the requests.
    const { planDigest: _planDigest, ...binding } = result.data.binding.data;
    bruno.set('bruno-tool-binding.json', digest(binding));
    return {
      operations,
      requestSchemas,
      responseSchemas,
      componentSchemas,
      authorization,
      positiveSteps,
      negativeSteps,
      bruno,
      ruleResults,
    };
  };
}
