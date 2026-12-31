import { problemAssertions } from './problemAssertions.js';
import { copyAcceptancePrefix } from './acceptancePrefix.js';
import {
  prepareAggregateRuntime,
  type AggregateCommand,
} from '@evidence/fulfillment';
import {
  canonicalStepRef,
  ruleRejectionContract,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  ownershipRejectionContract,
  type OwnershipRejectionStatus,
} from '@evidence/delivery-contracts';
import {
  compileRuleRejection,
  ruleCases,
  type RuleCase,
} from './ruleCounterexample.js';
import { compilerFail } from './storyCompiler.js';
import {
  derivedNegativeContract,
  type FixedDerivedNegativeRule,
} from './negativeContracts.js';
import type { AcceptanceFlow, AcceptanceStep } from './types.js';
import type { CompiledResourceProgram } from './resourceCompiler.js';

type DomainNegativeRule =
  | FixedDerivedNegativeRule
  | 'auth.foreign_instance'
  | 'domain.before_write'
  | 'domain.on_write';

function rejectionStep(
  source: AcceptanceStep,
  id: string,
  status: number,
  assertions: AcceptanceStep['assertions'],
): AcceptanceStep {
  return {
    ...structuredClone(source),
    ref: `${id}#reject`,
    ...(source.provenance && {
      provenance: { ...source.provenance, purpose: 'negative' },
    }),
    status,
    assertions,
    exampleRef: undefined,
    generatedId: undefined,
    requiresLocation: undefined,
    singletonLocation: undefined,
    responseSchemaRef: undefined,
    captures: {},
    requiredLinkRels: [],
  };
}

/** Replay only successful prefixes. Moving a proven write earlier can break an
 * invariant, repeating it later can violate a state transition. Only emit
 * counterexamples that the actual domain rules reject. */
export function deriveDomainNegativeFlows(
  model: DomainModelDocument,
  compiled: CompiledResourceProgram[],
  auth: boolean,
  ownershipRejectionStatus: OwnershipRejectionStatus,
  includeDerived = true,
  rulesToCheck = ruleCases(model),
) {
  if (!compiled.length) return [];
  const examples = Map.groupBy(rulesToCheck, ({ example }) => example.storyId);
  if (!includeDerived && !examples.size) return [];
  const rules = new Map(model.rules.map((rule) => [rule.id, rule]));
  const seen = new Set<string>();
  const cases: AcceptanceFlow[] = [];
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  let createRuntime: ReturnType<typeof prepareAggregateRuntime> | undefined;
  for (const { flow, story, trace } of compiled) {
    function replay() {
      const runtime = (createRuntime ??= prepareAggregateRuntime(model, {
        ownershipRejectionStatus,
      }))();
      const latest = new Map<string, (typeof trace)[number]>();
      let length = 0;
      return {
        runtime,
        advance(target: number) {
          while (length < target) {
            const entry = trace[length]!;
            if (entry.command && entry.result.ok) {
              if (!runtime.execute(entry.command).ok) return false;
              if (flow.steps[length]!.stepKind) latest.set(entry.root, entry);
            }
            length++;
          }
          return true;
        },
        latest,
      };
    }
    const byRef = Map.groupBy(
      examples.get(story.id) ?? [],
      ({ target }) => target.ref,
    );
    const original = replay();
    let moved: ReturnType<typeof replay> | undefined;
    let movedLength = 0;
    const stepPositions = new Map<string, number>();
    for (const [i, { step }] of trace.entries())
      if (!stepPositions.has(step.id)) stepPositions.set(step.id, i);
    for (const [i, entry] of trace.entries()) {
      const source = flow.steps[i]!;
      const declared = byRef.get(source.ref) ?? [];
      if (includeDerived && auth && entry.result.ok) {
        for (const actor of entry.step.deniedActorRefs ?? []) {
          if (source.route.allowedPartyRoleRefs.includes(actor))
            compilerFail(
              source.ref,
              `Denied actor '${actor}' can execute this operation`,
            );
          const id = `${story.id}__domain__${entry.step.id}__forbidden-${actor}`;
          const rejection = derivedNegativeContract('auth.forbidden_role');
          const denied = rejectionStep(
            source,
            id,
            rejection.status,
            problemAssertions(rejection),
          );
          denied.actingRoleRef = actor;
          cases.push({
            ...flow,
            id,
            origin: 'derived',
            tier: 'derived_negative',
            parentFlowId: story.id,
            derivation: {
              rule: 'auth.forbidden_role',
              sourceFlowId: story.id,
              sourceStepRef: source.ref,
              distinguishingKey: actor,
            },
            steps: [...structuredClone(flow.steps.slice(0, i)), denied],
          });
          seen.add(`${source.route.id}.auth.forbidden_role`);
        }
      }
      if (!entry.command || !entry.result.ok || !source.route.domainWrite) {
        if (declared.length)
          compilerFail(source.ref, 'counterexamples require a domain write');
        continue;
      }
      const { ownerRoleRefs } = source.route.domainWrite;
      const { command, step } = entry;
      function probe(
        rule: DomainNegativeRule | RuleCase,
        length: number,
        change: Partial<AggregateCommand>,
        wire: Partial<AcceptanceStep> = {},
        variant = '',
      ) {
        const key =
          typeof rule === 'string'
            ? `${source.route.id}.${rule}${variant}`
            : `${source.route.id}.domain.${rules.get(rule.ruleRef)?.trigger?.event}`;
        if (typeof rule === 'string' && seen.has(key)) return;
        let replayed = original;
        if (length !== i) {
          if (!moved || movedLength > length) moved = replay();
          movedLength = length;
          replayed = moved;
        }
        if (!replayed.advance(length)) {
          if (typeof rule !== 'string')
            compilerFail(
              source.ref,
              'failed to replay the counterexample prefix',
            );
          return;
        }
        const latest = replayed.latest.get(entry.root);
        const ifMatch = source.ifMatchFrom ? latest?.result.etag : undefined;
        const rejection = replayed.runtime.preview({
          ...command,
          ifMatch,
          ...change,
        });
        const checked =
          typeof rule === 'string'
            ? undefined
            : compileRuleRejection(rule, source, rejection);
        if (rejection.ok) return;
        if (typeof rule === 'string') {
          let expected;
          if (rule === 'domain.before_write' || rule === 'domain.on_write') {
            const failed =
              rejection.failedRuleRef && rules.get(rejection.failedRuleRef);
            if (!failed || `domain.${failed.trigger?.event}` !== rule) return;
            expected = ruleRejectionContract(failed.kind);
          } else {
            expected =
              rule === 'auth.foreign_instance'
                ? ownershipRejectionContract(ownershipRejectionStatus)
                : derivedNegativeContract(rule);
          }
          if (
            expected?.status !== rejection.status ||
            expected.code !== rejection.code
          )
            return;
        }
        seen.add(key);
        const id =
          typeof rule === 'string'
            ? `${story.id}__domain__${step.id}__${rule.replace(/[._]/g, '-')}${variant}`
            : checked!.id;
        const ifMatchFrom =
          ifMatch && latest ? `${story.id}#${latest.step.id}` : undefined;
        const dependencies = [
          step.parentStepRef,
          step.targetStepRef,
          ...Object.values(step.uses ?? {}),
        ].flatMap((ref) => (ref ? [canonicalStepRef(story.id, ref)] : []));
        if (ifMatchFrom) dependencies.push(ifMatchFrom);
        cases.push({
          ...flow,
          id,
          origin: checked ? 'rule_counterexample' : 'derived',
          tier: checked ? 'rule_counterexample' : 'derived_negative',
          parentFlowId: story.id,
          ...(typeof rule === 'string'
            ? {
                derivation: {
                  rule,
                  sourceFlowId: story.id,
                  sourceStepRef: source.ref,
                  distinguishingKey:
                    rejection.failedRuleRef ??
                    (rejection.field !== 'id' ? rejection.field : undefined) ??
                    source.route.id,
                },
              }
            : { counterexample: checked!.counterexample }),
          steps: [
            ...copyAcceptancePrefix(flow.steps, length),
            {
              ...rejectionStep(
                source,
                id,
                rejection.status,
                checked?.assertions ?? problemAssertions(rejection),
              ),
              dependencies: [...new Set(dependencies)],
              ifMatchFrom,
              ...wire,
            },
          ],
        });
      }
      // An aggregate's state is a versioned prefix. A dependency override
      // selects the version after its last preceding step.
      for (const item of declared) {
        const { example } = item;
        const inputs = { ...source.inputs, ...example.inputs };
        let length = i;
        if (example.basedOn) {
          length = 0;
          for (const ref of example.basedOn) {
            const index = flow.steps.findIndex(
              ({ ref: prior }) => prior === canonicalStepRef(story.id, ref),
            );
            if (index < 0 || index >= i)
              compilerFail(
                `${item.ruleRef}/${example.id}`,
                `unknown preceding dependency '${ref}'`,
              );
            length = Math.max(length, index + 1);
          }
        }
        probe(item, length, { values: inputs }, { inputs });
      }
      if (!includeDerived) continue;
      if (step.operation !== 'delete') {
        const field =
          source.route.derived[0]?.name ??
          entities
            .get(command.entityRef)
            ?.attributes?.find(
              (attr) =>
                attr.immutable &&
                attr.name !== 'id' &&
                !source.route.fields.some(({ name }) => name === attr.name),
            )?.name ??
          'id';
        const inputs = { ...source.inputs, [field]: 'forbidden' };
        probe('input.forbidden_field', i, { values: inputs }, { inputs });
      }
      if (step.operation === 'create' && source.route.shape === 'singleton')
        probe('state.duplicate_singleton', i + 1, {});
      if (source.ifMatchFrom) {
        probe(
          'request.preconditionFailed',
          i,
          { ifMatch: '"stale"' },
          { staleIfMatch: true },
        );
        probe(
          'request.preconditionFailed',
          i,
          { ifMatch: undefined },
          { ifMatchFrom: undefined },
          '-missing',
        );
      }
      if (auth) {
        const other = model.entities.find(
          (entity) =>
            entity.category === 'role' &&
            entity.kind === 'party' &&
            entity.contextRef === story.contextRef &&
            !source.route.allowedPartyRoleRefs.includes(entity.id),
        );
        if (other)
          probe(
            'auth.forbidden_role',
            i,
            { actingRoleRef: other.id },
            { actingRoleRef: other.id },
          );
        if (
          ownerRoleRefs.includes(step.actingRoleRef) &&
          command.address.length
        )
          probe(
            'auth.foreign_instance',
            i,
            { actor: 'foreign' },
            { actorSlot: 'foreign' },
          );
      }
      const events = (['before_write', 'on_write'] as const).filter(
        (event) =>
          original.runtime.hasWriteRules(command.entityRef, event) &&
          !seen.has(`${source.route.id}.domain.${event}`),
      );
      if (!events.length) continue;
      const earliest =
        Math.max(
          -1,
          ...[
            step.parentStepRef,
            step.targetStepRef,
            ...Object.values(step.uses ?? {}),
          ].flatMap((ref) =>
            ref ? [stepPositions.get(ref.split('#').at(-1)!) ?? -1] : [],
          ),
        ) + 1;
      for (const event of events) {
        const rule = `domain.${event}` as const;
        const key = `${source.route.id}.${rule}`;
        for (let n = earliest; n <= trace.length && !seen.has(key); n++)
          if (n !== i) probe(rule, n, {});
      }
    }
  }
  return cases;
}
