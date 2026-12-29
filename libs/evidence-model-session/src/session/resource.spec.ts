import { expect, it } from 'vitest';
import { createPlanBuilder } from '@evidence/model-core/planning';
import { createEmptyDomainModel } from '@evidence/schema';
import { createModelSession } from './createModelSession.js';

const scope = { contexts: 'all', createContexts: true } as const;
const pos = { kind: 'eml', line: 1, column: 1 } as const;

function catalog() {
  const model = createEmptyDomainModel();
  const session = createModelSession({ document: model });
  const plan = createPlanBuilder({ model, base: session.version(), scope });
  const context = plan.createContext(pos, {
    kind: 'domain',
    label: '溪桥课堂',
  });
  const thing = {
    category: 'participant',
    kind: 'thing',
    contextRef: context.id,
  } as const;
  const column = plan.create(pos, '专栏', thing);
  const editor = plan.createRole(pos, {
    label: '编辑',
    context,
    kind: 'party',
  });
  plan.create(
    pos,
    '章节',
    {
      ...thing,
      access: [{ operation: 'create', scope: 'global', roleRefs: [editor.id] }],
    },
    column.id,
  );
  return { session, plan, column };
}

it('resolves aggregate membership by local key without demoting roots that have ordinary references', () => {
  const { session, plan, column } = catalog();
  const author = plan.createParty(pos, {
    domain: plan.resolve(pos, column.contextRef, 'context'),
    label: '作者',
  });
  plan.link(pos, 'references', column, author);
  const result = session.applyPlan(plan.build(), scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  const { entities, relationships } = result.document;
  const find = (label: string) => entities.find((e) => e.label === label)!;
  expect(find('溪桥课堂')).toMatchObject({
    rootRefs: [find('专栏').id, find('作者').id],
  });
  expect(find('专栏')).not.toHaveProperty('roleRefs');
  expect(find('章节')).toMatchObject({
    access: [{ operation: 'create', roleRefs: [find('编辑').id] }],
  });
  expect(relationships).toContainEqual(
    expect.objectContaining({
      kind: 'references',
      sourceRef: find('章节').id,
      targetRef: find('专栏').id,
    }),
  );
});

it.each(['foreign', 'role'] as const)(
  'rejects a forged %s parent binding before publishing any entities',
  (attack) => {
    const { session, plan, column } = catalog();
    const context = plan.createContext(pos, { kind: 'domain', label: '其他' });
    plan.createParty(pos, { domain: context, label: '其他作者' });
    if (attack === 'role')
      plan.createRole(pos, {
        kind: 'party',
        label: '读者',
        context: plan.resolve(pos, column.contextRef, 'context'),
      });
    else
      plan.create(pos, '外域章节', {
        category: 'participant',
        kind: 'thing',
        contextRef: context.id,
      });
    const request = plan.build();
    const command = request.commands.at(-1)?.command;
    if (command?.op !== 'create') throw Error('Missing creation');
    command.parentRef = column.id;
    const before = session.getDocument();
    expect(session.applyPlan(request, scope)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'relationship.endpoint' }],
    });
    expect(session.getDocument()).toBe(before);
  },
);
