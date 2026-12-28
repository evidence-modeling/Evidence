import {
  slugifyIdentifier,
  type DomainModelDocument,
  type DomainStoryAST,
  type DomainJourneyAST,
} from '@evidence/schema';
import {
  type AuthoringCommand,
  type PlannedCommand,
  type CommandOrigin,
  MAX_PLAN_OPERATIONS,
} from '../changePlan.js';
import { reject } from './diagnostics.js';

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
  private readonly reserved = new Map<string, FlowKind>();
  private readonly removed = new Set<string>();
  constructor(
    model: DomainModelDocument,
    private readonly reads: Set<string>,
  ) {
    this.stories = new Map(model.stories.map((s) => [s.id, s]));
    this.journeys = new Map(model.journeys.map((j) => [j.id, j]));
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
      reject(at, 'reference.invalid', '找不到此模型中的故事或旅程引用。');
    this.reads.add(id);
    return entry;
  }
  find(at: CommandOrigin, kind: FlowKind, title: string) {
    const entries = this.entries(kind).values();
    const matches: (DomainStoryAST | DomainJourneyAST)[] = [];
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
    const prefix = `${kind}.${slugifyIdentifier(title).slice(0, 40).replace(/-$/u, '') || 'n'}`;
    let id = prefix;
    for (
      let suffix = 2;
      this.stories.has(id) ||
      this.journeys.has(id) ||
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
    if (!entry) reject(at, 'flow.notFound', '找不到此故事或旅程。');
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
    if (entry.title !== title) {
      if ('steps' in entry) this.saveStory(at, { ...entry, title });
      else this.saveJourney(at, { ...entry, title });
    }
  }
  remove(at: CommandOrigin, kind: FlowKind, id: string) {
    if (this.writes.has(id))
      reject(
        at,
        'change.conflict',
        '不能移除当前稿中新增或已变更的故事或旅程。',
      );
    if (!this.entries(kind).delete(id))
      reject(at, 'flow.notFound', '找不到此故事或旅程。');
    this.removed.add(id);
  }
  private assertWritable(at: CommandOrigin, kind: FlowKind, id: string) {
    if (this.removed.has(id))
      reject(at, 'change.conflict', '不能修改当前稿中已移除的故事或旅程。');
    const other = kind === 'story' ? 'journey' : 'story';
    if (this.entries(other).has(id) || this.reserved.get(id) === other)
      reject(at, 'change.conflict', `故事和旅程不能共用标识「${id}」。`);
  }
  saveStory(at: CommandOrigin, story: DomainStoryAST, step?: string) {
    this.assertWritable(at, 'story', story.id);
    this.stories.set(story.id, story);
    this.writes.set(story.id, { origin: at, command: { op: 'story', story } });
    if (step) {
      let positions = this.positions.get(story.id);
      if (!positions) this.positions.set(story.id, (positions = new Map()));
      positions.set(step, at);
    }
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
    for (const [id, { origin, command }] of this.writes) {
      if (command.op === 'story' && !command.story.steps.length)
        reject(origin, 'story.empty', '故事需要至少一个业务步骤。');
      if (commands.length >= MAX_PLAN_OPERATIONS)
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
