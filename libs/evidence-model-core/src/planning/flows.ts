import {
  canonicalStepRef,
  slugifyIdentifier,
  type DomainModelDocument,
  type DomainStoryAST,
  type DomainJourneyAST,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import {
  type AuthoringCommand,
  type PlannedCommand,
  type CommandOrigin,
  MAX_PLAN_OPERATIONS,
} from '../changePlan.js';
import { reject } from './diagnostics.js';
import { storySources } from '../story/storySources.js';
import { storyCompositions } from '../story/storySourceBusiness.js';
import {
  compileFulfillmentStory,
  projectFulfillmentStory,
} from '../story/storySourceFulfillment.js';

type Source = BusinessStory | DomainStory | FulfillmentStory;
type SourceKind = Source['type'];
type SourceOf<K extends SourceKind> = Extract<Source, { type: K }>;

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
  private sources?: Map<string, Source>;
  private readonly sourceEdits = new Map<string, CommandOrigin>();
  private readonly removed = new Set<string>();
  constructor(
    private readonly model: DomainModelDocument,
    private readonly reads: Set<string>,
  ) {
    this.stories = new Map(model.stories.map((s) => [s.id, s]));
    this.journeys = new Map(storyCompositions(model).map((j) => [j.id, j]));
  }
  private sourceIndex() {
    if (!this.sources) {
      const set = storySources(this.model);
      this.sources = new Map<string, Source>();
      for (const group of [
        set.businessStories,
        set.domainStories,
        set.fulfillmentStories,
      ])
        for (const item of group) this.sources.set(item.id, item);
    }
    return this.sources;
  }
  source<K extends SourceKind>(kind: K, id: string): SourceOf<K> | undefined {
    if (this.removed.has(id)) return;
    const pending = this.writes.get(id)?.command;
    if (kind === 'fulfillment_story' && pending?.op === 'story') {
      const read = this.model.readStories.find(
        (r) => r.fulfillmentStoryRef === id,
      );
      return projectFulfillmentStory(pending.story, read) as SourceOf<K>;
    }
    const item = this.sourceIndex().get(id);
    if (item?.type !== kind) return;
    if (!this.reserved.has(id)) this.reads.add(id);
    return item as SourceOf<K>;
  }
  findSource<K extends SourceKind>(
    at: CommandOrigin,
    kind: K,
    title: string,
  ): SourceOf<K> {
    const ids = new Set<string>();
    for (const item of this.sourceIndex().values()) {
      if (
        item.type === kind &&
        item.title === title &&
        !this.removed.has(item.id) &&
        !this.writes.has(item.id)
      )
        ids.add(item.id);
    }
    if (kind === 'fulfillment_story')
      for (const item of this.stories.values())
        if (item.title === title) ids.add(item.id);
    if (ids.size !== 1)
      reject(
        at,
        ids.size ? 'identity.ambiguous' : 'flow.notFound',
        `无法唯一定位「${title}」。`,
        [...ids],
        ids.size > 1,
      );
    const [id] = ids;
    this.reads.add(id);
    return this.source(kind, id)!;
  }
  newSourceId(at: CommandOrigin, kind: SourceKind, title: string) {
    for (const item of this.sourceIndex().values())
      if (
        item.type === kind &&
        item.title === title &&
        !this.removed.has(item.id) &&
        !this.writes.has(item.id)
      )
        reject(
          at,
          'identity.ambiguous',
          `「${title}」已存在，请引用已有对象或区分名称。`,
          undefined,
          true,
        );
    if (kind === 'fulfillment_story') return this.newId(at, 'story', title);
    return this.allocate(
      kind === 'business_story' ? 'business' : 'domain',
      title,
    );
  }
  private indexFulfillment(source: FulfillmentStory) {
    const { owner } = compileFulfillmentStory(source, undefined);
    // Query-only stories have no issue index yet. A later Perform can start one.
    this.stories.set(
      source.id,
      owner ?? {
        id: source.id,
        title: source.title,
        type: 'story',
        kind: source.kind ?? 'primary',
        primaryContextRef: source.contextRef,
        steps: [],
        prerequisites: source.prerequisites,
        forkedFrom: source.forkedFrom,
        fixtures: source.fixtures,
        provenance: source.provenance,
        inputs: Object.entries(source.inputs).map(([id, entityRef]) => ({
          id,
          entityRef,
        })),
      },
    );
  }
  saveSource(at: CommandOrigin, source: Source, step?: string) {
    if (this.removed.has(source.id))
      reject(at, 'change.conflict', '不能修改已移除的故事。');
    if (source.type === 'fulfillment_story') {
      this.assertWritable(at, 'story', source.id);
      this.indexFulfillment(source);
      this.writes.delete(source.id);
    }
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
    if (kind === 'story' && !this.stories.has(id)) {
      const source = this.source('fulfillment_story', id);
      if (source) this.indexFulfillment(source);
    }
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
    if (kind === 'story') {
      const source = this.findSource(at, 'fulfillment_story', title);
      return this.resolve(at, kind, source.id);
    }
    const entries = this.journeys.values();
    const matches: DomainJourneyAST[] = [];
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
    if (kind === 'story') {
      for (const other of this.sourceIndex().values())
        if (
          other.type === 'fulfillment_story' &&
          other.title === title &&
          !this.removed.has(other.id) &&
          !this.writes.has(other.id)
        )
          reject(
            at,
            'identity.ambiguous',
            `「${title}」已存在。`,
            undefined,
            true,
          );
    }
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
    else if (this.writes.has(id)) this.saveStory(at, { ...entry, title });
    else
      this.saveSource(at, { ...this.source('fulfillment_story', id)!, title });
  }
  remove(at: CommandOrigin, kind: FlowKind, id: string) {
    if (this.writes.has(id) || this.sourceEdits.has(id))
      reject(
        at,
        'change.conflict',
        '不能移除当前稿中新增或已变更的故事或装配。',
      );
    if (!this.entries(kind).delete(id))
      reject(at, 'flow.notFound', '找不到此履约故事或业务故事装配。');
    this.removed.add(id);
  }
  private assertWritable(at: CommandOrigin, kind: FlowKind, id: string) {
    if (this.removed.has(id))
      reject(at, 'change.conflict', '不能修改当前稿中已移除的故事或装配。');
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
    const previous = this.model.readStories.some(
      (s) => s.fulfillmentStoryRef === story.id,
    )
      ? this.sourceIndex().get(story.id)
      : this.sources?.get(story.id);
    if (
      previous?.type === 'fulfillment_story' &&
      (this.sourceEdits.has(story.id) ||
        previous.steps.some((s) => s.operation !== 'issue'))
    ) {
      const projected = projectFulfillmentStory(story);
      const issues = new Map(projected.steps.map((s) => [s.id, s]));
      const steps = previous.steps.flatMap((s) => {
        if (s.operation !== 'issue') return [s];
        const next = issues.get(s.id);
        issues.delete(s.id);
        return next ? [next] : [];
      });
      steps.push(...issues.values());
      this.saveSource(at, { ...previous, ...projected, steps });
    } else {
      this.stories.set(story.id, story);
      this.writes.set(story.id, {
        origin: at,
        command: { op: 'story', story },
      });
    }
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
      const sources: Source[] = [];
      const origins = new Map<string, CommandOrigin>();
      for (const [id, origin] of this.sourceEdits) {
        const source = this.sourceIndex().get(id)!;
        if (
          !(source.type === 'business_story' ? source.scenes : source.steps)
            .length
        )
          reject(
            origin,
            'story.empty',
            '业务故事至少需要一幕，系统故事至少需要一个操作。',
          );
        if (commands.length + sources.length >= MAX_PLAN_OPERATIONS)
          reject(
            origin,
            'limit.operations',
            `展开超过 ${MAX_PLAN_OPERATIONS} 个操作，请分段建模。`,
          );
        sources.push(source);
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
