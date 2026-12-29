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

it('keeps queries between issues, binds inputs and edits the original issue through FindFulfillmentStory', () => {
  const stories = authored(`${purchase}
const f = FulfillmentStory("购买",{context:c,provenance:"simulation",inputs:{chosen:column}})
const signed = Perform(f,order,{id:"signed",actor:buyer,activity:"购买"})
const check = Read(f,order,{id:"check",actor:buyer,activity:"查看",scope:"own",target:signed})
const reopened = FindFulfillmentStory("购买")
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

it.each(['Story', 'FindStory', 'Journey', 'FindJourney'])(
  'rejects removed builtin %s before evaluating its arguments',
  (name) => {
    expect(compile(`${name}(NoSuchArgument())`)).toMatchObject({
      status: 'invalid',
      diagnostics: [
        { code: 'builtin.unknown', message: `未知内置操作 ${name}。` },
      ],
    });
  },
);

it('keeps assembly prerequisites, fork anchors and identical local step names distinct', () => {
  const result = compile(`${purchase}
const prior = FulfillmentStory("原单",{context:c,provenance:"simulation"})
Perform(prior,order,{id:"signed",actor:buyer,activity:"签约"})
const root = FulfillmentStory("续订",{context:c,provenance:"simulation"})
const copy = Use(root,prior,{as:"first",through:prior.signed})
Perform(root,order,{id:"signed",actor:buyer,activity:"续订",basedOn:[copy.signed]})
const branch = FulfillmentStory("逾期",{context:c,provenance:"simulation",fork:root.signed})
Perform(branch,bill,{id:"charge",actor:seller,activity:"追款",basedOn:[root.signed]})
AssembleBusinessStory("核对续订",root)
const assembly = FindAssembly("核对续订")
Use(assembly,prior,{at:"first",through:prior.signed,overrides:{label:"原件"}})
Variation(prior,root,{assembly:assembly})`);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  const [sources, assembly, variation] = result.plan.commands.slice(-3);
  if (sources.command.op !== 'author_sources') throw Error('Missing sources');
  const [prior, root, branch] = sources.command.sources;
  expect(root).toMatchObject({
    prerequisites: [{ storyId: prior.id, stepId: 'signed', alias: 'first' }],
    steps: [{ basedOn: ['first#signed'] }],
  });
  expect(branch).toMatchObject({
    kind: 'breach_branch',
    forkedFrom: { storyId: root.id, stepId: 'signed' },
    steps: [{ basedOn: [`${root.id}#signed`] }],
  });
  const firstLine = purchase.split('\n').length;
  expect(sources.stepOrigins).toMatchObject({
    [`${prior.id}#signed`]: { line: firstLine + 2 },
    [`${root.id}#signed`]: { line: firstLine + 5 },
  });
  if (assembly.command.op !== 'journey') throw Error('Missing assembly');
  expect(assembly.command.journey).toMatchObject({
    rootStoryId: root.id,
    prerequisiteBindings: [
      {
        targetRef: 'first',
        providerStoryId: prior.id,
        instanceOverrides: { label: '原件' },
      },
    ],
  });
  expect(variation.command).toMatchObject({
    op: 'spawn_variation',
    journeyId: assembly.command.journey.id,
  });
});

it('binds named source inputs to the actual receipt role, rejecting duplicate normalized names', () => {
  const program = `${purchase}
const receipt = Confirmation(bill,"付款回执",{issuer:buyer})
const audit = Context("复核",{kind:"contract"})
const slot = Role(audit,"回执依据",{kind:"evidence"})
Assign(receipt,slot)
const provider = FulfillmentStory("收款",{context:c,provenance:"simulation",inputs:{paymentRequest:bill}})
const proof = Perform(provider,receipt,{id:"proof",actor:buyer,activity:"确认",basedOn:["input.payment_request"]})
const root = FulfillmentStory("核款",{context:audit,provenance:"simulation"})
const request = Input(root,"request",bill)
const output = Perform(root,slot,{id:"audit",actor:seller,activity:"核对",basedOn:[request]})
const assembly = AssembleBusinessStory("核对收款",root)
Use(assembly,provider,{slot:output,through:proof,inputs:{paymentRequest:request}})`;
  const result = compile(program);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  expect(result.plan.commands.at(-1)?.command).toMatchObject({
    op: 'journey',
    journey: {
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

it('reorders issue slots without moving reads or replacing source inputs', () => {
  const [flow] = authored(`${purchase}
const f = FulfillmentStory("购买",{context:c,provenance:"simulation"})
const input = Input(f,"previous",order)
Perform(f,order,{id:"later",actor:buyer,activity:"续签",basedOn:[input]})
Read(f,order,{id:"lookup",actor:buyer,activity:"核对",scope:"own",target:input})
Perform(f,order,{id:"first",actor:buyer,activity:"首签"})
Reorder(f,[f.first,f.later])
Change(f,{label:"两笔购买"})
ChangeStep(Step(FindFulfillmentStory("两笔购买"),"later"),{activity:"再次签约"})`);
  expect(flow).toMatchObject({
    title: '两笔购买',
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
  });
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
    'FulfillmentStory("履约",{context:d,provenance:"record"})',
    'story.provenance',
  ],
  [
    'FulfillmentStory("履约",{context:d,provenance:"simulation"})',
    'story.context',
  ],
  ['AssembleBusinessStory("装配",b)', 'type.story'],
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

const membership = `${purchase}
const calculator = Role(c,"有效期计算器",{kind:"domain",capabilities:{estimate:{outputs:{days:Integer()}}}})
const gateway = Role(c,"支付网关",{kind:"third_party"})
const receipt = Confirmation(bill,"付款确认",{issuer:buyer,callbacks:[gateway]})
const flow = FulfillmentStory("付款",{context:c,provenance:"simulation"})`;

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
    'List(grant,column,{id:"all",actor:reader,activity:"浏览",scope:"own",deniedActors:[gateway]})',
    'story.deniedActors',
  ],
  [
    'Perform(flow,receipt,{id:"paid",actor:calculator,activity:"确认"})',
    'story.reference',
  ],
  [
    'Perform(flow,bill,{id:"charge",actor:seller,activity:"出账",deniedActors:[gateway]})',
    'story.deniedActors',
  ],
  [
    'Perform(flow,receipt,{id:"paid",actor:buyer,activity:"确认",deniedActors:[Role(c,"收据槽",{kind:"evidence"})]})',
    'story.deniedActors',
  ],
  [
    'const paid = Perform(flow,receipt,{id:"paid",actor:buyer,activity:"确认"})\nChangeStep(paid,{deniedActors:[calculator]})',
    'story.deniedActors',
  ],
])(
  'rejects invalid role use in membership authoring: %s',
  (statement, code) => {
    expect(
      compile(`${membership}
const grant = DomainStory("开通",{context:d,root:column})
${statement}`),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code }],
    });
  },
);

it('keeps an explicit confirmation callback available when editing denial lists', () => {
  const [story] = authored(`${membership}
const paid = Perform(flow,receipt,{id:"paid",actor:buyer,activity:"确认"})
ChangeStep(paid,{deniedActors:[gateway]})
const transfer = Confirmation(bill,"代付回执",{issuer:buyer,callbacks:[gateway]})
Perform(flow,transfer,{id:"callback",actor:gateway,activity:"回调"})`);
  if (story.type !== 'fulfillment_story') throw Error('Expected fulfillment');
  const [paid, callback] = story.steps;
  expect(paid.deniedActorRefs).toEqual([callback.actorRef]);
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
