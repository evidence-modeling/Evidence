import {
  digestBytes,
  isFulfillmentRequest,
  isStoryNavigationRead,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import {
  storyReferenceOrigin,
  type ResolvedStoryLineage,
  type ResolvedStoryFixture,
  type ResolvedStoryStep,
} from '../trace/storyResolver.js';
import { storyStepInstanceId } from '../trace/storyStepInstanceId.js';
import type { StoryExecutionInstance } from './executeStoryRows.js';
import type { IssueFacts } from './issueFacts.js';
import {
  executionRow,
  type Operation,
  type OperationRow,
} from './executionRow.js';
import {
  operationCalls,
  type OperationCall,
  type OperationIndex,
} from './operationCalls.js';
import { resolveStep } from './storyOperations.js';
import { StoryProgramError } from './storyProgramError.js';
export { StoryProgramError } from './storyProgramError.js';

export interface PlannedIssue {
  step: ResolvedStoryStep;
  breachRuleRef?: string;
  instanceId?: string;
}

interface ProgramFixture extends ResolvedStoryFixture {
  sceneId: string;
  sourceRef: string;
}

export interface Program {
  inputs: Record<string, StoryExecutionInstance & { parentId?: string }>;
  declarations: Record<string, string>;
  rows: readonly OperationRow[];
  issues: ReadonlyMap<string, PlannedIssue>;
  simulatedSeeds: ReadonlySet<string>;
  fixtures: readonly ProgramFixture[];
}

export function materializeStoryProgram(
  model: DomainModelDocument,
  index: OperationIndex,
  source: Story,
  calls: readonly OperationCall[],
  facts: () => ReadonlyMap<string, IssueFacts>,
  lineageOf: (call: OperationCall) => ResolvedStoryLineage,
  through?: string,
): Program {
  const issues = new Map<string, PlannedIssue>();
  const simulatedSeeds = new Set<string>();
  const fixtures: ProgramFixture[] = [];
  const inputs: Record<string, StoryExecutionInstance & { parentId?: string }> =
    {};
  const entities = index.nodes;
  const remedyTargets = new Map<string, Set<string>>();
  for (const edge of model.relationships) {
    if (
      edge.kind !== 'references' ||
      !isFulfillmentRequest(entities.get(edge.targetRef)) ||
      !(
        edge.flowKind === 'breach_compensation' ||
        edge.flowKind === 'automatic_expiry' ||
        (edge.flowKind === 'escalation' && edge.terminalRemedyKind)
      )
    )
      continue;
    const targets = remedyTargets.get(edge.sourceRef) ?? new Set<string>();
    targets.add(edge.targetRef);
    remedyTargets.set(edge.sourceRef, targets);
  }
  const usedNames = new Set(Object.keys(source.inputs));
  let next = 0;
  const declarations = { ...source.inputs };
  const rows: OperationRow[] = [];
  const outputs = new Map<string, string>();
  const refs = new Set<string>();
  for (const [key, type] of Object.entries(source.inputs))
    outputs.set('input.' + key, type);
  function expand(
    call: OperationCall,
    operations: Operation[],
    lineage: ResolvedStoryLineage,
  ) {
    const template = call.source;
    const rootId = template.id;
    const sceneId = call.reference.id;
    const ownerOf = facts();
    const declarations = { ...template.inputs };
    const bindings: Record<string, string> = {};
    const refs = new Map<string, string>();
    const types = new Map<string, string>();
    const fixtureIds = new Map<string, string>();
    const ownSteps = new Map(
      lineage.steps
        .filter(({ storyId }) => storyId === rootId)
        .map((step) => [step.id, step]),
    );
    const localIds = new Set(operations.map(({ id }) => id));
    const previouslyRemedied = new Set<string>();
    const stepsByRef = new Map(lineage.steps.map((step) => [step.ref, step]));
    const causes = (step: ResolvedStoryStep) => [
      ...step.basedOn,
      ...Object.values(step.pathParameters ?? {}).map(({ stepRef }) => stepRef),
    ];
    function remedyRule(step: ResolvedStoryStep) {
      const trigger = index.lookup(step.storyId)?.forkedFrom?.triggerRuleRef;
      const occurrence = step.ref.slice(0, step.ref.indexOf('#'));
      const targets = remedyTargets.get(step.workObjectRef);
      if (!trigger || !targets || previouslyRemedied.has(occurrence)) return;
      const direct = new Set(causes(step));
      const requests = [...direct].filter((ref) =>
        targets.has(stepsByRef.get(ref)?.workObjectRef ?? ''),
      );
      if (!requests.length)
        for (const ref of direct) {
          const parent = stepsByRef.get(ref);
          if (!parent) continue;
          if (targets.has(parent.workObjectRef)) requests.push(ref);
          else for (const ancestor of causes(parent)) direct.add(ancestor);
        }
      if (requests.length !== 1) return;
      previouslyRemedied.add(occurrence);
      return trigger;
    }
    for (const fixture of lineage.fixtures) {
      let name: string;
      do name = `lineage-fixture-${++next}`;
      while (usedNames.has(name) || Object.hasOwn(declarations, name));
      const id = storyStepInstanceId(
        sceneId === rootId ? fixture.ref : sceneId + '/' + fixture.ref,
        fixture.values,
      );
      usedNames.add(name);
      const parent = fixture.dependsOn[0];
      if (fixture.dependsOn.length > 1)
        throw new StoryProgramError(
          'fixture_parent_invalid',
          `领域前提 '${fixture.ref}' 有多个父实例。`,
        );
      const parentId = parent && fixtureIds.get(parent);
      if (parent && !parentId)
        throw new StoryProgramError(
          'fixture_parent_missing',
          `缺少领域前提 '${parent}'。`,
        );
      fixtureIds.set(fixture.ref, id);
      fixtures.push({
        ...fixture,
        sceneId,
        sourceRef: fixture.ref,
        ref: `input.${name}`,
        dependsOn: fixture.dependsOn.map((key) => refs.get(key)!),
      });
      refs.set(fixture.ref, `input.${name}`);
      types.set(`input.${name}`, fixture.workObjectRef);
      declarations[name] = fixture.workObjectRef;
      outputs.set(`input.${name}`, fixture.workObjectRef);
      bindings[name] = `input.${name}`;
      inputs[name] = {
        id,
        type: fixture.workObjectRef,
        data: fixture.values,
        parentId,
      };
      if (
        fixture.provenance === 'simulation' ||
        index.lookup(fixture.storyId)?.provenance === 'simulation'
      )
        simulatedSeeds.add(id);
    }
    for (const [name, type] of Object.entries(template.inputs))
      types.set(`input.${name}`, type);
    for (const slot of ownerOf.get(rootId)?.inputs ?? [])
      refs.set(`${rootId}#${slot.id}`, `input.${slot.sourceId ?? slot.id}`);
    for (const step of lineage.steps) {
      let id = step.id;
      if (ownSteps.get(id) !== step) {
        id = 'lineage-' + digestBytes(step.ref).slice(0, 16);
        if (localIds.has(id))
          throw new StoryProgramError(
            'ambiguous_step',
            'Duplicate lineage step: ' + step.ref,
            rootId,
            call.path,
          );
      }
      localIds.add(id);
      refs.set(step.ref, id);
      types.set(id, step.workObjectRef);
    }
    const returns = new Map<string, ResolvedStoryStep>();
    for (const binding of call.composition?.composition?.roleBindings ?? []) {
      const ref = binding.slotStepRef;
      if (ref.includes('#') && !ref.startsWith(`${rootId}#`)) continue;
      const slot = ref.slice(ref.indexOf('#') + 1);
      const returned = lineage.steps.find(
        (step) =>
          step.storyId === binding.providerStoryId &&
          step.id === binding.returnStepId &&
          step.callStack?.length === 1 &&
          step.callStack[0]?.parentStoryId === rootId &&
          step.callStack[0].slotStepId === slot,
      );
      if (!returned) continue;
      // The provider's return is the authored scene slot. Keep the other
      // provider steps private to this materialized instance.
      returns.set(slot, returned);
      refs.set(returned.ref, slot);
      refs.set(slot, slot);
      refs.set(`${rootId}#${slot}`, slot);
    }
    for (const step of operations) {
      if (!returns.has(step.id)) refs.set(`${rootId}#${step.id}`, step.id);
      types.set(
        step.id,
        returns.get(step.id)?.workObjectRef ??
          ('evidenceRef' in step ? step.evidenceRef : step.entityRef),
      );
    }
    // Bare names refer to local outputs, never to an input with the same name.
    const local = (ref: string) => refs.get(ref) ?? ref;
    const convert = (step: ResolvedStoryStep): Operation => {
      const id = refs.get(step.ref)!;
      const authored = operations.find(
        (
          sourceStep,
        ): sourceStep is Extract<Operation, { operation: 'issue' }> =>
          step.storyId === rootId &&
          sourceStep.operation === 'issue' &&
          sourceStep.id === id,
      );
      const reference = storyReferenceOrigin(step);
      const slots = ownerOf.get(step.storyId)?.inputs ?? [];
      const uses = Object.fromEntries(
        Object.entries(step.uses ?? {}).map(([name, ref]) => {
          const input =
            ref.startsWith('input.') &&
            slots.find((slot) => (slot.sourceId ?? slot.id) === ref.slice(6));
          return [
            name,
            local(reference?.resolve(input ? input.id : ref) ?? ref),
          ];
        }),
      );
      const basedOn: string[] = [];
      for (const reference of step.basedOn) {
        const target = local(reference);
        const type = types.get(target);
        if (type && entities.get(type)?.category === 'participant')
          uses[`lineage-basis-${++next}`] = target;
        else basedOn.push(target);
      }
      issues.set(`${sceneId}#${id}`, {
        step,
        breachRuleRef: remedyRule(step),
        instanceId:
          typeof step.values.id === 'string' ? step.values.id : undefined,
      });
      return {
        ...authored,
        id,
        actorRef: step.actorRef,
        activity: step.activity,
        evidenceRef: step.workObjectRef,
        operation: 'issue',
        asOf: step.asOf,
        expect: step.expect,
        values: undefined,
        basedOn,
        uses,
        ...(step.provenance === 'simulation' ||
        index.lookup(step.storyId)?.provenance === 'simulation'
          ? { provenance: 'simulation' as const }
          : {}),
        pathParameters:
          step.pathParameters &&
          Object.fromEntries(
            Object.entries(step.pathParameters).map(
              ([name, { stepRef, jsonpath }]) => [
                name,
                { stepRef: local(stepRef), jsonpath },
              ],
            ),
          ),
      };
    };
    const steps: Operation[] = [];
    const stopAt = new Set([...ownSteps.values(), ...returns.values()]);
    let position = 0;
    for (const item of operations) {
      if (item.operation === 'issue') {
        const resolved = ownSteps.get(item.id) ?? returns.get(item.id);
        if (!resolved)
          throw new StoryProgramError(
            'unbound_step',
            `未能解析签发步骤 '${template.id}#${item.id}'。`,
          );
        while (lineage.steps[position] && lineage.steps[position] !== resolved)
          steps.push(convert(lineage.steps[position++]!));
        steps.push(convert(resolved));
        position++;
      } else if (item.operation === 'read' || item.operation === 'list') {
        // Prerequisites (and their fixtures) precede the first authored query.
        while (lineage.steps[position] && !stopAt.has(lineage.steps[position]!))
          steps.push(convert(lineage.steps[position++]!));
        const read = item.operation === 'read';
        if (read)
          steps.push({
            ...item,
            targetRef: item.targetRef && local(item.targetRef),
          });
        else
          steps.push({
            ...item,
            parentRef: item.parentRef && local(item.parentRef),
          });
      }
    }
    while (position < lineage.steps.length)
      steps.push(convert(lineage.steps[position++]!));
    Object.assign(call.bindings, bindings);
    return steps;
  }
  const providers = new Set<string>();
  let reached = false;
  function schedule(call: OperationCall, anchor?: string) {
    const {
      source: story,
      reference: { id },
      path,
    } = call;
    function fail(code: string, message: string): never {
      throw new StoryProgramError(code, id + ': ' + message, story.id, path);
    }
    let steps = call.leaf.scenes[0].steps.map(
      (step) =>
        resolveStep(entities, step, !!call.leaf.rootEntityRef) as Operation,
    );
    if (anchor) {
      const last = steps.findIndex((step) => step.id === anchor);
      if (last < 0)
        fail(
          'query_prerequisite_unavailable',
          'Unknown prerequisite anchor ' + anchor,
        );
      // Expand a provider's lineage before truncating; a suffix cannot contribute outputs.
    }
    const issuesHere = steps.some((step) => step.operation === 'issue');
    const sources = new Map<string, string | null>();
    function offer(
      provider: string,
      key: string,
      alias: string | undefined,
      sourceRef: string,
      ref: string,
    ) {
      const name = sourceRef.slice(sourceRef.indexOf('#') + 1);
      if (sourceRef.startsWith(provider + '#')) {
        sources.set(key + '#' + name, ref);
        if (story.prerequisites?.length === 1) sources.set(name, ref);
      } else if (!alias && !sourceRef.includes('/')) {
        // An alias creates a private subtree. Only unaliased ancestors
        // publish qualified outputs to this query, never bare step IDs.
        sources.set(sourceRef, sources.has(sourceRef) ? null : ref);
      }
    }
    if (!issuesHere && story.prerequisites?.length) {
      if (providers.has(story.id))
        fail('prerequisite_cycle', 'Cyclic prerequisite ' + story.id);
      providers.add(story.id);
      const keys = new Set<string>();
      for (const prerequisite of story.prerequisites) {
        const key = prerequisite.alias ?? prerequisite.storyId;
        if (keys.has(key))
          fail('ambiguous_prerequisite', 'Duplicate prerequisite ' + key);
        keys.add(key);
        const provider = index.lookup(prerequisite.storyId);
        if (Object.keys(provider.inputs).length)
          fail(
            'prerequisite_input_unbound',
            'Missing prerequisite inputs: ' + provider.id,
          );
        const nested = operationCalls(model, index, provider).calls;
        const prefix = source === story ? key : id + '.' + key;
        if (
          provider.composition &&
          !prerequisite.stepId &&
          steps.every(
            (step) => step.operation === 'read' || step.operation === 'list',
          )
        ) {
          // A composition can establish query context, but cannot expose a
          // provider's private output as a step of the composition itself.
          for (const child of nested) {
            const qualify = (ref: string) =>
              ref.startsWith('input.') ? ref : prefix + '.' + ref;
            schedule({
              ...child,
              path: [...path, key, ...child.path],
              reference: { id: prefix + '.' + child.reference.id },
              bindings: Object.fromEntries(
                Object.entries(child.bindings).map(([slot, ref]) => [
                  slot,
                  qualify(ref),
                ]),
              ),
            });
            if (reached) return;
          }
          continue;
        }
        if (nested.length !== 1 || nested[0]!.inline)
          fail(
            'query_prerequisite_unavailable',
            'Expected one operation scope: ' + provider.id,
          );
        const earlier = nested[0]!;
        const start = rows.length;
        const seedStart = fixtures.length;
        schedule(
          { ...earlier, path: [...path, key], reference: { id: prefix } },
          prerequisite.stepId,
        );
        if (reached) return;
        for (let i = seedStart; i < fixtures.length; i++) {
          const seed = fixtures[i]!;
          offer(provider.id, key, prerequisite.alias, seed.sourceRef, seed.ref);
        }
        for (let i = start; i < rows.length; i++) {
          const row = rows[i]!;
          if (row.sceneId !== prefix || row.output?.cardinality !== 'one')
            continue;
          offer(
            provider.id,
            key,
            prerequisite.alias,
            row.issue?.ref ?? `${provider.id}#${row.step.id}`,
            row.ref,
          );
        }
      }
      providers.delete(story.id);
    }
    if (
      !call.inline &&
      issuesHere &&
      (call.composition ||
        story.forkedFrom ||
        story.prerequisites?.length ||
        story.fixtures?.length ||
        call.leaf.cast?.length ||
        (story === source && story.kind))
    ) {
      steps = expand(call, steps, lineageOf(call));
    }
    if (!call.inline)
      for (const [key, type] of Object.entries(story.inputs)) {
        const binding = call.bindings[key];
        if (!binding || outputs.get(binding) !== type)
          fail(
            'unresolved_binding',
            'Expected earlier ' + type + ' for ' + key,
          );
      }
    function bind(ref: string) {
      if (ref.startsWith('input.') || outputs.has(id + '#' + ref)) return ref;
      if (!sources.has(ref))
        fail('query_prerequisite_unavailable', 'Unknown query source: ' + ref);
      const sourceRef = sources.get(ref);
      if (!sourceRef)
        return fail('ambiguous_prerequisite', 'Ambiguous query source: ' + ref);
      let name: string;
      do name = 'query-source-' + ++next;
      while (Object.hasOwn(call.bindings, name));
      call.bindings[name] = sourceRef;
      return 'input.' + name;
    }
    for (let step of steps) {
      if (sources.size) {
        if (step.operation === 'read' && step.targetRef)
          step = { ...step, targetRef: bind(step.targetRef) };
        if (step.operation === 'list' && step.parentRef)
          step = { ...step, parentRef: bind(step.parentRef) };
      }
      const ref = id + '#' + step.id;
      const issue = issues.get(ref)?.step;
      if (refs.has(ref))
        fail('ambiguous_step', 'Duplicate execution ref: ' + ref);
      refs.add(ref);
      const row = executionRow(source.id, call, step, call.bindings, issue);
      if (call.inline)
        row.bindings = Object.fromEntries(
          Object.entries(call.bindings).filter(([, value]) =>
            row.dependencies.includes(value),
          ),
        );
      for (const key of row.dependencies) {
        if (!outputs.has(key))
          fail('unresolved_binding', ref + ': missing earlier output ' + key);
      }
      if (
        row.targetRef &&
        !isStoryNavigationRead(step) &&
        outputs.get(row.targetRef) !== row.entityRef
      )
        fail(
          'unresolved_binding',
          ref + ': target type mismatch ' + row.targetRef,
        );
      if (row.output?.cardinality === 'one') outputs.set(ref, row.entityRef);
      rows.push(row);
      if (
        through !== undefined &&
        (through === ref ||
          (through === issue?.ref &&
            (source === story || call.composition === source)) ||
          (call.composition === undefined &&
            source.composition?.prerequisites?.includes(story.id) &&
            through === story.id + '#' + step.id))
      ) {
        reached = true;
        break;
      }
      if (anchor === step.id) break;
    }
  }
  for (const call of calls) {
    // Bind only within the selected invocation.
    schedule({ ...call, bindings: { ...call.bindings } });
    if (reached) break;
  }
  if (through !== undefined && !reached)
    throw new StoryProgramError(
      'step_unavailable',
      '所选步骤不在故事中。',
      source.id,
      [through],
    );
  for (const [name, seed] of Object.entries(inputs))
    declarations[name] = seed.type;
  const composite = !index.owner(source);
  if (
    composite &&
    (through !== undefined ||
      (source.provenance !== 'record' && !source.composition))
  ) {
    const used = new Set<string>();
    for (const row of rows)
      for (const ref of [...Object.values(row.bindings), ...row.dependencies])
        if (ref.startsWith('input.')) used.add(ref.slice(6));
    for (const name of Object.keys(source.inputs))
      if (!used.has(name)) delete declarations[name];
  }
  return { rows, declarations, issues, inputs, simulatedSeeds, fixtures };
}
