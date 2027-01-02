import { expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  digestCanonicalJson,
  type Story,
  type DomainModelDocument,
} from '@evidence/schema';
import { applyStoryCatalog } from '@evidence/model-core';
import { createProcurementModel } from '@evidence/model-core/testing';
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
  expect(command.sources.every((source) => source.type === 'story')).toBe(true);
  return command.sources;
}

const catalog = `const d = Context("内容",{kind:"domain"})
const reader = Role(d,"读者",{kind:"party"})
const editor = Role(d,"主编",{kind:"party"})
const column = Resource("专栏",{domain:d,roles:[editor],fields:{title:Text()}})`;
const browse = `${catalog}
const view = Story("看专栏",{context:d,root:column,inputs:{column:column}})
Read(view,column,{cardinality:"many",id:"catalog",actor:reader,activity:"浏览",scope:"public"})
Read(view,column,{id:"details",actor:reader,activity:"了解",scope:"public",target:"input.column"})`;
const purchase = `${catalog}
const c = Context("订阅",{kind:"contract"})
const buyer = Role(c,"买家",{kind:"party"})
const seller = Role(c,"溪桥课堂",{kind:"party"})
const order = Contract(c,"订阅合同",{buyer:buyer,seller:seller,subject:column})
const bill = Request(order,"付款请求",{responsible:seller,debtor:buyer})`;

it('completes an earlier narrative in place, keeping related scenes together before later decisions', () => {
  const [draft] =
    authored(`const b = Story("小林订阅",{provenance:"simulation"})
Narrate(b,{id:"browse",title:"了解内容",text:"小林看专栏。"})
Narrate(b,{id:"consider",text:"小林考虑后决定购买。"})`);
  const model = structuredClone(empty);
  applyStoryCatalog(model, [draft]);
  const stories = authored(
    `${browse}
const b = FindStory("小林订阅")
const chosen = Input(b,"chosen",column)
Call(b,view,{id:"browse",bindings:{column:chosen}})
const trial = Story("免费试读",{context:d,root:column,inputs:{selection:column}})
Read(trial,column,{id:"sample",actor:reader,activity:"试读",scope:"public",target:"input.selection"})
Call(b,trial,{id:"trial",sectionId:"browse",bindings:{selection:"browse#details"}})
ChangeStep(Step(FindStory("免费试读"),"sample"),{activity:"免费试读"})`,
    model,
  );
  expect(stories.find((story) => story.id === draft.id)).toMatchObject({
    scenes: [
      {
        id: 'browse',
        title: '了解内容',
        steps: [
          {
            id: 'browse',
            kind: 'reference',
            bindings: { column: 'input.chosen' },
          },
          {
            id: 'trial',
            kind: 'reference',
            bindings: { selection: 'browse#details' },
          },
        ],
      },
      {
        id: 'consider',
        steps: [{ kind: 'narrative', text: '小林考虑后决定购买。' }],
      },
    ],
  });
  expect(stories.find((story) => story.title === '免费试读')).toMatchObject({
    scenes: [
      { steps: [{ activity: '免费试读', targetRef: 'input.selection' }] },
    ],
  });
  expect(draft.scenes[0].steps[0].kind).toBe('narrative');
});

it('reopens the authored scene, not its private operation or call instances', () => {
  const model = createProcurementModel();
  const stories = authored(
    `const c = FindContext("采购合同上下文")
const buyer = FindRole(c,"买方")
const order = FindEvidence(c,"采购合同")
const sign = Story("签合同",{context:c})
Create(sign,order,{id:"signed",actor:buyer,activity:"签署",values:{quantity:1}})
const flow = Story("首次采购")
Narrate(flow,{id:"start",text:"买方确认数量。"})
const copy = Call(flow,sign,{id:"copy",sectionId:"start",overrides:{steps:{signed:{values:{quantity:2}}}}})
Read(flow,order,{id:"review",actor:buyer,activity:"查看合同",scope:"own",target:copy.signed})`,
    model,
  );
  applyStoryCatalog(model, stories);
  const [reopened] = authored(
    `const flow = FindStory("首次采购")
ChangeStep(flow.review,{activity:"核对合同"})
ChangeStep(Step(flow,"start"),{text:"买方确认两件。"})`,
    model,
  );
  expect(reopened).toMatchObject({
    id: stories[1].id,
    scenes: [
      {
        id: 'start',
        steps: [
          { kind: 'narrative', text: '买方确认两件。' },
          {
            kind: 'reference',
            storyRef: stories[0].id,
            overrides: { steps: { signed: { values: { quantity: 2 } } } },
          },
          { kind: 'operation', activity: '核对合同', targetRef: 'copy#signed' },
        ],
      },
    ],
  });
  expect(compile('FindStory("查看合同")', model)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'flow.notFound' }],
  });
  const edit = compile(
    'ChangeStep(Step(FindStory("签合同"),"signed"),{values:{quantity:3}})',
    model,
  );
  expect(edit).toMatchObject({
    status: 'ready',
    plan: { affectedFlows: expect.arrayContaining(stories.map((s) => s.id)) },
  });
  if (edit.status === 'ready')
    expect(edit.plan.affectedFlows).toHaveLength(stories.length);
});

it('accepts lowercase RFC 3339 story clocks without rewriting the sample', () => {
  const asOf = '2024-02-29t09:45:00.123z';
  const [story] = authored(`${purchase}
const flow = Story("签约")
Create(flow,order,{id:"signed",actor:buyer,activity:"签署",asOf:"${asOf}"})`);
  expect(story.scenes[0]?.steps[0]).toMatchObject({ asOf });
});

it('keeps a resource and its dependent evidence in one authored scene', () => {
  const [story] = authored(`${purchase}
const flow = Story("选购专栏")
const chosen = Create(flow,column,{id:"chosen",actor:editor,activity:"刊登",values:{title:"基础"}})
Create(flow,order,{id:"signed",actor:buyer,activity:"签署",basedOn:[chosen]})
ChangeStep(flow.chosen,{values:{title:"进阶"}})`);
  expect(story.scenes).toMatchObject([
    {
      steps: [
        { id: 'chosen', values: { title: '进阶' } },
        { id: 'signed', sequence: 1, basedOn: ['chosen'] },
      ],
    },
  ]);
});

it.each([
  'Update(flow,order,{id:"modify",actor:buyer,activity:"修改"})',
  'Delete(flow,bill,{id:"void",actor:seller,activity:"删除"})',
  'Read(flow,buyer,{id:"inspect",actor:buyer,activity:"查看",scope:"own"})',
  'Create(flow,c,{id:"create",actor:buyer,activity:"创建"})',
  'Read(flow,column,{id:"lookup",actor:reader,activity:"查询",scope:"public",cardinality:"batch"})',
  'Update(flow,column,{id:"edit",actor:editor,activity:"更新",mode:"overwrite"})',
])('rejects invalid object/action combinations: %s', (operation) => {
  expect(
    compile(`${purchase}\nconst flow = Story("购买")\n${operation}`),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'story.operation' }],
  });
});

it('keeps queries between evidence steps, binds inputs and edits the original step through FindStory', () => {
  const stories = authored(`${purchase}
const f = Story("购买",{context:c,provenance:"simulation",inputs:{chosen:column}})
const signed = Create(f,order,{id:"signed",actor:buyer,activity:"购买"})
const check = Read(f,order,{id:"check",actor:buyer,activity:"查看",scope:"own",target:signed})
const reopened = FindStory("购买")
Create(reopened,bill,{id:"charge",actor:seller,activity:"请求付款",uses:{review:check},basedOn:[signed,check,"input.chosen"]})
ChangeStep(reopened.signed,{activity:"订阅",uses:{subject:"input.chosen"}})
ChangeStep(reopened.check,{scope:"authorized"})
Read(f,bill,{cardinality:"many",id:"invoices",actor:buyer,activity:"核对",scope:"own",parent:"signed"})`);
  expect(stories).toMatchObject([
    {
      type: 'story',
      scenes: [
        {
          steps: [
            {
              operation: { action: 'create' },
              activity: '订阅',
              uses: { subject: 'input.chosen' },
            },
            {
              operation: { action: 'read', cardinality: 'one' },
              scope: 'authorized',
              targetRef: 'signed',
            },
            {
              operation: { action: 'create' },
              uses: { review: 'check' },
              basedOn: ['signed', 'check', 'input.chosen'],
            },
            {
              operation: { action: 'read', cardinality: 'many' },
              parentRef: 'signed',
            },
          ],
        },
      ],
    },
  ]);
});

it.each([
  'BusinessStory',
  'FindBusinessStory',
  'DomainStory',
  'FindDomainStory',
  'FulfillmentStory',
  'FindFulfillmentStory',
  'AssembleBusinessStory',
  'FindAssembly',
  'Perform',
  'List',
  'Replace',
  'Scene',
  'Journey',
  'FindJourney',
])('rejects removed builtin %s before evaluating its arguments', (name) => {
  expect(compile(`${name}(NoSuchArgument())`)).toMatchObject({
    status: 'invalid',
    diagnostics: [
      { code: 'builtin.unknown', message: `未知内置操作 ${name}。` },
    ],
  });
});

it('keeps assembly prerequisites, fork anchors and identical local step names distinct', () => {
  const result = compile(`${purchase}
const prior = Story("原单",{context:c,provenance:"simulation"})
Create(prior,order,{id:"signed",actor:buyer,activity:"签约"})
const root = Story("续订",{context:c,provenance:"simulation"})
const copy = Use(root,prior,{as:"first",through:prior.signed})
Create(root,order,{id:"signed",actor:buyer,activity:"续订",basedOn:[copy.signed]})
const branch = Story("逾期",{context:c,provenance:"simulation",fork:root.signed})
Create(branch,bill,{id:"charge",actor:seller,activity:"追款",basedOn:[root.signed]})
Story("核对续订",{rootStory:root})
const assembly = FindStory("核对续订")
Use(assembly,prior,{at:"first",through:prior.signed,overrides:{label:"原件"}})
Variation(prior,root,{assembly:assembly})`);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  const [sources, variation] = result.plan.commands.slice(-2);
  if (sources.command.op !== 'author_sources') throw Error('Missing sources');
  const [prior, root, branch, assembly] = sources.command.sources;
  expect(root).toMatchObject({
    prerequisites: [{ storyId: prior.id, stepId: 'signed', alias: 'first' }],
    scenes: [{ steps: [{ basedOn: ['first#signed'] }] }],
  });
  expect(branch).toMatchObject({
    kind: 'breach_branch',
    forkedFrom: { storyId: root.id, stepId: 'signed' },
    scenes: [{ steps: [{ basedOn: [`${root.id}#signed`] }] }],
  });
  const firstLine = purchase.split('\n').length;
  expect(sources.stepOrigins).toMatchObject({
    [`${prior.id}#signed`]: { line: firstLine + 2 },
    [`${root.id}#signed`]: { line: firstLine + 5 },
  });
  expect(assembly).toMatchObject({
    scenes: [{ steps: [{ kind: 'reference', storyRef: root.id }] }],
    composition: {
      rootStoryRef: root.id,
      prerequisiteBindings: [
        {
          targetRef: 'first',
          providerStoryId: prior.id,
          instanceOverrides: { label: '原件' },
        },
      ],
    },
  });
  expect(variation.command).toMatchObject({
    op: 'spawn_variation',
    compositionId: assembly.id,
  });
});

it('binds named source inputs to the actual receipt role, rejecting duplicate normalized names', () => {
  const program = `${purchase}
const receipt = Confirmation(bill,"付款回执",{responsible:buyer})
const audit = Context("复核",{kind:"contract"})
const slot = Role(audit,"回执依据",{kind:"evidence"})
Assign(receipt,slot)
const provider = Story("收款",{context:c,provenance:"simulation",inputs:{paymentRequest:bill}})
const proof = Create(provider,receipt,{id:"proof",actor:buyer,activity:"确认",basedOn:["input.payment_request"]})
const root = Story("核款",{context:audit,provenance:"simulation"})
const request = Input(root,"request",bill)
const output = Create(root,slot,{id:"audit",actor:seller,activity:"核对",basedOn:[request]})
const assembly = Story("核对收款",{rootStory:root})
Use(assembly,provider,{slot:output,through:proof,inputs:{paymentRequest:request}})`;
  expect(authored(program).at(-1)).toMatchObject({
    type: 'story',
    composition: {
      roleBindings: [
        {
          returnStepId: 'proof',
          inputBindings: { payment_request: 'request' },
        },
      ],
    },
  });
  expect(
    compile(
      program.replace(
        'paymentRequest:request',
        'paymentRequest:request,payment_request:request',
      ),
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'story.slotInput' }],
  });
});

it('reorders evidence steps without moving reads or replacing source inputs', () => {
  const [flow] = authored(`${purchase}
const f = Story("购买",{context:c,provenance:"simulation"})
const input = Input(f,"previous",order)
Create(f,order,{id:"later",actor:buyer,activity:"续签",basedOn:[input]})
Read(f,order,{id:"lookup",actor:buyer,activity:"核对",scope:"own",target:input})
Create(f,order,{id:"first",actor:buyer,activity:"首签"})
Reorder(f,[f.first,f.later])
Change(f,{label:"两笔购买"})
ChangeStep(Step(FindStory("两笔购买"),"later"),{activity:"再次签约"})`);
  expect(flow).toMatchObject({
    title: '两笔购买',
    scenes: [
      {
        steps: [
          { id: 'first', sequence: 1 },
          { id: 'lookup', targetRef: 'input.previous' },
          {
            id: 'later',
            sequence: 2,
            activity: '再次签约',
            basedOn: ['input.previous'],
          },
        ],
      },
    ],
  });
});

it('preserves resource instance lineage and typed facts when revising domain writes', () => {
  const stories = authored(`${catalog}
const manage = Story("编辑专栏",{context:d,root:column})
const first = Create(manage,column,{id:"first",actor:editor,activity:"新建",values:{title:"草稿"}})
ChangeStep(first,{values:{title:"专栏"}})
Update(manage,column,{id:"second",actor:editor,activity:"修改",target:first,values:{title:"修订"}})
Update(manage,column,{mode:"full",id:"third",actor:editor,activity:"替换",target:manage.second,values:{title:"定稿"}})
Delete(manage,column,{id:"last",actor:editor,activity:"删除",target:"third",deniedActors:[reader]})`);
  expect(stories).toMatchObject([
    {
      type: 'story',
      scenes: [
        {
          steps: [
            { operation: { action: 'create' }, values: { title: '专栏' } },
            {
              operation: { action: 'update', mode: 'partial' },
              targetRef: 'first',
            },
            {
              operation: { action: 'update', mode: 'full' },
              targetRef: 'second',
            },
            {
              operation: { action: 'delete' },
              targetRef: 'third',
              deniedActorRefs: [expect.any(String)],
            },
          ],
        },
      ],
    },
  ]);
});

it.each([
  ['Story("故事",{provenance:"record"})', 'story.provenance'],
  ['Story("履约",{context:d,root:reader})', 'type.entity'],
  ['Story("履约",{context:d,provenance:"record"})', 'story.provenance'],
  ['Story("履约",{context:d,rootStory:b})', 'story.composition'],
  ['Story("装配",{rootStory:reader})', 'type.story'],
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
    'Call(b,view,{id:"bad",bindings:{column:"future#details"}})',
    'story.binding',
  ],
  [
    'Call(b,view,{id:"bad",bindings:{column:"previous#catalog"}})',
    'story.binding',
  ],
  ['Call(b,view,{id:"bad",bindings:{column:"input.other"}})', 'story.binding'],
  ['Call(b,view,{id:"bad"})', 'story.binding'],
])('rejects invalid authorization or binding: %s', (statement, code) => {
  expect(
    compile(`${browse}
const other = Resource("文章",{domain:d})
const b = Story("小林订阅",{provenance:"simulation",inputs:{item:column,other:other}})
Call(b,view,{id:"previous",bindings:{column:"input.item"}})
${statement}`),
  ).toMatchObject({ status: 'invalid', diagnostics: [{ code }] });
});

const membership = `${purchase}
const calculator = Role(c,"有效期计算器",{kind:"domain",capabilities:{estimate:{outputs:{days:Integer()}}}})
const gateway = Role(c,"支付网关",{kind:"third_party"})
const receipt = Confirmation(bill,"付款确认",{responsible:buyer,callbacks:[gateway]})
const flow = Story("付款",{context:c,provenance:"simulation"})`;

it.each([
  ['Resource("会员资格",{domain:d,roles:[calculator]})', 'type.entity'],
  ['Resource("会员资格",{domain:d,roles:[buyer]})', 'role.foreign'],
  [
    'Resource("会员资格",{domain:d,fields:{days:CapabilityOutput(calculator,"estimate","days")}})',
    'type.field',
  ],
  ['Assign(reader,buyer)', 'relationship.endpoint'],
  [
    'Create(grant,column,{id:"grant",actor:calculator,activity:"开通"})',
    'type.entity',
  ],
  [
    'Create(grant,column,{id:"grant",actor:editor,activity:"开通",deniedActors:[calculator]})',
    'story.deniedActors',
  ],
  [
    'Read(grant,column,{cardinality:"many",id:"all",actor:reader,activity:"浏览",scope:"own",deniedActors:[gateway]})',
    'story.deniedActors',
  ],
  [
    'Create(flow,receipt,{id:"paid",actor:calculator,activity:"确认"})',
    'story.reference',
  ],
  [
    'Create(flow,bill,{id:"charge",actor:seller,activity:"出账",deniedActors:[gateway]})',
    'story.deniedActors',
  ],
  [
    'Create(flow,receipt,{id:"paid",actor:buyer,activity:"确认",deniedActors:[Role(c,"收据槽",{kind:"evidence"})]})',
    'story.deniedActors',
  ],
  [
    'const paid = Create(flow,receipt,{id:"paid",actor:buyer,activity:"确认"})\nChangeStep(paid,{deniedActors:[calculator]})',
    'story.deniedActors',
  ],
])(
  'rejects invalid role use in membership authoring: %s',
  (statement, code) => {
    expect(
      compile(`${membership}
const grant = Story("开通",{context:d,root:column})
${statement}`),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code }],
    });
  },
);

it('keeps an explicit confirmation callback available when editing denial lists', () => {
  const [story] = authored(`${membership}
const paid = Create(flow,receipt,{id:"paid",actor:buyer,activity:"确认"})
ChangeStep(paid,{deniedActors:[gateway]})
const transfer = Confirmation(bill,"代付回执",{responsible:buyer,callbacks:[gateway]})
Create(flow,transfer,{id:"callback",actor:gateway,activity:"回调"})`);
  const [paid, callback] = story.scenes[0].steps;
  if (paid.kind !== 'operation' || callback.kind !== 'operation')
    throw Error('Expected operations');
  expect(paid.deniedActorRefs).toEqual([callback.actorRef]);
});

it('uses an authorized handle to disambiguate same-titled stories without widening scope', () => {
  const story: Story = {
    type: 'story',
    id: 'business.a',
    title: '选购',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      {
        id: 'choose',
        title: '选择',
        steps: [{ kind: 'narrative', id: 'choose', text: '选择专栏。' }],
      },
    ],
  };
  const model = createEmptyDomainModel();
  applyStoryCatalog(model, [story, { ...story, id: 'business.b' }]);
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
  expect(compile('FindStory("选购")', model)).toMatchObject({
    status: 'needs_facts',
  });
  expect(authored(edit, model, scope)).toMatchObject([
    {
      id: 'business.b',
      scenes: [{ id: 'choose', steps: [{ text: '小林选择专栏。' }] }],
    },
  ]);
  expect(compile(edit, model, { ...scope, contexts: [] })).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'scope.denied' }],
  });
});
