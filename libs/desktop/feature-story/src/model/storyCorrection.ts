import { analyzeRule } from '@evidence/cel';
import {
  applyStoryCatalog,
  authoredStories,
  strictValidateDomainModel,
} from '@evidence/model-core';
import { storyUsers, type OperatorCommand } from '@evidence/model-session/view';
import {
  equalJsonData,
  isStoryValueOfType,
  type AttributeAST,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
  type RuleAST,
  type Story,
  type StoryContent,
} from '@evidence/schema';

type Call = Extract<StoryContent, { kind: 'reference' }>;
type Content = Exclude<StoryContent, Call>;
type Scope = 'instance' | 'definition';
type Line = {
  key: string;
  text: string;
  operation?: {
    sceneId: string;
    story?: { id: string };
    resolvedBasis?: readonly string[];
    entityId: string;
    step: (DomainStory | FulfillmentStory)['steps'][number];
  };
};
type Target = { label: string; id: string } & (
  | { kind: 'text' }
  | { kind: 'field'; field: AttributeAST; clock: boolean }
  | { kind: 'label'; field: AttributeAST; entityId: string }
  | { kind: 'rule'; rule: RuleAST }
);
export interface CorrectionPreview {
  before: string;
  after: string;
  command: OperatorCommand;
  affected: { id: string; title: string }[];
}
export interface CorrectionPlanner {
  source: string;
  inherited?: boolean;
  call?: string;
  targets: Target[];
  original: (target: Target, scope: Scope) => string;
  preview: (target: Target, scope: Scope, input: string) => CorrectionPreview;
}
interface Location {
  story: Story;
  content: Content;
  call?: Call;
}

// Match the complete occurrence, never split an alias on dots: dots are legal
// inside authored IDs. Mixed-story operations get an extra inline call.
function locate(
  catalog: ReadonlyMap<string, Story>,
  story: Story,
  line: Line,
  path = '',
  call?: Call,
): Location | undefined {
  const { operation } = line;
  for (const scene of story.scenes) {
    for (const content of scene.steps) {
      const alias = path ? `${path}.${content.id}` : content.id;
      if (content.kind === 'reference') {
        const key = operation?.sceneId ?? line.key;
        if (key === alias || key.startsWith(`${alias}.`)) {
          const source = catalog.get(content.storyRef)!;
          const result = locate(catalog, source, line, alias, call ?? content);
          if (result) return result;
        }
      } else if (content.kind === 'narrative') {
        if (!operation && alias === line.key) return { story, content, call };
      } else if (
        operation &&
        content.id === operation.step.id &&
        content.objectRef === operation.entityId &&
        (operation.sceneId === (path || story.id) ||
          operation.sceneId === alias)
      )
        return { story, content, call };
    }
  }
  return undefined;
}

function uses(rule: RuleAST, id: string) {
  return (
    rule.target?.entityRef === id ||
    rule.trigger?.subjectRef === id ||
    rule.trigger?.requestRef === id ||
    Object.values(rule.bindings).some(
      (binding) => 'ref' in binding && binding.ref === id,
    )
  );
}

function inputValue(value: unknown) {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function fieldValue(field: AttributeAST, input: string) {
  const type = field.valueType;
  let value: unknown = input;
  if (type === 'int' || type === 'uint') {
    if (Number.isSafeInteger(Number(input)) && String(Number(input)) === input)
      value = Number(input);
  } else if (
    ['list', 'map', 'money', 'bool', 'decimal', 'double', 'dynamic'].includes(
      type,
    )
  ) {
    try {
      value = JSON.parse(input);
    } catch {
      throw new Error(`请按 ${type} 格式填写「${field.label}」。`);
    }
  }
  if (!isStoryValueOfType(value, type))
    throw new Error(`「${field.label}」需要 ${type} 类型的值。`);
  return value;
}

function patchInstance(call: Call, line: Line, target: Target, value: unknown) {
  const overrides: NonNullable<Call['overrides']> = (call.overrides ??= {});
  const op = line.operation;
  if (!op) {
    const path = line.key.slice(call.id.length + 1);
    overrides.narratives = { ...overrides.narratives, [path]: String(value) };
    return;
  }
  const patches: NonNullable<typeof overrides.steps> = (overrides.steps ??= {});
  const path = op.sceneId.slice(call.id.length + 1);
  // A pre-existing short selector already names this unique operation. Adding
  // the qualified alias as well would create two conflicting patches.
  const key =
    !path || Object.hasOwn(patches, op.step.id)
      ? op.step.id
      : `${path}.${op.step.id}`;
  const patch: (typeof patches)[string] = (patches[key] = {
    ...(Object.hasOwn(patches, key) ? patches[key] : {}),
  });
  if (target.kind === 'text') patch.text = String(value);
  else if (target.kind === 'field') {
    if (target.clock) patch.asOf = String(value);
    else patch.values = { ...patch.values, [target.field.name]: value };
  }
}

export function storyCorrection(
  document: DomainModelDocument,
  storyId: string,
  line: Line,
): CorrectionPlanner {
  const stories = authoredStories(document);
  const catalog = new Map(stories.map((story) => [story.id, story]));
  const root = catalog.get(storyId);
  let location = root && locate(catalog, root, line);
  const origin = line.operation?.resolvedBasis && line.operation.story?.id;
  const inherited = !location && !!origin && origin !== storyId;
  if (inherited) {
    const owner = catalog.get(origin);
    if (owner && line.operation)
      location = locate(catalog, owner, {
        ...line,
        operation: { ...line.operation, sceneId: origin },
      });
  }
  if (!root || !location)
    throw new Error('找不到对应的原步骤，请重新选择故事。');
  const { story, content, call } = location;
  const targets: Target[] = [{ id: 'text', kind: 'text', label: '步骤叙述' }];
  const op = line.operation;
  if (op && content.kind === 'operation') {
    const entity = document.entities.find(({ id }) => id === op.entityId);
    const attributes = entity?.attributes ?? [];
    if (
      content.operation.action === 'create' ||
      content.operation.action === 'update'
    ) {
      for (const field of attributes) {
        if (
          field.derivedByRuleRef ||
          (field.source?.kind === 'reference' &&
            !(
              'values' in op.step &&
              Object.hasOwn(op.step.values ?? {}, field.name)
            ))
        )
          continue;
        const clock =
          op.step.operation === 'issue' &&
          (field.timeRole === 'occurrence' || field.timeRole === 'start');
        targets.push({
          id: `field:${field.name}`,
          kind: 'field',
          field,
          clock,
          label: `字段值 · ${field.label}`,
        });
      }
    }
    for (const field of attributes) {
      targets.push({
        id: `label:${field.name}`,
        kind: 'label',
        field,
        entityId: op.entityId,
        label: `字段显示名 · ${field.label}`,
      });
    }
    for (const rule of document.rules) {
      if (uses(rule, op.entityId))
        targets.push({
          id: `rule:${rule.id}`,
          kind: 'rule',
          rule,
          label: `规则 · ${rule.label}`,
        });
    }
  }

  function sample(scope: Scope, target: Extract<Target, { kind: 'field' }>) {
    const step = scope === 'instance' ? op!.step : content;
    if (target.clock && 'asOf' in step) return step.asOf;
    return 'values' in step ? step.values?.[target.field.name] : undefined;
  }

  function original(target: Target, scope: Scope) {
    if (target.kind === 'rule') return target.rule.expression;
    if (target.kind === 'label') return target.field.label;
    if (target.kind === 'field') {
      const value = sample(scope, target);
      return target.field.valueType === 'dynamic' && value !== undefined
        ? JSON.stringify(value)
        : inputValue(value);
    }
    if (scope === 'instance' || !call) return line.text;
    return content.kind === 'narrative'
      ? content.text
      : ('narration' in content && content.narration) || content.activity;
  }

  function preview(target: Target, scope: Scope, input: string) {
    const before = original(target, scope);
    const text = target.kind === 'field' ? input : input.trim();
    if (!text.trim()) throw new Error('请填写修改后的内容。');
    if (before === text) throw new Error('内容没有变化，请修改后再预览。');
    const draft = { ...document };
    let command: OperatorCommand;
    let affected: Set<string>;
    if (target.kind === 'label') {
      const { field, entityId } = target;
      draft.entities = document.entities.map((entity) =>
        entity.id !== entityId
          ? entity
          : {
              ...entity,
              attributes: entity.attributes!.map((item) =>
                item === field ? { ...field, label: text } : item,
              ),
            },
      );
      command = {
        operator: 'upsert_entities',
        input: {
          entities: [
            {
              ref: entityId,
              attributes: {
                upsert: [{ attributeName: field.name, patch: { label: text } }],
              },
            },
          ],
        },
      };
      const users = stories.filter((source) =>
        source.scenes.some((scene) =>
          scene.steps.some(
            (step) => step.kind === 'operation' && step.objectRef === entityId,
          ),
        ),
      );
      affected = storyUsers(
        document,
        users.map(({ id }) => id),
      );
    } else if (target.kind === 'rule') {
      const rule = { ...target.rule, expression: text };
      draft.rules = document.rules.map((saved) =>
        saved.id === rule.id ? rule : saved,
      );
      const error = analyzeRule(draft, rule);
      if (error) throw new Error(`请检查规则表达式：${error}`);
      command = {
        operator: 'mutate_rules',
        input: { upsert: [{ ruleId: rule.id, patch: { expression: text } }] },
      };
      const users = stories.filter(
        (source) =>
          source.forkedFrom?.triggerRuleRef === rule.id ||
          source.scenes.some((scene) =>
            scene.steps.some(
              (step) => step.kind === 'operation' && uses(rule, step.objectRef),
            ),
          ),
      );
      affected = storyUsers(
        document,
        users.map(({ id }) => id),
      );
    } else {
      const local = scope === 'instance';
      const owner = local ? root! : story;
      if (owner.provenance === 'record')
        throw new Error('不能修改真实记录。请在模拟故事中提出纠正。');
      const next = structuredClone(owner);
      const stepId = local ? call?.id : content.id;
      const step = next.scenes
        .flatMap((scene) => scene.steps)
        .find(({ id }) => id === stepId);
      if (!step) throw new Error('找不到修改对象，请重新选择步骤。');
      const value =
        target.kind === 'field' ? fieldValue(target.field, text) : text;
      if (
        target.kind === 'field' &&
        equalJsonData(sample(scope, target), value)
      )
        throw new Error('字段值没有变化，请修改后再预览。');
      if (step.kind === 'reference') patchInstance(step, line, target, value);
      else if (step.kind === 'narrative') step.text = text;
      else if (target.kind === 'field') {
        if (target.clock) step.asOf = text;
        else
          Object.assign(step, {
            values: {
              ...('values' in step ? step.values : {}),
              [target.field.name]: value,
            },
          });
      } else if (op?.step.operation === 'issue')
        Object.assign(step, { narration: text });
      else step.activity = text;
      applyStoryCatalog(
        draft,
        stories.map((s) => (s === owner ? next : s)),
      );
      command = {
        operator: 'upsert_stories',
        input: { storySources: { upsert: [next] } },
      };
      affected = storyUsers(document, [owner.id]);
    }
    const check = strictValidateDomainModel(draft);
    if (!check.valid)
      throw new Error(check.issues.map(({ message }) => message).join('；'));
    return {
      before,
      after: text,
      command,
      affected: stories
        .filter(({ id }) => affected.has(id))
        .map(({ id, title }) => ({ id, title })),
    };
  }
  return {
    source: story.title,
    call: call?.id,
    inherited,
    targets,
    original,
    preview,
  };
}
