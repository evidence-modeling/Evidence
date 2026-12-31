import {
  canonicalStepRef,
  slugifyIdentifier,
  type DomainModelDocument,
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
import {
  storyExecutionIndex,
  StorySourceProjectionError,
} from '../story/storySources.js';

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

interface SourceEdit {
  origin: CommandOrigin;
  previous: Story | undefined;
  positions?: Map<string, CommandOrigin>;
}

/** Keep one final source per story and the origin of each authored change. */
export class FlowDrafts {
  readonly sources: Map<string, Story>;
  private readonly reserved = new Set<string>();
  private generated?: ReadonlySet<string>;
  private readonly removed = new Set<string>();
  private readonly edits = new Map<string, SourceEdit>();
  constructor(
    private readonly model: DomainModelDocument,
    private readonly reads: Set<string>,
  ) {
    this.sources = new Map(authoredStories(model).map((s) => [s.id, s]));
  }
  source(id: string) {
    if (this.removed.has(id)) return;
    const item = this.sources.get(id);
    if (item && !this.reserved.has(id)) this.reads.add(id);
    return item;
  }
  findSource(at: CommandOrigin, title: string) {
    const matches = [...this.sources.values()].filter(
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
    for (const item of this.sources.values())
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
    if (!this.generated) {
      try {
        this.generated = new Set(storyExecutionIndex(this.model).generated);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        reject(
          at,
          error instanceof StorySourceProjectionError
            ? 'story.reference'
            : 'story.shape',
          error.message,
        );
      }
    }
    const prefix = `story.${slugifyIdentifier(title).slice(0, 40).replace(/-$/u, '') || 'n'}`;
    let id = prefix;
    for (
      let suffix = 2;
      this.sources.has(id) || this.reserved.has(id) || this.generated.has(id);
      suffix++
    )
      id = `${prefix}-${suffix}`;
    this.reserved.add(id);
    return id;
  }
  saveSource(at: CommandOrigin, source: Story, step?: string) {
    const { id, title } = source;
    if (this.removed.has(id))
      reject(at, 'change.conflict', '不能修改已移除的故事。');
    const previous = this.sources.get(id);
    if (!previous && !this.reserved.has(id))
      reject(at, 'reference.invalid', '只能修改已创作的故事。');
    if (previous?.provenance === 'record')
      reject(at, 'story.provenance', '不能用模拟草稿改写真实记录。');
    if (title !== previous?.title) this.uniqueTitle(at, title, id);
    let edit = this.edits.get(id);
    if (!edit) this.edits.set(id, (edit = { origin: at, previous }));
    else edit.origin = at;
    if (step) (edit.positions ??= new Map()).set(step, at);
    this.sources.set(id, source);
  }
  remove(at: CommandOrigin, id: string) {
    if (this.edits.has(id))
      reject(at, 'change.conflict', '不能移除当前稿中新增或已变更的故事。');
    if (!this.source(id)) reject(at, 'flow.notFound', '找不到此故事。');
    this.removed.add(id);
  }
  appendTo(commands: PlannedCommand<AuthoringCommand>[], writes: Set<string>) {
    if (!this.edits.size) return 0;
    const sources: Story[] = [];
    const origins = new Map<string, CommandOrigin>();
    for (const [id, { origin, previous, positions }] of this.edits) {
      const source = this.sources.get(id)!;
      if (!source.scenes.length)
        reject(origin, 'story.empty', '故事至少需要一个步骤。');
      if (commands.length + sources.length >= MAX_PLAN_OPERATIONS)
        reject(
          origin,
          'limit.operations',
          `展开超过 ${MAX_PLAN_OPERATIONS} 个操作，请分段建模。`,
        );
      sources.push(positions ? boundSource(source, previous) : source);
      origins.set(id, origin);
      if (positions)
        for (const [step, at] of positions)
          origins.set(canonicalStepRef(id, step), at);
      writes.add(id);
    }
    commands.push({
      origin: origins.get(sources[0].id)!,
      command: { op: 'author_sources', sources },
      stepOrigins: Object.fromEntries(origins),
    });
    return sources.length;
  }
}
