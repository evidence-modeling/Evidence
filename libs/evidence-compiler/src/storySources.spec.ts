import { expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  digestCanonicalJson,
  type BusinessStory,
  type DomainModelDocument,
} from '@evidence/schema';
import { compileSource, type CompileScope } from './index.js';

const empty = createEmptyDomainModel();
const full = { contexts: 'all', createContexts: true } as const;
function compile(
  source: string,
  model: DomainModelDocument = empty,
  scope: CompileScope = full,
) {
  return compileSource(source, {
    model,
    base: { revision: 0, digest: digestCanonicalJson(model) },
    scope,
  });
}

function authored(
  source: string,
  model?: DomainModelDocument,
  scope?: CompileScope,
) {
  const result = compile(source, model, scope);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  const command = result.plan.commands.find(
    ({ command }) => command.op === 'author_sources',
  )?.command;
  if (command?.op !== 'author_sources') throw Error('No authored stories');
  return command.sources;
}

const catalog = `const d = Context("内容",{kind:"domain"})
const reader = Role(d,"读者",{kind:"party"})
const editor = Role(d,"主编",{kind:"party"})
const column = Resource("专栏",{domain:d,roles:[editor],fields:{title:Text()}})`;
const browse = `${catalog}
const view = DomainStory("看专栏",{context:d,root:column,inputs:{column:column}})
List(view,column,{id:"catalog",actor:reader,activity:"浏览",scope:"public"})
Read(view,column,{id:"details",actor:reader,activity:"了解",scope:"public",target:"input.column"})`;
const purchase = `${catalog}
const c = Context("订阅",{kind:"contract"})
const buyer = Role(c,"买家",{kind:"party"})
const seller = Role(c,"溪桥课堂",{kind:"party"})
const order = Contract(c,"订阅合同",{buyer:buyer,seller:seller,subject:column})
const bill = Request(order,"付款请求",{issuer:seller,debtor:buyer})`;

it('completes an earlier narrative in place, keeping related scenes together before later decisions', () => {
  const [draft] =
    authored(`const b = BusinessStory("小林订阅",{provenance:"simulation"})
Narrate(b,{id:"browse",title:"了解内容",text:"小林看专栏。"})
Narrate(b,{id:"consider",text:"小林考虑后决定购买。"})`);
  if (draft.type !== 'business_story') throw Error('Expected a business story');
  const model = { ...empty, businessStories: [draft] };
  const stories = authored(
    `${browse}
const b = FindBusinessStory("小林订阅")
const chosen = Input(b,"chosen",column)
Scene(b,view,{id:"browse",bindings:{column:chosen}})
const trial = DomainStory("免费试读",{context:d,root:column,inputs:{selection:column}})
Read(trial,column,{id:"sample",actor:reader,activity:"试读",scope:"public",target:"input.selection"})
Scene(b,trial,{id:"trial",sectionId:"browse",bindings:{selection:"browse#details"}})
ChangeStep(Step(FindDomainStory("免费试读"),"sample"),{activity:"免费试读"})`,
    model,
  );
  expect(stories.find((story) => story.id === draft.id)).toMatchObject({
    scenes: [
      {
        id: 'browse',
        kind: 'domain',
        title: '了解内容',
        bindings: { column: 'input.chosen' },
      },
      {
        id: 'trial',
        sectionId: 'browse',
        title: '了解内容',
        bindings: { selection: 'browse#details' },
      },
      { id: 'consider', kind: 'narrative', text: '小林考虑后决定购买。' },
    ],
  });
  expect(stories.find((story) => story.title === '免费试读')).toMatchObject({
    steps: [{ activity: '免费试读', targetRef: 'input.selection' }],
  });
  expect(draft.scenes[0].kind).toBe('narrative');
});

it('keeps queries between issues, binds inputs and edits the original issue through FindStory', () => {
  const stories = authored(`${purchase}
const f = FulfillmentStory("购买",{context:c,provenance:"simulation",inputs:{chosen:column}})
const signed = Perform(f,order,{id:"signed",actor:buyer,activity:"购买"})
const check = Read(f,order,{id:"check",actor:buyer,activity:"查看",scope:"own",target:signed})
const reopened = FindStory("购买")
Perform(reopened,bill,{id:"charge",actor:seller,activity:"请求付款",uses:{review:check},basedOn:[signed,check,"input.chosen"]})
ChangeStep(reopened.signed,{activity:"订阅",uses:{subject:"input.chosen"}})
ChangeStep(reopened.check,{scope:"authorized"})
List(f,bill,{id:"invoices",actor:buyer,activity:"核对",scope:"own",parent:"signed"})`);
  expect(stories).toMatchObject([
    {
      type: 'fulfillment_story',
      steps: [
        {
          operation: 'issue',
          activity: '订阅',
          uses: { subject: 'input.chosen' },
        },
        { operation: 'read', scope: 'authorized', targetRef: 'signed' },
        {
          operation: 'issue',
          uses: { review: 'check' },
          basedOn: ['signed', 'check', 'input.chosen'],
        },
        { operation: 'list', parentRef: 'signed' },
      ],
    },
  ]);
});

it('preserves resource instance lineage and typed facts when revising domain writes', () => {
  const stories = authored(`${catalog}
const manage = DomainStory("编辑专栏",{context:d,root:column})
const first = Create(manage,column,{id:"first",actor:editor,activity:"新建",values:{title:"草稿"}})
ChangeStep(first,{values:{title:"专栏"}})
Update(manage,column,{id:"second",actor:editor,activity:"修改",target:first,values:{title:"修订"}})
Replace(manage,column,{id:"third",actor:editor,activity:"替换",target:manage.second,values:{title:"定稿"}})
Delete(manage,column,{id:"last",actor:editor,activity:"删除",target:"third",deniedActors:[reader]})`);
  expect(stories).toMatchObject([
    {
      type: 'domain_story',
      steps: [
        { operation: 'create', values: { title: '专栏' } },
        { operation: 'update', targetRef: 'first' },
        { operation: 'replace', targetRef: 'second' },
        {
          operation: 'delete',
          targetRef: 'third',
          deniedActorRefs: [expect.any(String)],
        },
      ],
    },
  ]);
});

it.each([
  ['BusinessStory("故事",{provenance:"record"})', 'story.provenance'],
  ['FulfillmentStory("履约",{context:d})', 'story.provenance'],
  [
    'Read(view,column,{id:"bad",actor:reader,activity:"查",scope:"public",deniedActors:[editor]})',
    'story.deniedActors',
  ],
  [
    'Read(view,column,{id:"bad",actor:reader,activity:"查",scope:"own",target:"input.missing"})',
    'story.binding',
  ],
  [
    'Read(view,column,{id:"bad",actor:reader,activity:"查",scope:"own",target:"catalog"})',
    'story.binding',
  ],
  ['ChangeStep(view.details,{target:"details"})', 'story.binding'],
  [
    'Update(view,column,{id:"bad",actor:editor,activity:"改",target:"details",values:{title:42}})',
    'story.value',
  ],
  [
    'Delete(view,column,{id:"bad",actor:editor,activity:"删",target:"details",values:{}})',
    'field.unknown',
  ],
  [
    'Scene(b,view,{id:"bad",bindings:{column:"future#details"}})',
    'story.binding',
  ],
  [
    'Scene(b,view,{id:"bad",bindings:{column:"previous#catalog"}})',
    'story.binding',
  ],
  ['Scene(b,view,{id:"bad",bindings:{column:"input.other"}})', 'story.binding'],
  ['Scene(b,view,{id:"bad"})', 'story.binding'],
])('rejects invalid authorization or binding: %s', (statement, code) => {
  expect(
    compile(`${browse}
const other = Resource("文章",{domain:d})
const b = BusinessStory("小林订阅",{provenance:"simulation",inputs:{item:column,other:other}})
Scene(b,view,{id:"previous",bindings:{column:"input.item"}})
${statement}`),
  ).toMatchObject({ status: 'invalid', diagnostics: [{ code }] });
});

it('uses an authorized handle to disambiguate same-titled stories without widening scope', () => {
  const story: BusinessStory = {
    type: 'business_story',
    id: 'business.a',
    title: '选购',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      {
        kind: 'narrative',
        id: 'choose',
        sectionId: 'choose',
        title: '选择',
        text: '选择专栏。',
      },
    ],
  };
  const model = {
    ...empty,
    businessStories: [story, { ...story, id: 'business.b' }],
  };
  const scope: CompileScope = {
    ...full,
    subject: 'reader',
    handles: new Map([
      [
        'selected',
        {
          kind: 'story',
          key: 'business.b',
          modelId: model.manifest.id,
          subject: 'reader',
          base: { revision: 0, digest: digestCanonicalJson(model) },
        },
      ],
    ]),
  };
  const edit = 'Narrate(Ref("selected"),{id:"choose",text:"小林选择专栏。"})';
  expect(compile('FindBusinessStory("选购")', model)).toMatchObject({
    status: 'needs_facts',
  });
  expect(authored(edit, model, scope)).toMatchObject([
    {
      id: 'business.b',
      scenes: [{ id: 'choose', text: '小林选择专栏。' }],
    },
  ]);
  expect(compile(edit, model, { ...scope, contexts: [] })).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'scope.denied' }],
  });
});
