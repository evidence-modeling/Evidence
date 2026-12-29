import { expect, it } from 'vitest';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { compileSource } from './index.js';

const model = createEmptyDomainModel();
const intro = `const d = Context("溪桥课堂", {kind:"domain"})
const editor = Role(d,"编辑",{kind:"party"})`;
const compile = (source: string) =>
  compileSource(`${intro}\n${source}`, {
    model,
    base: { revision: 0, digest: digestCanonicalJson(model) },
    scope: { contexts: 'all', createContexts: true },
  });

it('keeps browsing read-only and binds explicit writers and fields on a child resource', () => {
  const result =
    compile(`const column = Resource("专栏",{domain:d,fields:{title:Text()}})
const chapter = Resource("章节",{domain:d,parent:column,roles:[editor],fields:{
  previewText:{type:Text(),label:"试读内容",meaning:"免费阅读的正文"}
}})
const preview = chapter.previewText
Reference(chapter,column)`);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  const commands = result.plan.commands.map(({ command }) => command);
  const created = (label: string) => {
    const entry = commands.find(
      (cmd) => cmd.op === 'create' && cmd.entity.label === label,
    );
    if (entry?.op !== 'create') throw Error(label);
    return entry;
  };
  const column = created('专栏');
  expect(column.entity).not.toHaveProperty('roleRefs');
  expect(created('章节')).toMatchObject({
    parentRef: column.entity.key,
    entity: {
      category: 'participant',
      kind: 'thing',
      contextRef: created('溪桥课堂').entity.key,
      access: ['create', 'update', 'replace', 'delete'].map((operation) => ({
        operation,
        scope: 'global',
        roleRefs: [created('编辑').entity.key],
      })),
      attributes: [
        {
          name: 'preview_text',
          label: '试读内容',
          meaning: '免费阅读的正文',
          valueType: 'string',
        },
      ],
    },
  });
  expect(commands.some((cmd) => cmd.op === 'link')).toBe(false);
});

it.each([
  ['roles:[]', 'resource.roles'],
  ['roles:[editor,editor]', 'resource.roles'],
  ['roles:[d]', 'type.entity'],
  [
    'roles:[Role(Context("其他",{kind:"domain"}),"作者",{kind:"party"})]',
    'role.foreign',
  ],
  ['parent:editor', 'type.entity'],
  [
    'parent:Resource("其他",{domain:Context("外域",{kind:"domain"})})',
    'resource.parent',
  ],
  ['fields:{unitPrice:Integer(),unit_price:Integer()}', 'field.duplicate'],
  ['fields:{id:Text()}', 'field.identity'],
  ['fields:{title:"标题"}', 'type.field'],
  ['roleRefs:[editor]', 'field.unknown'],
])('rejects invalid resource option %s', (option, code) => {
  expect(compile(`Resource("专栏",{domain:d,${option}})`)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code, line: 3 }],
  });
});
