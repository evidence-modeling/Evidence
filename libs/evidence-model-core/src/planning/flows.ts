import {
  canonicalStepRef,
  slugifyIdentifier,
  type DomainModelDocument,
  type DomainStoryAST,
  type DomainJourneyAST,
  type Story,
} from '@evidence/schema';
import {
  type AuthoringCommand,
  type PlannedCommand,
  type CommandOrigin,
  MAX_PLAN_OPERATIONS,
} from '../changePlan.js';
import { reject } from './diagnostics.js';
import { authoredStories } from '../story/storyCatalog.js';
import { storyCompositions } from '../story/storySourceBusiness.js';

function callInputs(story: Story) {
  const names = new Set<string>();
  for (const scene of story.scenes)
    for (const step of scene.steps) {
      if (step.kind === 'operation') return;
      if (step.kind === 'reference')
        for (const value of Object.values(step.bindings))
          if (value.startsWith('input.') && !value.includes('#'))
            names.add(value.slice(6));
    }
  return names;
}

/** A later call can reuse an input after an earlier call stops using it. */
function boundSource(source: Story, previous: Story | undefined) {
  if (
    !previous ||
    source.composition ||
    previous.composition ||
    source.provenance !== 'simulation' ||
    !Object.keys(source.inputs).length
  )
    return source;
  const prior = callInputs(previous);
  if (!prior?.size) return source;
  const live = callInputs(source);
  if (!live) return source;
  let inputs: Story['inputs'] | undefined;
  for (const key of prior)
    if (!live.has(key)) {
      inputs ??= { ...source.inputs };
      delete inputs[key];
    }
  return inputs ? { ...source, inputs } : source;
}

type FlowKind = 'story' | 'journey';
/** Keep the final edit of each flow, but remember the origin of every changed step. */
export class FlowDrafts {
  private readonly stories: Map<string, DomainStoryAST>;
  private readonly journeys: Map<string, DomainJourneyAST>;
  private readonly writes = new Map<
    string,
    PlannedCommand<Extract<AuthoringCommand, { op: FlowKind }>>
  >();
  private readonly positions = new Map<string, Map<string, CommandOrigin>>();
  private readonly reserved = new Map<string, string>();
  private sources?: Map<string, Story>;
  private readonly sourceEdits = new Map<string, CommandOrigin>();
  private readonly priorSources = new Map<string, Story>();
  private readonly removed = new Set<string>();
  constructor(
    private readonly model: DomainModelDocument,
    private readonly reads: Set<string>,
  ) {
    this.stories = new Map(model.stories.map((s) => [s.id, s]));
    this.journeys = new Map(storyCompositions(model).map((j) => [j.id, j]));
  }
  private sourceIndex() {
    return (this.sources ??= new Map(
      authoredStories(this.model).map((s) => [s.id, s]),
    ));
  }
  source(id: string) {
    if (this.removed.has(id)) return;
    const item = this.sourceIndex().get(id);
    if (item && !this.reserved.has(id)) this.reads.add(id);
    return item;
  }
  findSource(at: CommandOrigin, title: string) {
    const matches = [...this.sourceIndex().values()].filter(
      (item) => item.title === title && !this.removed.has(item.id),
    );
    if (matches.length !== 1)
      reject(
        at,
        matches.length ? 'identity.ambiguous' : 'flow.notFound',
        `无法唯一定位「${title}」。`,
        matches.map((s) => s.id),
        matches.length > 1,
      );
    return this.source(matches[0].id)!;
  }
  private uniqueTitle(at: CommandOrigin, title: string, id?: string) {
    for (const item of this.sourceIndex().values())
      if (item.id !== id && item.title === title && !this.removed.has(item.id))
        reject(
          at,
          'identity.ambiguous',
          `「${title}」已存在，请引用已有对象或区分名称。`,
          undefined,
          true,
        );
  }
  newSourceId(at: CommandOrigin, title: string) {
    this.uniqueTitle(at, title);
    return this.allocate('story', title);
  }
  saveSource(at: CommandOrigin, source: Story, step?: string) {
    if (this.removed.has(source.id) || this.writes.has(source.id))
      reject(at, 'change.conflict', '不能修改已移除的故事或混用两种编辑方式。');
    const previous = this.sourceIndex().get(source.id);
    if (!previous && !this.reserved.has(source.id))
      reject(at, 'reference.invalid', '只能修改已创作的故事。');
    if (previous?.provenance === 'record')
      reject(at, 'story.provenance', '不能用模拟草稿改写真实记录。');
    if (previous && source.title !== previous.title)
      this.uniqueTitle(at, source.title, source.id);
    if (
      previous &&
      !this.sourceEdits.has(source.id) &&
      Object.keys(previous.inputs).length
    )
      this.priorSources.set(source.id, previous);
    this.sourceIndex().set(source.id, source);
    this.sourceEdits.set(source.id, at);
    if (step) this.locateStep(source.id, step, at);
  }
  story(id: string) {
    return this.stories.get(id);
  }
  journey(id: string) {
    return this.journeys.get(id);
  }
  private entries(kind: FlowKind) {
    return kind === 'story' ? this.stories : this.journeys;
  }
  resolve(at: CommandOrigin, kind: FlowKind, id: string) {
    const entry = this.entries(kind).get(id);
    if (!entry)
      reject(
        at,
        'reference.invalid',
        '找不到此模型中的履约故事或业务故事装配。',
      );
    this.reads.add(id);
    return entry;
  }
  find(at: CommandOrigin, kind: FlowKind, title: string) {
    const entries = this.entries(kind).values();
    const matches: (DomainJourneyAST | DomainStoryAST)[] = [];
    for (const entry of entries) if (entry.title === title) matches.push(entry);
    if (matches.length !== 1)
      reject(
        at,
        matches.length ? 'identity.ambiguous' : 'flow.notFound',
        `无法唯一定位「${title}」。`,
        matches.map(({ id }) => id),
        matches.length > 1,
      );
    this.reads.add(matches[0].id);
    return matches[0];
  }

  newId(at: CommandOrigin, kind: 'story' | 'journey', title: string) {
    const entries = kind === 'story' ? this.stories : this.journeys;
    for (const flow of entries.values())
      if (flow.title === title)
        reject(
          at,
          'identity.ambiguous',
          `「${title}」已存在，请引用已有对象或区分名称。`,
          undefined,
          true,
        );
    return this.allocate(kind, title);
  }
  private allocate(kind: string, title: string) {
    const prefix = `${kind}.${slugifyIdentifier(title).slice(0, 40).replace(/-$/u, '') || 'n'}`;
    let id = prefix;
    for (
      let suffix = 2;
      this.stories.has(id) ||
      this.journeys.has(id) ||
      this.sources?.has(id) ||
      this.model.businessStories?.some((s) => s.id === id) ||
      this.model.domainStories?.some((s) => s.id === id) ||
      this.model.readStories.some((s) => s.id === id) ||
      this.reserved.has(id) ||
      this.removed.has(id);
      suffix++
    )
      id = `${prefix}-${suffix}`;
    this.reserved.set(id, kind);
    return id;
  }

  rename(at: CommandOrigin, kind: FlowKind, id: string, title: string) {
    const entries = this.entries(kind);
    const entry = entries.get(id);
    if (!entry) reject(at, 'flow.notFound', '找不到此履约故事或业务故事装配。');
    if (entry.title === title) return;
    for (const other of entries.values()) {
      if (other.id !== id && other.title === title)
        reject(
          at,
          'identity.ambiguous',
          `「${title}」已存在。`,
          undefined,
          true,
        );
    }
    if (!('steps' in entry)) this.saveJourney(at, { ...entry, title });
    else this.saveStory(at, { ...entry, title });
  }
  remove(at: CommandOrigin, kind: FlowKind, id: string) {
    if (this.writes.has(id) || this.sourceEdits.has(id))
      reject(
        at,
        'change.conflict',
        '不能移除当前稿中新增或已变更的故事或装配。',
      );
    if (kind === 'story') {
      if (!this.source(id)) reject(at, 'flow.notFound', '找不到此故事。');
      this.stories.delete(id);
      this.journeys.delete(id);
    } else if (!this.journeys.delete(id))
      reject(at, 'flow.notFound', '找不到此故事装配。');
    this.removed.add(id);
  }
  private assertWritable(at: CommandOrigin, kind: FlowKind, id: string) {
    if (
      this.removed.has(id) ||
      this.sourceEdits.has(id) ||
      this.model.storyLayout?.generated.includes(id)
    )
      reject(at, 'change.conflict', '不能修改已移除、已编辑或自动生成的故事。');
    const other = kind === 'story' ? 'journey' : 'story';
    if (this.entries(other).has(id) || this.reserved.get(id) === other)
      reject(
        at,
        'change.conflict',
        `履约故事和业务故事装配不能共用标识「${id}」。`,
      );
  }
  saveStory(at: CommandOrigin, story: DomainStoryAST, step?: string) {
    this.assertWritable(at, 'story', story.id);
    this.stories.set(story.id, story);
    this.writes.set(story.id, {
      origin: at,
      command: { op: 'story', story },
    });
    if (step) this.locateStep(story.id, step, at);
  }
  private locateStep(id: string, step: string, at: CommandOrigin) {
    let positions = this.positions.get(id);
    if (!positions) this.positions.set(id, (positions = new Map()));
    positions.set(step, at);
  }

  saveJourney(at: CommandOrigin, journey: DomainJourneyAST) {
    this.assertWritable(at, 'journey', journey.id);
    this.journeys.set(journey.id, journey);
    this.writes.set(journey.id, {
      origin: at,
      command: { op: 'journey', journey },
    });
  }
  appendTo(commands: PlannedCommand<AuthoringCommand>[], writes: Set<string>) {
    // Stage all scene providers together before the assemblies that consume them.
    if (this.sourceEdits.size) {
      const sources: Story[] = [];
      const origins = new Map<string, CommandOrigin>();
      for (const [id, origin] of this.sourceEdits) {
        const source = this.sourceIndex().get(id)!;
        if (!source.scenes.length)
          reject(origin, 'story.empty', '故事至少需要一个步骤。');
        if (commands.length + sources.length >= MAX_PLAN_OPERATIONS)
          reject(
            origin,
            'limit.operations',
            `展开超过 ${MAX_PLAN_OPERATIONS} 个操作，请分段建模。`,
          );
        sources.push(
          this.positions.has(id)
            ? boundSource(source, this.priorSources.get(id))
            : source,
        );
        origins.set(id, origin);
        for (const [step, at] of this.positions.get(id) ?? [])
          origins.set(canonicalStepRef(id, step), at);
        writes.add(id);
      }
      commands.push({
        origin: this.sourceEdits.get(sources[0].id)!,
        command: { op: 'author_sources', sources },
        stepOrigins: Object.fromEntries(origins),
      });
    }
    for (const [id, { origin, command }] of this.writes) {
      if (command.op === 'story' && !command.story.steps.length)
        reject(origin, 'story.empty', '故事需要至少一个业务步骤。');
      if (
        commands.length + Math.max(0, this.sourceEdits.size - 1) >=
        MAX_PLAN_OPERATIONS
      )
        reject(
          origin,
          'limit.operations',
          `展开超过 ${MAX_PLAN_OPERATIONS} 个操作，请分段建模。`,
        );
      const steps = this.positions.get(id);
      commands.push({
        origin,
        command,
        ...(steps && { stepOrigins: Object.fromEntries(steps) }),
      });
      writes.add(id);
    }
  }
}
