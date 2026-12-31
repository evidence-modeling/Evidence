import {
  resolveJourney,
  resolveStory,
  storyReferenceOrigin,
  type ResolvedStoryFixture,
  type ResolvedStoryStep,
} from '../trace/storyResolver.js';
import { storyStepInstanceId } from '../trace/storyStepInstanceId.js';
import { storyExecutionIndex } from './storySources.js';
import type { BusinessStoryInstance } from './businessStoryPlan.js';
import {
  isFulfillmentRequest,
  type BusinessStory,
  type DomainModelDocument,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
export class StoryProgramError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type SourceStory = StorySet[keyof StorySet][number];
type SystemStory = Exclude<SourceStory, BusinessStory>;
type LinkedScene = Exclude<
  BusinessStory['scenes'][number],
  { kind: 'narrative' }
>;
type Lineage = { steps: ResolvedStoryStep[]; fixtures: ResolvedStoryFixture[] };
export interface PlannedIssue {
  step: ResolvedStoryStep;
  breachRuleRef?: string;
  instanceId?: string;
}

/** Resolve legacy graph dependencies before handing the resulting explicit path to the scene planner. */
export function materializeStoryProgram(
  model: DomainModelDocument,
  sources: StorySet,
  source: SourceStory,
) {
  const issues = new Map<string, PlannedIssue>();
  const templateIds = new Map<string, string>();
  const simulatedSeeds = new Set<string>();
  const inputs: Record<string, BusinessStoryInstance & { parentId?: string }> =
    {};
  if (
    source.type !== 'business_story' &&
    !source.prerequisites?.length &&
    (source.type === 'domain_story' ||
      (!source.kind && !source.forkedFrom && !source.fixtures?.length))
  )
    return {
      story: source,
      set: sources,
      inputs,
      issues,
      templateIds,
      simulatedSeeds,
    };
  const ownerOf = new Map(
    storyExecutionIndex(model).issueStories.map((owner) => [owner.id, owner]),
  );
  const fulfillmentById = new Map(
    sources.fulfillmentStories.map((story) => [story.id, story]),
  );
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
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
  const fulfillments: FulfillmentStory[] = [];
  const domains: StorySet['domainStories'] = [];
  const domainById = new Map(
    sources.domainStories.map((story) => [story.id, story]),
  );
  const storyIds = new Set([...fulfillmentById.keys(), ...domainById.keys()]);
  const sceneIds = new Set(
    source.type === 'business_story' ? source.scenes.map(({ id }) => id) : [],
  );
  const declarations = { ...source.inputs };
  let next = 0;
  function expand(
    template: FulfillmentStory,
    sceneId: string,
    lineage: Lineage,
    rootId = template.id,
  ) {
    const declarations = { ...template.inputs };
    const added: Record<string, string> = {};
    const bindings: Record<string, string> = {};
    const refs = new Map<string, string>();
    const types = new Map<string, string>();
    const fixtureIds = new Map<string, string>();
    const ownSteps = new Map(
      lineage.steps
        .filter(({ storyId }) => storyId === rootId)
        .map((step) => [step.id, step]),
    );
    const localIds = new Set(template.steps.map(({ id }) => id));
    const previouslyRemedied = new Set<string>();
    const stepsByRef = new Map(lineage.steps.map((step) => [step.ref, step]));
    const causes = (step: ResolvedStoryStep) => [
      ...step.basedOn,
      ...Object.values(step.pathParameters ?? {}).map(({ stepRef }) => stepRef),
    ];
    function remedyRule(step: ResolvedStoryStep) {
      const trigger = fulfillmentById.get(step.storyId)?.forkedFrom
        ?.triggerRuleRef;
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
      const id = storyStepInstanceId(fixture.ref, fixture.values);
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
      refs.set(fixture.ref, `input.${name}`);
      types.set(`input.${name}`, fixture.workObjectRef);
      declarations[name] = fixture.workObjectRef;
      added[name] = fixture.workObjectRef;
      bindings[name] = `input.${name}`;
      inputs[name] = {
        id,
        type: fixture.workObjectRef,
        data: fixture.values,
        parentId,
      };
      if (
        fixture.provenance === 'simulation' ||
        fulfillmentById.get(fixture.storyId)?.provenance === 'simulation'
      )
        simulatedSeeds.add(id);
    }
    for (const [name, type] of Object.entries(template.inputs))
      types.set(`input.${name}`, type);
    for (const slot of ownerOf.get(rootId)?.inputs ?? [])
      refs.set(`${rootId}#${slot.id}`, `input.${slot.sourceId ?? slot.id}`);
    for (const step of lineage.steps) {
      let id = step.id;
      if (ownSteps.get(id) !== step)
        do id = `lineage-step-${++next}`;
        while (localIds.has(id));
      localIds.add(id);
      refs.set(step.ref, id);
      types.set(id, step.workObjectRef);
    }
    const returns = new Map<string, ResolvedStoryStep>();
    for (const binding of source.type === 'business_story'
      ? (source.assembly?.roleBindings ?? [])
      : []) {
      const ref = binding.slotStepRef;
      if (ref.includes('#') && !ref.startsWith(`${rootId}#`)) continue;
      const slot = ref.slice(ref.indexOf('#') + 1);
      const returned = lineage.steps.find(
        (step) =>
          step.storyId === binding.providerStoryId &&
          step.id === binding.returnStepId &&
          step.callStack?.[0]?.parentStoryId === rootId &&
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
    for (const step of template.steps) {
      if (!returns.has(step.id)) refs.set(`${rootId}#${step.id}`, step.id);
      types.set(
        step.id,
        returns.get(step.id)?.workObjectRef ?? step.evidenceRef,
      );
    }
    const local = (ref: string) =>
      refs.get(ref) ??
      (Object.hasOwn(declarations, ref) ? `input.${ref}` : ref);
    const convert = (
      step: ResolvedStoryStep,
    ): FulfillmentStory['steps'][number] => {
      const id = refs.get(step.ref)!;
      const authored = template.steps.find(
        (sourceStep) =>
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
        fulfillmentById.get(step.storyId)?.provenance === 'simulation'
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
    const steps: FulfillmentStory['steps'] = [];
    const stopAt = new Set([...ownSteps.values(), ...returns.values()]);
    let index = 0;
    for (const item of template.steps) {
      if (item.operation === 'issue') {
        const resolved = ownSteps.get(item.id) ?? returns.get(item.id);
        if (!resolved)
          throw new StoryProgramError(
            'unbound_step',
            `未能解析签发步骤 '${template.id}#${item.id}'。`,
          );
        while (lineage.steps[index] && lineage.steps[index] !== resolved)
          steps.push(convert(lineage.steps[index++]!));
        steps.push(convert(resolved));
        index++;
      } else {
        // Prerequisites (and their fixtures) precede the first authored query.
        while (lineage.steps[index] && !stopAt.has(lineage.steps[index]!))
          steps.push(convert(lineage.steps[index++]!));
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
    while (index < lineage.steps.length)
      steps.push(convert(lineage.steps[index++]!));
    const story: FulfillmentStory = {
      ...template,
      inputs: declarations,
      steps,
    };
    delete story.forkedFrom;
    delete story.kind;
    delete story.prerequisites;
    delete story.fixtures;
    return { added, bindings, story };
  }

  const hasQueryPrerequisites = (template: SystemStory) =>
    Boolean(
      template.prerequisites?.length &&
        template.steps.every(
          ({ operation }) => operation === 'read' || operation === 'list',
        ),
    );
  function withTemplate(scene: LinkedScene, template: SystemStory) {
    let id: string;
    do id = `offline-lineage-${++next}`;
    while (storyIds.has(id));
    storyIds.add(id);
    templateIds.set(id, template.id);
    if (template.type === 'domain_story') domains.push({ ...template, id });
    else fulfillments.push({ ...template, id });
    return { ...scene, storyRef: id };
  }
  function queryAndProviders(
    scene: LinkedScene,
    template: SystemStory,
    active = new Set<string>(),
    through?: string,
  ): { scenes: LinkedScene[]; story: SystemStory } {
    if (active.has(template.id))
      throw new StoryProgramError(
        'prerequisite_cycle',
        `查询前提 '${template.id}' 存在循环。`,
      );
    const ancestors = new Set(active).add(template.id);
    const scenes: LinkedScene[] = [];
    const providers = new Map<
      string,
      { scene: LinkedScene; story: SystemStory }
    >();
    for (const prerequisite of template.prerequisites ?? []) {
      const key = prerequisite.alias ?? prerequisite.storyId;
      if (providers.has(key))
        throw new StoryProgramError(
          'ambiguous_prerequisite',
          `重复的前提别名 '${key}'。`,
        );
      const provider =
        domainById.get(prerequisite.storyId) ??
        fulfillmentById.get(prerequisite.storyId);
      if (!provider)
        throw new StoryProgramError(
          'query_prerequisite_unavailable',
          `缺少查询前提 '${prerequisite.storyId}'。`,
        );
      if (Object.keys(provider.inputs).length)
        throw new StoryProgramError(
          'prerequisite_input_unbound',
          `查询前提 '${provider.id}' 需要显式实例幕和输入绑定。`,
        );
      let id: string;
      do id = `offline-provider-${++next}`;
      while (sceneIds.has(id));
      sceneIds.add(id);
      const linked: LinkedScene = {
        id,
        sectionId: scene.sectionId,
        title: scene.title,
        storyRef: provider.id,
        kind: provider.type === 'domain_story' ? 'domain' : 'fulfillment',
        bindings: {},
      };
      let resolved = provider;
      if (hasQueryPrerequisites(provider)) {
        const nested = queryAndProviders(
          linked,
          provider,
          ancestors,
          prerequisite.stepId,
        );
        scenes.push(...nested.scenes);
        providers.set(prerequisite.alias ?? prerequisite.storyId, {
          scene: nested.scenes.at(-1)!,
          story: nested.story,
        });
        continue;
      }
      if (provider.type === 'fulfillment_story' && ownerOf.has(provider.id)) {
        const expanded = expand(
          provider,
          linked.id,
          resolveStory(model, provider.id),
        );
        resolved = expanded.story;
        Object.assign(declarations, expanded.added);
        linked.bindings = expanded.bindings;
      }
      if (prerequisite.stepId) {
        const last = resolved.steps.findIndex(
          ({ id }) => id === prerequisite.stepId,
        );
        if (last < 0)
          throw new StoryProgramError(
            'query_prerequisite_unavailable',
            `找不到查询前提步骤 '${provider.id}#${prerequisite.stepId}'。`,
          );
        resolved = {
          ...resolved,
          steps: resolved.steps.slice(0, last + 1),
        } as SystemStory;
      }
      const compiled = withTemplate(linked, resolved);
      scenes.push(compiled);
      providers.set(prerequisite.alias ?? prerequisite.storyId, {
        scene: compiled,
        story: resolved,
      });
    }
    const inputs = { ...template.inputs };
    const bindings = { ...scene.bindings };
    const local = new Set<string>();
    const bound = new Map<string, string>();
    function bind(ref?: string) {
      if (!ref || ref.startsWith('input.') || local.has(ref)) return ref;
      const separator = ref.indexOf('#');
      const prefix = separator < 0 ? undefined : ref.slice(0, separator);
      const stepId = separator < 0 ? ref : ref.slice(separator + 1);
      if (prefix === template.id && local.has(stepId)) return stepId;
      const matches = [...providers].flatMap(([alias, provider]) => {
        if (prefix && alias !== prefix) return [];
        const output = provider.story.steps.find(({ id }) => id === stepId);
        return output &&
          output.operation !== 'list' &&
          output.operation !== 'delete'
          ? [{ provider, output }]
          : [];
      });
      if (matches.length !== 1)
        throw new StoryProgramError(
          'query_prerequisite_unavailable',
          `查询引用 '${ref}' 没有唯一的前置实例输出。`,
        );
      const { provider, output } = matches[0]!;
      const outputRef = `${provider.scene.id}#${output.id}`;
      let name = bound.get(outputRef);
      if (!name) {
        do name = `query-source-${++next}`;
        while (Object.hasOwn(inputs, name));
        inputs[name] =
          'entityRef' in output ? output.entityRef : output.evidenceRef;
        bindings[name] = outputRef;
        bound.set(outputRef, name);
      }
      return `input.${name}`;
    }
    const steps: SystemStory['steps'][number][] = [];
    for (const step of template.steps) {
      if (step.operation === 'read')
        steps.push({ ...step, targetRef: bind(step.targetRef) });
      else if (step.operation === 'list')
        steps.push({ ...step, parentRef: bind(step.parentRef) });
      local.add(step.id);
      if (through && step.id === through) break;
    }
    if (through && !local.has(through))
      throw new StoryProgramError(
        'query_prerequisite_unavailable',
        `找不到查询前提步骤 '${template.id}#${through}'。`,
      );
    const query = {
      ...template,
      inputs,
      steps,
      prerequisites: undefined,
    } as SystemStory;
    scenes.push(withTemplate({ ...scene, bindings }, query));
    return { scenes, story: query };
  }

  let story: SourceStory = source;
  if (source.type !== 'business_story' && hasQueryPrerequisites(source)) {
    const id = source.id;
    sceneIds.add(id);
    const query = queryAndProviders(
      {
        id,
        sectionId: id,
        title: source.title,
        storyRef: source.id,
        kind: source.type === 'domain_story' ? 'domain' : 'fulfillment',
        bindings: Object.fromEntries(
          Object.keys(source.inputs).map((name) => [name, `input.${name}`]),
        ),
      },
      source,
    );
    story = {
      type: 'business_story',
      id: source.id,
      title: source.title,
      provenance: 'record',
      inputs: declarations,
      scenes: query.scenes,
    };
  } else if (
    source.type === 'fulfillment_story' &&
    ((source.kind && source.steps.some((step) => step.operation === 'issue')) ||
      source.forkedFrom ||
      source.prerequisites?.length ||
      source.fixtures?.length)
  ) {
    if (!ownerOf.has(source.id))
      throw new StoryProgramError(
        'query_prerequisite_unavailable',
        `查询故事 '${source.id}' 缺少可离线解析的事实前提。`,
      );
    story = expand(source, source.id, resolveStory(model, source.id)).story;
  } else if (source.type === 'business_story') {
    const { assembly, ...header } = source;
    const scenes: BusinessStory['scenes'] = [];
    if (assembly?.status === 'NEEDS_REBIND')
      throw new StoryProgramError(
        'unavailable_journey',
        '故事需要重新绑定后才能演练。',
      );
    let usedAssembly = false;
    for (const scene of source.scenes) {
      if (scene.kind !== 'narrative') {
        const query =
          scene.kind === 'domain'
            ? domainById.get(scene.storyRef)
            : fulfillmentById.get(scene.storyRef);
        if (query && hasQueryPrerequisites(query)) {
          scenes.push(...queryAndProviders(scene, query).scenes);
          continue;
        }
      }
      const template =
        scene.kind === 'fulfillment'
          ? sources.fulfillmentStories.find(({ id }) => id === scene.storyRef)
          : undefined;
      if (scene.kind !== 'fulfillment' || !template) {
        scenes.push(scene);
        continue;
      }
      const useAssembly: boolean =
        !usedAssembly && assembly?.rootStoryRef === scene.storyRef;
      if (
        !useAssembly &&
        !template.forkedFrom &&
        !template.prerequisites?.length &&
        !template.fixtures?.length
      ) {
        scenes.push(scene);
        continue;
      }
      const lineage = useAssembly
        ? resolveJourney(model, source.id)
        : resolveStory(model, template.id);
      usedAssembly ||= useAssembly;
      const expanded = expand(template, scene.id, lineage);
      let id: string;
      do id = `offline-lineage-${++next}`;
      while (storyIds.has(id));
      storyIds.add(id);
      templateIds.set(id, template.id);
      fulfillments.push({ ...expanded.story, id });
      Object.assign(declarations, expanded.added);
      scenes.push({
        ...scene,
        storyRef: id,
        bindings: { ...scene.bindings, ...expanded.bindings },
      });
    }
    if (assembly && !usedAssembly) {
      const template = sources.fulfillmentStories.find(
        ({ id }) => id === assembly.rootStoryRef,
      );
      if (!template)
        throw new StoryProgramError(
          'story_unavailable',
          `缺少履约装配根故事 '${assembly.rootStoryRef}'。`,
        );
      if (Object.keys(template.inputs).length)
        throw new StoryProgramError(
          'input_missing',
          `履约装配根故事 '${template.id}' 需要显式实例幕和输入绑定。`,
        );
      let id: string;
      do id = `offline-assembly-${++next}`;
      while (scenes.some((scene) => scene.id === id || scene.sectionId === id));
      const expanded = expand(template, id, resolveJourney(model, source.id));
      templateIds.set(id, template.id);
      fulfillments.push({ ...expanded.story, id });
      Object.assign(declarations, expanded.added);
      scenes.unshift({
        id,
        sectionId: id,
        kind: 'fulfillment',
        storyRef: id,
        title: template.title,
        bindings: expanded.bindings,
      });
    }
    story = { ...header, inputs: declarations, scenes };
  }
  return {
    story,
    inputs,
    set:
      story.type === 'business_story'
        ? {
            ...sources,
            businessStories: [story],
            domainStories: [...sources.domainStories, ...domains],
            fulfillmentStories: [
              ...sources.fulfillmentStories,
              ...fulfillments,
            ],
          }
        : sources,
    issues,
    templateIds,
    simulatedSeeds,
  };
}
