import { issuanceFacts, queryPrograms } from '@evidence/model-core';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { startModelingHttp } from '@evidence/mcp/modeling';
import {
  createCatalogModel,
  createFinanceReplayFixture,
} from '@evidence/model-core/testing';
import * as io from '@evidence/model-io';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingReadGuideResponseSchema,
  type ModelingBase,
  type ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  workspaceFingerprint,
  saveWorkspace,
} from '../workspaces.js';
import {
  createModelingTask,
  openModelingWorkspace,
  type ModelingGrant,
} from './index.js';
import {
  missingSigningClock,
  recordedCourse,
} from '../../tests/modeling/recordedCourse.js';
import { withToolActivity } from './workbenchActivity.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
const seed = `const domain = Context("课程业务", {kind:"domain"})
Party("溪桥课堂", {domain:domain})
Product("系统设计入门", {domain:domain})`;
const assignments = `const domain = FindContext("课程业务")
const author = Person("陈老师", {domain:domain})
const writing = Context("课程创作", {kind:"pre_contract"})
const first = Role(writing, "约稿方", {kind:"party"})
Role(writing, "试写作者", {kind:"party"})
Assign(FindParty("溪桥课堂"), first)
Assign(author, FindRole(writing,"试写作者"))`;
const rename = 'Change(FindParty("溪桥课堂"),{label:"溪桥学院"})';
type Host = Awaited<ReturnType<typeof openModelingWorkspace>>;
const request = (base: ModelingBase, program: string, intent = 'apply') => ({
  base,
  program,
  intent,
  description: '不可信描述',
  operationId: randomUUID(),
});
async function execute(host: Host, args: unknown, signal?: AbortSignal) {
  return ModelingExecuteResponseSchema.parse(
    await host.port.call('execute', args, signal),
  );
}
async function state(host: Host) {
  const result = ModelingGetStateResponseSchema.parse(
    await host.port.call('get_state', {}),
  );
  if (result.status !== 'ok') throw Error(result.status);
  return result;
}
async function inspect(host: Host, query: unknown) {
  const result = ModelingInspectResponseSchema.parse(
    await host.port.call('inspect', query),
  );
  if (result.status !== 'ok') throw Error(result.status);
  return result.data;
}
const lookup = (host: Host, id: string) =>
  inspect(host, { view: 'operation', ref: { kind: 'operation', id } });
function approve(host: Host) {
  return { ...host.proposal()!, approver: 'user', approved: true };
}
async function setup(fixture: boolean | DomainModelDocument = false) {
  const root = await mkdtemp(join(tmpdir(), 'eml-m2-'));
  roots.push(root);
  const document =
    typeof fixture !== 'boolean'
      ? fixture
      : fixture
        ? (
            await readWorkspaceSnapshot(
              resolve(
                import.meta.dirname,
                '../../../evidence-model-core/tests/fixtures/acceptance/procurement',
              ),
            )
          ).document
        : createEmptyDomainModel({ name: '专栏' });
  await createWorkspace(root, document);
  let time = Date.now();
  const grant: ModelingGrant = {
    subject: 'editor',
    task: 'task',
    client: 'first',
    approver: 'user',
    mode: 'W',
    contexts: 'all',
    createContexts: true,
    expires: time + 48 * 60 * 60_000,
  };
  const open = (access = grant) =>
    openModelingWorkspace(
      root,
      () => access,
      () => time,
    );
  const host = await open();
  return {
    root,
    host,
    open,
    grant,
    advance: (ms: number) => {
      time += ms;
    },
    base: (await state(host)).base,
  };
}
async function seeded() {
  const setupResult = await setup();
  const result = await execute(
    setupResult.host,
    request(setupResult.base, seed),
  );
  if (result.status === 'needs_approval') {
    const committed = await setupResult.host.decide(approve(setupResult.host));
    if (committed.status !== 'committed')
      throw Error(JSON.stringify(committed));
  } else if (result.status !== 'committed') throw Error(JSON.stringify(result));
  const host = await setupResult.open();
  return { ...setupResult, host, base: (await state(host)).base };
}

it('keeps a narrative draft unverified and continues the same scene from a fresh authorized reference', async () => {
  const { root, host, open, grant, base } = await setup();
  const program = `const b = Story("小林选课",{provenance:"simulation"})
Narrate(b,{id:"browse",text:"小林浏览专栏。"})
Narrate(b,{id:"think",text:"小林考虑是否购买。"})`;
  const args = { ...request(base, program), requireRehearsal: true };
  expect(
    await execute(await open({ ...grant, mode: 'R' }), args),
  ).toMatchObject({ status: 'denied' });
  expect(await execute(host, request(base, program, 'preview'))).toMatchObject({
    status: 'previewed',
    committed: false,
  });
  expect((await state(host)).base).toEqual(base);
  const saved = await execute(host, args);
  if (saved.status !== 'committed') throw Error(JSON.stringify(saved));
  expect(saved.checks).toContainEqual({
    code: 'rehearsal.replay',
    passed: false,
    message: 'no_steps',
  });
  const next = await open();
  expect(await lookup(next, args.operationId)).toMatchObject({
    view: 'operation',
    receipt: {
      status: 'committed',
      operationId: args.operationId,
      base: saved.base,
      checkpoint: saved.checkpoint,
    },
  });
  const found = await inspect(next, { view: 'search', query: '小林选课' });
  if (found.view !== 'search') throw Error('Missing story');
  const opening = (await readWorkspaceSnapshot(root)).document.stories[0]!;
  const selected = (await next.focus({ flowId: opening.id }))!;
  expect(selected.ref).toEqual(found.items[0]!.ref);
  const narrative = await inspect(next, { view: 'sources', ref: selected.ref });
  expect(narrative).toMatchObject({
    items: [
      {
        ref: selected.ref,
        field: 'scenes.browse.text',
        value: '小林浏览专栏。',
      },
      {
        ref: selected.ref,
        field: 'scenes.think.text',
        value: '小林考虑是否购买。',
      },
    ],
  });
  expect(await next.locate(selected.ref, selected.base)).toMatchObject({
    kind: 'flow',
    flowId: opening.id,
  });
  const ref = found.items[0]!.ref;
  expect(
    await inspect(next, { view: 'detail', ref, fields: ['scene'] }),
  ).toMatchObject({
    items: [
      { value: { id: 'browse', text: '小林浏览专栏。' } },
      { value: { id: 'think', kind: 'narrative' } },
    ],
  });
  expect(
    await next.port.call('rehearse', { mode: 'replay', base: saved.base, ref }),
  ).toMatchObject({ passed: false, gaps: [{ code: 'no_steps' }] });
  const update = `const d = Context("溪桥课堂",{kind:"domain"})
const reader = Role(d,"读者",{kind:"party"})
const column = Resource("专栏",{domain:d,access:[{operation:"list",scope:"public"}]})
const view = Story("浏览专栏",{context:d,root:column})
Read(view,column,{cardinality:"many",id:"catalog",actor:reader,activity:"浏览专栏",scope:"public"})
Call(Ref("${ref.id}"),view,{id:"browse"})`;
  const restricted = await open({ ...grant, contexts: [] });
  expect(
    await execute(
      restricted,
      request(
        saved.base,
        'Narrate(FindStory("小林选课"),{id:"extra",text:"补充。"})',
      ),
    ),
  ).toMatchObject({ committed: false });
  const result = await execute(next, {
    ...request(saved.base, update),
    requireRehearsal: true,
  });
  if (result.status !== 'committed') throw Error(JSON.stringify(result));
  const { document } = await readWorkspaceSnapshot(root);
  const continued = document.stories.find(({ id }) => id === opening.id)!;
  const catalog = document.stories.find(({ title }) => title === '浏览专栏')!;
  expect(continued.scenes.flatMap(({ steps }) => steps)).toMatchObject([
    { id: 'browse', kind: 'reference', storyRef: catalog.id },
    { id: 'think', kind: 'narrative', text: '小林考虑是否购买。' },
  ]);
  expect(issuanceFacts(document)).toEqual([]);
  expect(queryPrograms(document)).toMatchObject([
    { steps: [{ scope: 'public' }] },
  ]);
  expect(document.entities.some((e) => e.category === 'evidence')).toBe(false);
  const updated = await open();
  const matches = await inspect(updated, { view: 'search', query: '浏览专栏' });
  if (matches.view !== 'search') throw Error('Missing story catalog');
  const browse = matches.items.find((item) => item.title === '浏览专栏')!;
  expect(
    await inspect(updated, {
      view: 'detail',
      ref: browse.ref,
      fields: ['operation'],
    }),
  ).toMatchObject({
    items: [
      {
        value: {
          id: 'catalog',
          operation: { action: 'read', cardinality: 'many' },
          scope: 'public',
        },
      },
    ],
  });
});

it('continues a simulated grant and saves an independent comparison without inventing a reader', async () => {
  const { root, host, base } = await setup();
  const save = async (base: ModelingBase, program: string) => {
    const result = await execute(host, {
      ...request(base, program),
      requireRehearsal: true,
    });
    const saved =
      result.status === 'needs_approval'
        ? await host.decide(approve(host))
        : result;
    if (saved.status !== 'committed') throw Error(JSON.stringify(saved));
    return saved;
  };
  const first = await save(
    base,
    `const d = Context("内容",{kind:"domain"})
const editor = Role(d,"作者",{kind:"party"})
const admin = Role(d,"管理员",{kind:"party"})
const column = Resource("专栏",{domain:d,roles:[editor],fields:{title:Text()}})
const right = Resource("整栏阅读权益",{domain:d,roles:[admin],fields:{reader:{type:Text(),label:"读者标识"},column:Text()}})
const publish = Story("发布专栏",{context:d,root:column})
Create(publish,column,{id:"published",actor:editor,activity:"发布专栏",values:{title:"系统设计入门"}})
const enable = Story("开通权益",{context:d,root:right,inputs:{column:column}})
Create(enable,right,{id:"enabled",actor:admin,activity:"开通权益",uses:{column:"input.column"}})
const b = Story("小林订阅",{provenance:"simulation",inputs:{chosen:column}})
Narrate(b,{id:"publish",text:"作者准备内容。"})
Call(b,enable,{id:"grant",bindings:{column:"input.chosen"}})`,
  );
  expect(first.checks).toContainEqual({
    code: 'rehearsal.replay',
    passed: false,
    message: 'input_missing',
  });
  const scenes = `Call(b,FindStory("发布专栏"),{id:"publish"})
Call(b,FindStory("开通权益"),{id:"grant",bindings:{column:"publish#published"}})`;
  const update = `const b = FindStory("小林订阅")\n${scenes}`;
  const moved = await save(
    first.base,
    `${update}
Call(b,FindStory("开通权益"),{id:"again",bindings:{column:"input.chosen"}})`,
  );
  expect(moved.checks).toContainEqual({
    code: 'rehearsal.replay',
    passed: false,
    message: 'input_missing',
  });
  const revised = await save(
    moved.base,
    `const b = FindStory("小林订阅")
Call(b,FindStory("开通权益"),{id:"again",bindings:{column:"publish#published"}})`,
  );
  const incomplete = {
    code: 'rehearsal.replay',
    passed: false,
    message: 'domain_input_missing',
  };
  expect(revised.checks).toContainEqual(incomplete);
  const beforeCopy = (await readWorkspaceSnapshot(root)).document.stories;
  const original = beforeCopy.find((story) => story.title === '小林订阅')!;
  expect(original.inputs).toEqual({});
  const comparison = `const b = Story("小林对照",{provenance:"simulation"})\n${scenes}`;
  const preview = await execute(
    host,
    request(revised.base, comparison, 'preview'),
  );
  expect(preview).toMatchObject({
    status: 'previewed',
    rehearsals: expect.arrayContaining([
      expect.objectContaining({
        title: '小林对照',
        passed: false,
        compiledCount: 1,
        totalCount: 2,
        gaps: [
          {
            code: 'domain_input_missing',
            stepId: 'enabled',
            instanceId: expect.stringMatching(/\/grant#enabled$/),
            introduced: true,
            message: expect.stringMatching(/整栏阅读权益.*读者标识.*reader/),
          },
        ],
      }),
    ]),
  });
  const copy = await save(revised.base, comparison);
  expect(copy.checks).toContainEqual(incomplete);
  const stories = (await readWorkspaceSnapshot(root)).document.stories;
  const comparisonStory = stories.find((story) => story.title === '小林对照');
  expect(comparisonStory).toBeDefined();
  expect(stories.filter((story) => story !== comparisonStory)).toEqual(
    beforeCopy,
  );
  const complete = await save(
    copy.base,
    `ChangeStep(Step(FindStory("开通权益"),"enabled"),{values:{reader:"lin"}})`,
  );
  expect(complete.checks.every((check) => check.passed)).toBe(true);
  const regress = `const d = FindContext("内容")
const admin = FindRole(d,"管理员")
const benefit = Resource("赠阅",{domain:d,roles:[admin],fields:{reader:Text()}})
const give = Story("赠阅专栏",{context:d,root:benefit,inputs:{prior:benefit}})
Create(give,benefit,{id:"gift",actor:admin,activity:"赠阅专栏"})
const initial = Story("创建赠阅",{context:d,root:benefit})
Create(initial,benefit,{id:"first",actor:admin,activity:"创建赠阅",values:{reader:"lin"}})
const b = FindStory("小林订阅")
Call(b,initial,{id:"initial"})
Call(b,give,{id:"gift",bindings:{prior:"initial#first"}})`;
  expect(
    await execute(host, {
      ...request(complete.base, regress),
      requireRehearsal: true,
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'rehearsal.domain_input_missing' }),
    ]),
  });
  expect((await state(host)).base).toEqual(complete.base);
});
it('rechecks entitlement on the observed grant for a non-writer at preview, save and replay', async () => {
  const { root, grant, base, host } = await setup();
  const program = `const d = Context("发布",{kind:"domain"})
const writer = Role(d,"编辑",{kind:"party"})
const operator = Role(d,"管理员",{kind:"party"})
const reader = Role(d,"读者",{kind:"party"})
const right = Resource("阅读权益",{domain:d,roles:[operator],fields:{status:Text()}})
const text = Resource("正文",{domain:d,access:[{operation:"create",scope:"global",roles:[writer]},{operation:"read",scope:"authorized",roles:[reader],entitlement:right,condition:"entitlement.status == '有效'"}],fields:{title:Text()}})
const publish = Story("发布正文",{context:d,root:text})
Create(publish,text,{id:"post",actor:writer,activity:"发布正文",values:{title:"设计"}})
const enable = Story("开通权益",{context:d,root:right})
Create(enable,right,{id:"grant",actor:operator,activity:"开通权益",values:{status:"有效"}})
const read = Story("打开正文",{context:d,root:text,inputs:{article:text,access:right}})
Read(read,text,{id:"full",actor:reader,activity:"阅读正文",scope:"authorized",target:"input.article",entitlement:"input.access"})
const business = Story("获准访问",{provenance:"simulation"})
Call(business,publish,{id:"publish"})
Call(business,enable,{id:"enable"})
Call(business,read,{id:"read",bindings:{article:"publish#post",access:"enable#grant"}})`;
  const apply = () => ({ ...request(base, program), requireRehearsal: true });
  expect(await execute(host, apply())).toMatchObject({
    status: 'invalid',
    committed: false,
  });
  expect((await state(host)).base).toEqual(base);
  let active = true;
  const trusted = await openModelingWorkspace(root, () => grant, Date.now, {
    authorizeEntitlement: ({ entitlement, target }) =>
      active &&
      entitlement.data?.status === '有效' &&
      target.data?.title === '设计',
  });
  const saved = await execute(trusted, apply());
  if (saved.status !== 'committed') throw Error(JSON.stringify(saved));
  expect(saved.checks).toContainEqual({
    code: 'rehearsal.replay',
    passed: true,
  });
  expect(saved.checks.every((check) => check.passed)).toBe(true);
  const found = await inspect(trusted, { view: 'search', query: '获准访问' });
  if (found.view !== 'search') throw Error('Missing saved story');
  const sources = await inspect(trusted, {
    view: 'sources',
    ref: found.items[0]!.ref,
    fields: ['targetRef', 'entitlementRef', 'bindings'],
  });
  if (sources.view !== 'sources') throw Error('Missing story sources');
  expect(sources.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'bindings',
        value: { article: 'publish#post', access: 'enable#grant' },
      }),
      expect.objectContaining({ field: 'targetRef', value: 'input.article' }),
      expect.objectContaining({
        field: 'entitlementRef',
        value: 'input.access',
      }),
    ]),
  );
  const replay = () =>
    trusted.port.call('rehearse', {
      mode: 'replay',
      base: saved.base,
      ref: found.items[0]!.ref,
    });
  expect(await replay()).toMatchObject({
    passed: true,
    compiledCount: 3,
    data: {
      steps: [
        {},
        {},
        {
          read: {
            role: '读者',
            resource: '正文',
            target: expect.any(String),
            entitlement: expect.any(String),
            result: { kind: 'allowed' },
          },
        },
      ],
    },
  });
  active = false;
  expect(await replay()).toMatchObject({
    passed: false,
    gaps: [{ code: 'role.forbidden' }],
  });
  await trusted.close();
});

it('repairs a missing role atomically, deduplicates one operation and undoes both assignments in one checkpoint', async () => {
  const { root, host, base, grant, open } = await seeded();
  const before = await workspaceFingerprint(root);
  const invalid = await execute(
    host,
    request(
      base,
      assignments.replace('writing,"试写作者"', 'writing,"失踪作者"'),
    ),
  );
  if (invalid.status !== 'invalid') throw Error(JSON.stringify(invalid));
  expect(invalid.diagnostics[0]).toMatchObject({
    code: 'role.notFound',
    line: 7,
    guide: 'diagnostics/references',
  });
  const patch = {
    base,
    editId: invalid.editId,
    editVersion: invalid.editVersion,
    description: '修补作者角色',
    intent: 'apply',
    edits: [{ find: '失踪作者', replace: '试写作者' }],
    operationId: randomUUID(),
  };
  expect(
    await execute(host, {
      ...patch,
      operationId: randomUUID(),
      edits: [...patch.edits, { find: '试写作者', replace: '作者' }],
    }),
  ).toMatchObject({
    status: 'invalid',
    editVersion: 1,
    diagnostics: [{ matches: 2, guide: 'diagnostics/repair' }],
  });
  expect(await workspaceFingerprint(root)).toBe(before);
  expect((await state(host)).base).toEqual(base);
  const [a, b] = await Promise.all([
    execute(host, patch),
    execute(host, patch),
  ]);
  expect(b).toEqual(a);
  const applied =
    a.status === 'needs_approval' ? await host.decide(approve(host)) : a;
  if (applied.status !== 'committed') throw Error(JSON.stringify(applied));
  expect(applied.base.revision).toBe(base.revision + 1);
  expect(
    (await readWorkspaceSnapshot(root)).document.relationships.filter(
      (r) => r.kind === 'plays_role',
    ),
  ).toHaveLength(2);
  expect(await execute(host, patch)).toEqual(applied);
  expect(
    await execute(host, { ...patch, description: '换内容' }),
  ).toMatchObject({ status: 'denied' });
  const reopened = await open();
  expect(await execute(reopened, patch)).toEqual(applied);
  expect(await lookup(reopened, patch.operationId)).toEqual({
    view: 'operation',
    receipt: applied,
  });
  const other = await open({ ...grant, subject: 'other' });
  expect(await execute(other, patch)).toMatchObject({ status: 'denied' });
  expect(await lookup(other, patch.operationId)).toMatchObject({
    receipt: { status: 'denied' },
  });
  const read = await open({ ...grant, mode: 'R' });
  expect(await execute(read, patch)).toMatchObject({
    status: 'denied',
    committed: false,
  });
  const undo = await host.undo(applied.checkpoint, applied.base);
  expect(undo).toMatchObject({
    status: 'committed',
    base: { revision: base.revision + 2, digest: base.digest },
  });
  expect(await workspaceFingerprint(root)).toBe(before);
  expect((await readWorkspaceSnapshot(root)).document.relationships).toEqual(
    [],
  );
  expect(await host.undo(applied.checkpoint, applied.base)).toMatchObject({
    status: 'stale',
  });
  expect(await execute(host, patch)).toEqual(applied);
  expect(
    await host.port.call('inspect', {
      view: 'detail',
      ref: applied.changes[0],
    }),
  ).toMatchObject({ status: 'stale' });
  expect(await workspaceFingerprint(root)).toBe(before);
  const evidence = await readFile(
    join(io.workspacePaths(root).cache, 'modeling-operations.json'),
    'utf8',
  );
  for (const secret of [
    '失踪作者',
    '修补作者角色',
    '溪桥课堂',
    patch.editId,
    'FindRole',
    'editor',
  ])
    expect(evidence).not.toContain(secret);
});

it('does not publish a failed third command, preview, business question or no-op', async () => {
  const { root, host, base } = await seeded();
  const before = await workspaceFingerprint(root);
  const source =
    'const c = FindContext("课程业务")\nParty("A",{domain:c})\nParty("B",{domain:c})\nContext("未完成",{kind:"contract"})';
  expect(await execute(host, request(base, source))).toMatchObject({
    status: 'invalid',
    diagnostics: [{ line: 4 }],
  });
  expect(await execute(host, request(base, rename, 'preview'))).toMatchObject({
    status: 'previewed',
    requiredApprovals: [],
    diff: [
      expect.objectContaining({
        field: 'label',
        before: '溪桥课堂',
        after: '溪桥学院',
      }),
    ],
  });
  expect(host.proposal()).toBeUndefined();
  expect(
    await execute(host, request(base, 'FindParty("溪桥课堂")')),
  ).toMatchObject({ status: 'unchanged', base });
  const clarify = `${assignments}\nRepresent(author,FindParty("溪桥课堂"),first)`;
  const facts = await execute(host, request(base, clarify));
  expect(facts).toMatchObject({ status: 'needs_facts' });
  expect(await execute(host, request(base, clarify))).toMatchObject({
    status: 'needs_facts',
  });
  expect((await state(host)).base).toEqual(base);
  expect(await workspaceFingerprint(root)).toBe(before);
});

it.each(['preview', 'expired'] as const)(
  'retires the repair target after a %s candidate without saving',
  async (ending) => {
    const { host, base, root, grant, advance } = await seeded();
    grant.approveEach = true;
    const before = await workspaceFingerprint(root);
    const original = await execute(
      host,
      request(base, rename.replace('溪桥课堂', '甲')),
    );
    if (original.status !== 'invalid') throw Error(original.status);
    const repair = (draft: typeof original, find: string, replace: string) =>
      execute(host, {
        base,
        intent: ending === 'preview' ? 'preview' : 'apply',
        description: '修正平台名称',
        operationId: randomUUID(),
        editId: draft.editId,
        editVersion: draft.editVersion,
        edits: [{ find, replace }],
      });
    const first = await repair(original, '甲', '乙');
    if (first.status !== 'invalid') throw Error(first.status);
    const candidate = await repair(first, '乙', '溪桥课堂');
    if (ending === 'expired') {
      expect(candidate).toMatchObject({ status: 'needs_approval' });
      advance(30 * 60_000);
      expect(await lookup(host, candidate.operationId)).toMatchObject({
        receipt: { status: 'denied', reason: 'proposal.expired' },
      });
    } else {
      expect(candidate).toMatchObject({ status: 'previewed' });
    }
    expect(host.repairTarget(base)).toBeUndefined();
    expect(await repair(first, '乙', '溪桥课堂')).toMatchObject({
      status: 'stale',
    });
    expect(await execute(host, request(base, rename))).toMatchObject({
      status: 'needs_approval',
    });
    expect(await workspaceFingerprint(root)).toBe(before);
  },
);

it('accepts successive repairs on new diagnostics, but stops a cycle on an unchanged baseline', async () => {
  const { host, base, root, open } = await seeded();
  const before = await workspaceFingerprint(root);
  type Invalid = Extract<ModelingExecuteResponse, { status: 'invalid' }>;
  const edit = (owner: Host, draft: Invalid, find: string, replace: string) =>
    execute(owner, {
      base,
      intent: 'preview',
      operationId: randomUUID(),
      description: '修正平台名称',
      editId: draft.editId,
      editVersion: draft.editVersion,
      edits: [{ find, replace }],
    });
  const program = rename.replace('溪桥课堂', '甲');
  let draft = await execute(host, request(base, program));
  let prior = '甲';
  for (const next of ['乙', '丙', '丁', '溪桥课堂']) {
    if (draft.status !== 'invalid') throw Error(draft.status);
    expect(draft.repairBlocked).toBeUndefined();
    draft = await edit(host, draft, prior, next);
    prior = next;
  }
  expect(draft).toMatchObject({ status: 'previewed', committed: false });

  const other = await open();
  const first = await execute(other, request(base, program));
  if (first.status !== 'invalid') throw Error(first.status);
  const second = await edit(other, first, '甲', '乙');
  if (second.status !== 'invalid') throw Error(second.status);
  expect(second.repairBlocked).toBeUndefined();
  const stalled = await edit(other, second, '乙', '甲');
  expect(stalled).toMatchObject({ status: 'invalid', repairBlocked: true });
  if (stalled.status !== 'invalid') throw Error(stalled.status);
  expect(await edit(other, stalled, '甲', '溪桥课堂')).toMatchObject({
    status: 'denied',
  });
  other.supplementDraft(base, 'user-name-confirmation', '平台是溪桥课堂。');
  expect(await edit(other, stalled, '甲', '溪桥课堂')).toMatchObject({
    status: 'previewed',
  });
  expect(await workspaceFingerprint(root)).toBe(before);
});

it('reads independent guide pages without changing the model or disturbing the active draft', async () => {
  const { host, base, root, grant, open } = await seeded();
  const before = await workspaceFingerprint(root);
  const draft = await execute(
    host,
    request(base, rename.replace('溪桥课堂', '甲')),
  );
  if (draft.status !== 'invalid') throw Error(draft.status);
  const reader = await open({
    ...grant,
    client: 'guide-reader',
    mode: 'R',
    contexts: [],
  });
  const activity = vi.fn();
  const path = { path: 'diagnostics/references' };
  const [index, page] = await Promise.all([
    reader.port.call('read_guide', {}),
    withToolActivity(
      activity,
      'read_guide',
      path,
      'guide-call',
      undefined,
      async () =>
        ModelingReadGuideResponseSchema.parse(
          await host.port.call('read_guide', path),
        ),
    ),
  ]);
  expect(index).toMatchObject({
    status: 'ok',
    base,
    data: { path: 'index', kind: 'index', related: expect.any(Array) },
  });
  expect(page).toMatchObject({
    status: 'ok',
    base,
    data: {
      path: 'diagnostics/references',
      kind: 'diagnostic',
      title: expect.any(String),
      text: expect.any(String),
    },
  });
  if (page.status !== 'ok') throw Error('Expected an authorized guide page');
  expect(activity).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      status: 'started',
      label: `查阅${page.data.title}`,
    }),
  );
  await expect(
    reader.port.call('read_guide', { path: 'not/a/guide' }),
  ).resolves.toMatchObject({
    status: 'invalid_arguments',
    reason: 'guide.not_found',
    next: { path: expect.any(String) },
  });
  for (const args of [
    { topics: ['roles'] },
    { path: 'index', cursor: 'old' },
  ]) {
    await expect(reader.port.call('read_guide', args)).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
  }
  expect(host.repairTarget(base)).toMatchObject({
    editId: draft.editId,
    editVersion: draft.editVersion,
  });
  expect(reader.repairTarget(base)).toBeUndefined();
  expect((await state(host)).base).toEqual(base);
  expect(await workspaceFingerprint(root)).toBe(before);
});

it('checks current authorization even for a read-only port and revokes an expired binding', async () => {
  const { host, grant, advance } = await setup();
  expect(host.port.isAuthorized()).toBe(true);
  grant.mode = 'R';
  expect(host.port.isAuthorized()).toBe(true);
  expect((await state(host)).data.mode).toBe('R');
  advance(48 * 60 * 60_000);
  expect(host.port.isAuthorized()).toBe(false);
  await expect(host.port.call('read_guide', {})).rejects.toThrow(
    'grant.invalid',
  );
  grant.expires += 60_000;
  expect(host.port.isAuthorized()).toBe(false);
});

it.each(['contexts', 'targets'] as const)(
  'blocks subsequent provider requests after changing grant %s without changing mode',
  async (scope) => {
    const { host, root, grant } = await seeded();
    const target = (await readWorkspaceSnapshot(root)).document.entities.find(
      ({ label }) => label === '溪桥课堂',
    )!;
    grant.mode = 'A';
    grant.targets = [{ id: target.id, fields: ['label'] }];
    const task = createModelingTask({
      port: host.port,
      taskId: grant.task,
      pi: {
        async run(turn) {
          const generation = {
            attempt: 1,
            modelId: 'test',
            provider: 'test',
            tools: turn.tools.map(({ name }) => name),
            input: {
              instructions: 0,
              tools: 0,
              user: 0,
              state: 0,
              generation: 0,
              model: 0,
              guide: 0,
            },
            contextWindow: 16_384,
            minOutput: 512,
            maxOutput: 4096,
          };
          expect(turn.beforeGeneration(generation)).toBe(generation.maxOutput);
          const response = await turn.call(
            'inspect',
            { view: 'search', query: '溪桥课堂' },
            'lookup',
            turn.signal,
          );
          expect(response).toMatchObject({
            status: 'ok',
            data: {
              items:
                turn.turnId === 'after-scope-change' && scope === 'contexts'
                  ? []
                  : [expect.objectContaining({ title: '溪桥课堂' })],
            },
          });
          if (turn.turnId === 'after-scope-change') {
            return {
              stopReason: 'end_turn',
              text: JSON.stringify({
                answer: '请提供下一项核对内容。',
                citations: [],
                unresolved: ['尚未提供具体核对事项。'],
              }),
            };
          }
          if (scope === 'contexts') grant.contexts = [];
          else grant.targets = [];
          expect(host.port.isAuthorized()).toBe(true);
          // Both a continuation and a provider-overflow retry use this gate.
          expect(turn.beforeGeneration({ ...generation, attempt: 2 })).toBe(0);
          expect(turn.beforeGeneration({ ...generation, attempt: 3 })).toBe(0);
          return { stopReason: 'blocked' };
        },
        dispose: async () => undefined,
      },
    });
    expect(
      await task.run({
        turnId: 'scope-changes',
        text: '查看平台记录',
        discussionOnly: true,
      }),
    ).toMatchObject({ status: 'failed', reason: 'permission' });
    expect(
      await task.run({
        turnId: 'after-scope-change',
        text: '重新核对平台记录',
        discussionOnly: true,
      }),
    ).toMatchObject({ status: 'completed' });
  },
);

it('serializes racing approvals and refuses altered, expired, rejected and revoked grants', async () => {
  const { host, open, base, root, grant, advance } = await seeded();
  grant.approveEach = true;
  const other = await open({ ...grant, client: 'other' });
  const args = request(base, rename);
  expect(await execute(host, args)).toMatchObject({ status: 'needs_approval' });
  const first = approve(host);
  expect(
    await host.decide({ ...first, digest: 'something else' }),
  ).toMatchObject({ status: 'denied' });
  expect(
    await host.decide({ ...first, approver: 'somebody else' }),
  ).toMatchObject({ status: 'denied' });
  await execute(host, request(base, rename.replace('学院', '大学')));
  await expect(host.decide(first)).rejects.toThrow('proposal.unavailable');
  expect(
    await host.decide({ ...approve(host), approved: false }),
  ).toMatchObject({ status: 'denied' });
  await execute(host, request(base, rename));
  const expired = approve(host);
  advance(30 * 60_000);
  expect(await host.decide(expired)).toMatchObject({ status: 'denied' });
  await execute(host, request(base, rename));
  const revoked = approve(host);
  grant.mode = 'R';
  expect(await host.decide(revoked)).toMatchObject({ status: 'denied' });
  grant.mode = 'W';
  await execute(host, request(base, rename));
  await execute(other, request(base, rename.replace('学院', '大学')));
  const a = approve(host),
    b = approve(other);
  const [saved, again, stale] = await Promise.all([
    host.decide(a),
    host.decide(a),
    other.decide(b),
  ]);
  expect(saved).toMatchObject({ status: 'committed' });
  expect(again).toEqual(saved);
  expect(await host.decide(a)).toEqual(saved);
  expect(stale).toMatchObject({ status: 'stale' });
  expect(
    (await readWorkspaceSnapshot(root)).document.entities.map((e) => e.label),
  ).toContain('溪桥学院');
});

it('binds references and cursors to the authorized version, and restricts A by actual changed fields', async () => {
  const { root, host, open, base, grant } = await seeded();
  await expect(host.port.call('upsert_entities', {})).rejects.toThrow();
  await expect(
    host.port.call('execute', { ...request(base, seed), approved: true }),
  ).rejects.toThrow();
  const page = await inspect(host, { view: 'outline', depth: 2, limit: 1 });
  if (page.view !== 'outline') throw Error(page.view);
  expect(page.nextCursor).toBeTruthy();
  expect(
    await host.port.call('inspect', {
      view: 'outline',
      limit: 2,
      cursor: page.nextCursor,
    }),
  ).toMatchObject({ status: 'stale' });
  const results = await inspect(host, { view: 'search', query: '溪桥' });
  if (results.view !== 'search') throw Error(results.view);
  const ref = results.items[0].ref;
  expect(
    await inspect(host, { view: 'sources', ref, fields: ['label'] }),
  ).toMatchObject({ items: [{ field: 'label', value: '溪桥课堂' }] });
  const r = await open({ ...grant, client: 'r', mode: 'R', contexts: [] });
  expect(r.port.listTools().map((t) => t.name)).toEqual([
    'get_state',
    'read_guide',
    'inspect',
    'rehearse',
  ]);
  expect(await inspect(r, { view: 'search', query: '溪桥' })).toMatchObject({
    items: [],
  });
  expect(await r.port.call('inspect', { view: 'detail', ref })).toMatchObject({
    status: 'stale',
  });
  expect(await execute(host, request(base, `Ref("${ref.id}")`))).toMatchObject({
    status: 'unchanged',
  });
  const id = (await readWorkspaceSnapshot(root)).document.entities.find(
    (e) => e.label === '溪桥课堂',
  )!.id;
  grant.mode = 'A';
  expect(host.port.listTools().map((tool) => tool.name)).toEqual([
    'get_state',
    'read_guide',
    'inspect',
    'execute',
    'rehearse',
    'review',
  ]);
  grant.targets = [{ id, fields: ['notes'] }];
  expect(await execute(host, request(base, rename))).toMatchObject({
    status: 'denied',
  });
  grant.targets = [{ id, fields: ['label'] }];
  expect(await execute(host, request(base, rename))).toMatchObject({
    status: 'committed',
  });
  expect(
    await host.port.call('inspect', {
      view: 'outline',
      depth: 2,
      limit: 1,
      cursor: page.nextCursor,
    }),
  ).toMatchObject({ status: 'stale' });
});

it('gives priority to a manual edit while the proposal holds no writer lease', async () => {
  const { root, host, base, grant } = await seeded();
  grant.approveEach = true;
  await execute(host, request(base, rename));
  const decision = approve(host);
  const { document, sourceDigest } = await readWorkspaceSnapshot(root);
  document.manifest.name = '人工改名';
  await saveWorkspace(root, document, sourceDigest);
  expect(await host.decide(decision)).toMatchObject({ status: 'stale' });
  expect((await readWorkspaceSnapshot(root)).document.manifest.name).toBe(
    '人工改名',
  );
});

it('cancels before replacement but preserves a commit if cancellation crosses the marker', async () => {
  const { root, host, base } = await setup();
  const before = await workspaceFingerprint(root);
  const commit = io.commitModelDirectory;
  const abort = new AbortController();
  const spy = vi
    .spyOn(io, 'commitModelDirectory')
    .mockImplementationOnce((root, doc, options) =>
      commit(root, doc, {
        ...options,
        transaction: {
          ...options!.transaction!,
          beforePublish: () => {
            abort.abort();
            return options!.transaction!.beforePublish();
          },
        },
      }),
    );
  expect(await execute(host, request(base, seed), abort.signal)).toMatchObject({
    status: 'denied',
    committed: false,
  });
  expect((await state(host)).base).toEqual(base);
  expect(await workspaceFingerprint(root)).toBe(before);
  const late = new AbortController();
  spy.mockImplementationOnce(async (...args) => {
    const saved = await commit(...args);
    late.abort();
    return saved;
  });
  const saved = await execute(host, request(base, seed), late.signal);
  expect(saved).toMatchObject({ status: 'committed', committed: true });
  expect(await lookup(host, saved.operationId)).toMatchObject({
    receipt: saved,
  });
});

it.each(['execute', 'approval', 'undo'] as const)(
  'keeps the save but withholds story changes when scope narrows across %s publication',
  async (path) => {
    const { root, host, base, grant, open } = await setup(true);
    const { document } = await readWorkspaceSnapshot(root);
    const story = document.stories.find(({ id }) => id === 'payment')!;
    const args = request(
      base,
      `ChangeStep(Step(FindStory(${JSON.stringify(story.title)}), "requested"), {narration:"卖方提出付款申请。"})`,
    );
    const storyChanges = {
      stories: 1,
      operations: 1,
    };
    const original = path === 'undo' ? await execute(host, args) : undefined;
    if (path === 'approval') {
      grant.approveEach = true;
      expect(await execute(host, args)).toMatchObject({
        status: 'needs_approval',
      });
    }
    const decision = path === 'approval' ? approve(host) : undefined;
    let repeated: Promise<ModelingExecuteResponse> | undefined;
    const commit = io.commitModelDirectory;
    vi.spyOn(io, 'commitModelDirectory').mockImplementationOnce(
      async (...args) => {
        const saved = await commit(...args);
        grant.contexts = [story.contextRef!];
        if (decision) repeated = host.decide(decision);
        return saved;
      },
    );
    const saved =
      original?.status === 'committed'
        ? await host.undo(original.checkpoint, original.base)
        : decision
          ? await host.decide(decision)
          : await execute(host, args);
    expect(saved).toMatchObject({ status: 'committed', committed: true });
    expect(saved).not.toHaveProperty('storyChanges');
    if (decision) {
      expect(await repeated).toEqual(saved);
      expect(await host.decide(decision)).toEqual(saved);
    }
    const lookedUp = await lookup(host, saved.operationId);
    expect(lookedUp).toMatchObject({ receipt: { status: 'committed' } });
    expect(lookedUp).not.toHaveProperty('receipt.storyChanges');

    grant.contexts = 'all';
    expect(await lookup(host, saved.operationId)).toMatchObject({
      receipt: { status: 'committed', storyChanges },
    });
    const stored: { entries: { result: ModelingExecuteResponse }[] } =
      JSON.parse(
        await readFile(
          join(io.workspacePaths(root).cache, 'modeling-operations.json'),
          'utf8',
        ),
      );
    expect(
      stored.entries.find(
        ({ result }) => result.operationId === saved.operationId,
      )?.result,
    ).toEqual(saved);
    const reopened = await open();
    const recovered = await lookup(reopened, saved.operationId);
    expect(recovered).toMatchObject({ receipt: { status: 'committed' } });
    expect(recovered).not.toHaveProperty('receipt.storyChanges');
    await reopened.close();
  },
);

it('blocks reads and returns unknown rather than retrying while a damaged journal needs intervention', async () => {
  const { root, open, base } = await setup();
  const journal = join(
    io.workspacePaths(root).model,
    '.model.stage-transaction',
  );
  await mkdir(journal, { mode: 0o700 });
  await writeFile(join(journal, 'state'), `active:${randomUUID()}\n`);
  const host = await open();
  const op = request(base, seed);
  expect(await host.port.call('get_state', {})).toEqual({
    status: 'denied',
    reason: 'workspace.unknown',
  });
  const result = await execute(host, op);
  expect(result).toMatchObject({
    status: 'unknown',
    operationId: op.operationId,
  });
  expect(result).not.toHaveProperty('committed');
  expect(await execute(host, op)).toEqual(result);
  expect(await readFile(join(journal, 'state'), 'utf8')).toMatch(/^active:/);
});

it('reconciles a lost acknowledgement from the expected source digest without executing twice', async () => {
  const { root, host, base, open, advance } = await setup(true);
  const { document } = await readWorkspaceSnapshot(root);
  const story = document.stories.find(({ id }) => id === 'payment')!;
  const args = request(
    base,
    `ChangeStep(Step(FindStory(${JSON.stringify(story.title)}), "requested"), {narration:"卖方提出付款申请。"})`,
  );
  const commit = io.commitModelDirectory;
  const spy = vi
    .spyOn(io, 'commitModelDirectory')
    .mockImplementationOnce(async (...args) => {
      await commit(...args);
      throw new io.ModelTransactionUnknownError();
    });
  const uncertain = await execute(host, args);
  expect(uncertain.status).toBe('unknown');
  expect(uncertain).not.toHaveProperty('committed');
  expect(uncertain).not.toHaveProperty('storyChanges');
  const next = await open();
  const recovered = await lookup(next, args.operationId);
  expect(recovered).toMatchObject({
    receipt: {
      status: 'committed',
      checks: [{ code: 'persistence.recovered', passed: true }],
    },
  });
  expect(recovered).not.toHaveProperty('receipt.storyChanges');
  expect(await execute(next, args)).toMatchObject({ status: 'committed' });
  advance(24 * 60 * 60_000);
  expect(await lookup(next, args.operationId)).toMatchObject({
    receipt: { status: 'unknown' },
  });
  expect(await execute(next, args)).toMatchObject({ status: 'unknown' });
  expect(spy).toHaveBeenCalledOnce();
});

it.each(['story', 'step', 'unmarked', 'derived deadline'] as const)(
  'distinguishes a missing request deadline with %s provenance',
  async (provenance) => {
    const simulated =
      provenance === 'story' || provenance === 'derived deadline';
    const { root, host, base } = await setup(recordedCourse('购课'));
    const before = await workspaceFingerprint(root);
    const step = 'activity:"发出",asOf:"2026-08-10T09:00:00+08:00"';
    const program = `const sales = FindContext("销售")
const b = FindRole(sales,"买方")
const s = FindRole(sales,"卖方")
const agreement = FindEvidence(sales,"购课协议")
const bill = Request(agreement,"购课请求",{issuer:b,debtor:s})
${provenance === 'derived deadline' ? 'Deadline(bill,{after:bill.startedAt,within:Hours(24)})' : ''}
const flow = ${simulated ? 'Story("购课演练",{context:sales,provenance:"simulation"})' : 'FindStory("购课")'}
  Create(flow,bill,{id:"requested",actor:b,target:s,${step}${provenance === 'step' ? ',provenance:"simulation"' : ''}})`;
    const executeGuarded = (source: string, at = base) =>
      execute(host, { ...request(at, source), requireRehearsal: true });
    const result = await executeGuarded(program);
    const title = simulated ? '购课演练' : '购课';
    const savedStep = async () =>
      issuanceFacts((await readWorkspaceSnapshot(root)).document)
        .find((story) => story.title === title)!
        .steps.find((item) => item.id === 'requested')!;
    if (provenance === 'derived deadline') {
      const saved =
        result.status === 'needs_approval'
          ? await host.decide(approve(host))
          : result;
      expect(saved).toMatchObject({ status: 'committed', committed: true });
      expect((await savedStep()).values).toEqual({});
      return;
    }
    const rejected = result;
    expect(await workspaceFingerprint(root)).toBe(before);
    if (provenance === 'unmarked') {
      expect(rejected).toMatchObject({
        status: 'needs_facts',
        questions: ['「购课」的「发出」步骤的凭证何时到期？'],
      });
      return;
    }
    if (rejected.status !== 'invalid') throw Error(JSON.stringify(rejected));
    expect(rejected.diagnostics).toContainEqual({
      code: 'story.input.required',
      line: program.split('\n').length,
      column: 3,
      guide: 'diagnostics/semantics',
      message: expect.stringMatching(
        /values\.expiredAt.*带时区.*晚于该凭证开始时点.*仅用于模拟演练/,
      ),
    });
    const sample = '2026-08-11T09:00:00+08:00';
    const repaired = await execute(host, {
      operationId: randomUUID(),
      intent: 'apply',
      requireRehearsal: true,
      description: '补充模拟到期时间',
      base,
      editId: rejected.editId,
      editVersion: rejected.editVersion,
      edits: [
        { find: step, replace: `${step},values:{expiredAt:"${sample}"}` },
      ],
    });
    const saved =
      repaired.status === 'needs_approval'
        ? await host.decide(approve(host))
        : repaired;
    expect(saved).toMatchObject({ status: 'committed', committed: true });
    const added = await savedStep();
    expect(added.values).toEqual({ expired_at: sample });
    expect(added.provenance).toBe(
      provenance === 'step' ? 'simulation' : undefined,
    );
    if (saved.status !== 'committed') throw Error(saved.status);
    const after = await workspaceFingerprint(root);
    const historical = await executeGuarded(
      `const flow = FindStory("${title}")\nChangeStep(flow.requested,{remove:["expired_at"]})`,
      saved.base,
    );
    expect(historical).toMatchObject({
      status: 'needs_facts',
      questions: [`「${title}」的「发出」步骤的凭证何时到期？`],
    });
    expect(await workspaceFingerprint(root)).toBe(after);
  },
);

it('asks separately about missing business fields and hides the story from context-only grants', async () => {
  const { root, host, base, open, grant } = await setup(true);
  const before = await workspaceFingerprint(root);
  const { document } = await readWorkspaceSnapshot(root);
  const purchase = document.entities.find(({ label }) => label === '采购');
  if (!purchase) throw Error('Missing purchasing context');
  const program = `const c = FindContext("采购")
DeclareFields(FindEvidence(c,"货款支付申请"),{installments:Integer(),invoiceAmount:MoneyType("CNY")})`;
  const permitted = await execute(host, {
    ...request(base, program),
    requireRehearsal: true,
  });
  if (permitted.status !== 'needs_facts')
    throw Error(JSON.stringify(permitted));
  expect(permitted.questions).toEqual(
    expect.arrayContaining([
      expect.stringContaining('所需的「Installments」是什么？'),
      expect.stringContaining('所需的「Invoice amount」是什么？'),
    ]),
  );
  const scoped = await open({ ...grant, contexts: [purchase.id] });
  for (const intent of ['apply', 'preview']) {
    const args = { ...request(base, program, intent), requireRehearsal: true };
    expect(await execute(scoped, args)).toEqual({
      operationId: args.operationId,
      committed: false,
      status: 'denied',
      reason: 'scope.denied',
    });
  }
  expect(scoped.proposal()).toBeUndefined();
  await scoped.close();
  expect(await workspaceFingerprint(root)).toBe(before);
});

it.each([
  ['rfp', '询价单'],
  ['proposal', '报价单'],
])(
  'uses a general deadline question and sample instruction for %s evidence',
  async (kind, label) => {
    const { root, host, base } = await setup(
      recordedCourse('课程询报价', { kind, label }),
    );
    const before = await workspaceFingerprint(root);
    const program = `const pre = FindContext("课程询报价")
const issuer = FindRole(pre,"发起方")
const quote = FindEvidence(pre,"${label}")
const flow = FindStory("课程询报价")
Create(flow,quote,{id:"issued",actor:issuer,activity:"发出",asOf:"2026-08-10T09:00:00+08:00"})`;
    const simulation = program.replace(
      'FindStory("课程询报价")',
      'Story("询报价演练",{context:pre,provenance:"simulation"})',
    );
    expect(
      await execute(host, {
        ...request(base, simulation),
        requireRehearsal: true,
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: 'story.input.required',
          message: expect.stringMatching(
            /values\.expiredAt.*晚于该凭证开始时点/,
          ),
        }),
      ]),
    });
    expect(
      await execute(host, {
        ...request(base, program),
        requireRehearsal: true,
      }),
    ).toMatchObject({
      status: 'needs_facts',
      questions: ['「课程询报价」的「发出」步骤的凭证何时到期？'],
    });
    expect(await workspaceFingerprint(root)).toBe(before);
  },
);

it('rehearses a recorded story and new assembly in isolation and waits for a missing business clock', async () => {
  const recorded = recordedCourse('签约');
  const { root, host, base, grant } = await setup(recorded);
  const before = await workspaceFingerprint(root);
  const program = `${missingSigningClock}
Story("购课组合故事",{rootStory:flow})`;
  const preview = await execute(host, request(base, program, 'preview'));
  expect(preview).toMatchObject({
    status: 'previewed',
    committed: false,
    rehearsals: [
      { title: '签约' },
      { title: '购课组合故事', composition: true },
    ].map((story) => ({
      kind: 'story',
      ...story,
      passed: false,
      compiledCount: 1,
      totalCount: 2,
      gaps: [{ code: 'missing_as_of', stepId: 'signed', introduced: true }],
    })),
  });
  const blocked = await execute(host, {
    ...request(base, program),
    requireRehearsal: true,
  });
  if (blocked.status !== 'needs_facts') throw Error(JSON.stringify(blocked));
  expect(blocked.questions).toEqual(['「签约」的「签约」步骤发生在什么时间？']);
  const repair = () =>
    execute(host, {
      base,
      intent: 'apply',
      description: '补充签约时间',
      requireRehearsal: true,
      operationId: randomUUID(),
      editId: blocked.editId,
      editVersion: blocked.editVersion,
      edits: [
        {
          find: 'activity:"签约"',
          replace: 'activity:"签约",asOf:"2026-08-10T09:00:00+08:00"',
        },
      ],
    });
  expect(await repair()).toMatchObject({ status: 'needs_facts' });
  expect(host.proposal()).toBeUndefined();
  expect((await state(host)).base).toEqual(base);
  expect(await workspaceFingerprint(root)).toBe(before);
  grant.evidenceVersion = 'confirmed-clock';
  const resumed = await repair();
  const saved =
    resumed.status === 'needs_approval'
      ? await host.decide(approve(host))
      : resumed;
  expect(saved).toMatchObject({
    status: 'committed',
    checks: expect.arrayContaining([
      { code: 'rehearsal.replay', passed: true },
    ]),
  });
  const [story] = issuanceFacts((await readWorkspaceSnapshot(root)).document);
  expect(story.steps[0]).toEqual(issuanceFacts(recorded)[0].steps[0]);
  expect(story.steps[1].asOf).toBe('2026-08-10T09:00:00+08:00');
  expect(story).not.toHaveProperty('provenance');
  expect(story.steps[1]).not.toHaveProperty('provenance');
});

it('protects the reviewed field without locking an unrelated sample edit on the same step', async () => {
  const { root, host } = await setup(true);
  const original = await readWorkspaceSnapshot(root);
  const story = original.document.stories.find(({ id }) => id === 'payment')!;
  const step = { storyId: story.id, stepId: 'requested' };
  original.document.disputes = [
    {
      type: 'dispute_playback',
      id: 'payment-quantity-review',
      title: '核对申请数量',
      challengerRole: '买方',
      claim: '申请数量要与审阅的凭证一致',
      fieldTarget: { targetStepRef: step, fieldName: 'quantity' },
      evidenceChain: [
        {
          stepRef: step,
          proofField: 'quantity',
          evidenceLabel: '付款申请',
          explanation: '核对实际样本',
        },
      ],
      verdict: '数量已核对',
      status: 'accepted',
    },
  ];
  await saveWorkspace(root, original.document, original.sourceDigest);
  const program = (values: string) =>
    `ChangeStep(Step(FindStory(${JSON.stringify(story.title)}), "requested"), {values:{${values}}})`;
  const first = await execute(
    host,
    request((await state(host)).base, program('unitPrice:51')),
  );
  expect(first).toMatchObject({ status: 'committed' });
  const saved = await readWorkspaceSnapshot(root);
  expect(saved.document.disputes?.[0].status).toBe('accepted');
  const proposed = await execute(
    host,
    request((await state(host)).base, program('quantity:12')),
  );
  expect(proposed).toMatchObject({
    status: 'needs_approval',
    committed: false,
  });
  expect(await workspaceFingerprint(root)).toBe(saved.sourceDigest);
  expect(
    await host.decide({ ...approve(host), approved: false }),
  ).toMatchObject({ status: 'denied', reason: 'proposal.rejected' });
  expect(await workspaceFingerprint(root)).toBe(saved.sourceDigest);
});

it.each([
  [
    'rule',
    `const c = FindContext("采购")
const order = FindEvidence(c,"货款支付申请")
ChangeRule(FindRule(c,"Total amount"), order.unitPrice)`,
  ],
  [
    'operand',
    'ChangeStep(Step(FindStory("支付货款"), "requested"), {values:{unitPrice:51}})',
  ],
])(
  'requires approval when a %s changes an already-reviewed derived target',
  async (_, edit) => {
    const { root, host } = await setup(true);
    const { document, sourceDigest } = await readWorkspaceSnapshot(root);
    document.disputes = [
      {
        type: 'dispute_playback',
        id: 'derived-amount-review',
        title: '核对计算金额',
        challengerRole: '买方',
        claim: '确认金额取自申请数量和单价',
        fieldTarget: {
          targetStepRef: { storyId: 'payment', stepId: 'confirmed' },
          fieldName: 'total_amount',
        },
        evidenceChain: [
          {
            stepRef: { storyId: 'payment', stepId: 'requested' },
            proofField: 'quantity',
            evidenceLabel: '支付申请',
            explanation: '已核对申请数量',
            proofValue: 10,
          },
        ],
        verdict: '确认按申请计费',
        status: 'accepted',
      },
    ];
    await saveWorkspace(root, document, sourceDigest);
    const saved = await workspaceFingerprint(root);
    const story = document.stories.find(({ id }) => id === 'payment')!;
    const program = edit.replace('"支付货款"', JSON.stringify(story.title));
    const proposed = await execute(
      host,
      request((await state(host)).base, program),
    );
    expect(proposed).toMatchObject({
      status: 'needs_approval',
      committed: false,
    });
    expect(await workspaceFingerprint(root)).toBe(saved);
    expect(
      (await readWorkspaceSnapshot(root)).document.disputes?.[0]?.status,
    ).toBe('accepted');
  },
);

it('keeps an ordinary saved change when an affected story already fails its own assertion', async () => {
  const { root, host } = await setup(true);
  const { document, sourceDigest } = await readWorkspaceSnapshot(root);
  const step = document.stories.find((story) => story.id === 'payment')!
    .scenes[0]!.steps[0]!;
  if (step.kind !== 'operation') throw Error('Missing agreement operation');
  step.expect = { '$.id': 'other-agreement' };
  await saveWorkspace(root, document, sourceDigest);
  const { base } = await state(host);
  const args = request(
    base,
    'Change(FindRole(FindContext("采购"),"买方"),{label:"采购方"})',
  );
  expect(
    await execute(host, request(base, args.program, 'preview')),
  ).toMatchObject({
    status: 'previewed',
    rehearsals: expect.arrayContaining([
      expect.objectContaining({
        passed: false,
        gaps: expect.arrayContaining([
          expect.objectContaining({ introduced: false }),
        ]),
      }),
    ]),
  });
  const result = await execute(host, { ...args, requireRehearsal: true });
  expect(result).toMatchObject({
    status: 'committed',
    checks: expect.arrayContaining([
      expect.objectContaining({ code: 'rehearsal.replay', passed: false }),
    ]),
  });
  expect(
    (await readWorkspaceSnapshot(root)).document.entities.map((e) => e.label),
  ).toContain('采购方');
  expect(await lookup(host, args.operationId)).toMatchObject({
    receipt: result,
  });
});

it('persists authored business field names and returns them with stable source keys', async () => {
  const { host, base, root, open } = await setup();
  const program = `const domain = Context("设备租用", {kind:"domain"})
const rental = Context("设备租用合同", {kind:"contract"})
const renter = Role(rental,"承租方",{kind:"party"})
const owner = Role(rental,"出租方",{kind:"party"})
Assign(Party("检测中心",{domain:domain}),renter)
Assign(Party("设备站",{domain:domain}),owner)
const meter = Product("检测仪",{domain:domain})
const agreement = Contract(rental,"检测仪租用协议",{buyer:renter,seller:owner,subject:meter,rentalDays:{type:Integer(),label:"租用天数"},batchNo:Text()})
DeclareFields(agreement,{meterCount:{type:Integer(),label:"租用台数",meaning:"本协议约定租用的检测仪台数"}})
const flow = Story("租用检测仪",{context:rental,provenance:"simulation"})
Create(flow,agreement,{id:"agreed",actor:renter,target:owner,activity:"签约",asOf:"2026-08-10T09:00:00+08:00",values:{rentalDays:4,batchNo:"B42",meterCount:2}})`;
  const saved = await execute(host, request(base, program));
  expect(saved).toMatchObject({ status: 'committed', committed: true });
  const { document } = await readWorkspaceSnapshot(root);
  expect(
    document.entities.find(({ label }) => label === '检测仪租用协议'),
  ).toMatchObject({
    attributes: expect.arrayContaining([
      expect.objectContaining({
        name: 'rental_days',
        label: '租用天数',
        meaning: '租用天数',
      }),
      expect.objectContaining({
        name: 'meter_count',
        label: '租用台数',
        meaning: '本协议约定租用的检测仪台数',
      }),
      expect.objectContaining({
        name: 'batch_no',
        label: 'batchNo',
        meaning: 'batchNo',
      }),
    ]),
  });
  await host.close();
  const reopened = await open();
  const story = await inspect(reopened, {
    view: 'search',
    query: '租用检测仪',
  });
  if (story.view !== 'search') throw Error(story.view);
  const ref = story.items.find(({ ref }) => ref.kind === 'story')!.ref;
  expect(
    await inspect(reopened, {
      view: 'sources',
      ref,
      fields: ['values.rental_days', 'values.meter_count'],
    }),
  ).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        field: 'values.rental_days',
        fieldLabel: '租用天数',
        value: 4,
        provenance: 'simulation',
      }),
      expect.objectContaining({
        field: 'values.meter_count',
        fieldLabel: '租用台数',
        value: 2,
        provenance: 'simulation',
        origin: expect.objectContaining({ valueSource: { kind: 'authored' } }),
      }),
    ]),
  });
  await reopened.close();
});

it('maps a graph root slot to the exact bound return and preserves original graph navigation', async () => {
  const { model } = createFinanceReplayFixture('shared');
  const { host } = await setup(model);
  const flowId = 'accounting';
  const selected = (await host.focus({
    flowId,
    stepRef: 'root#finance-slot',
  }))!;
  const location = await host.locate(selected.ref, selected.base);
  if (location?.kind !== 'step') throw Error('Expected a bound return');
  expect(location.flowId).toBe(flowId);
  expect(location.stepRef).toMatch(/#return$/);
  expect(await host.focus(location)).toEqual(selected);
  expect(await host.focus({ flowId, stepRef: 'root#return' })).toBeUndefined();
});

it('distinguishes repeated source scenes, standalone domain steps and stale or unauthorized handles', async () => {
  const doc = createCatalogModel();
  const story = doc.stories[0]!;
  const flowId = 'publish-twice';
  doc.stories.push({
    type: 'story',
    id: flowId,
    title: story.title,
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        id: 'edition',
        title: story.title,
        steps: ['first', 'second'].map((id) => ({
          kind: 'reference' as const,
          storyRef: story.id,
          bindings: {},
          id,
        })),
      },
    ],
  });
  const { grant, host } = await setup(doc);
  grant.mode = 'R';
  const target = { flowId, stepRef: 'second#new' };
  const focus = (await host.focus(target))!;
  const other = (await host.focus({ flowId, stepRef: 'first#new' }))!;
  expect(focus.ref).not.toEqual(other.ref);
  expect(await host.focus({ flowId, stepRef: 'publish#new' })).toBeUndefined();
  const flow = (await host.focus({ flowId }))!;
  const outline = await inspect(host, { view: 'outline', ref: flow.ref });
  expect(outline).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        title: target.stepRef,
        ref: focus.ref,
        parentRef: flow.ref,
      }),
    ]),
  });
  const sources = await inspect(host, {
    view: 'sources',
    ref: focus.ref,
    fields: ['values.status'],
  });
  if (sources.view !== 'sources') throw Error(sources.view);
  expect(sources).toMatchObject({
    focus: { instancePath: ['second'], ref: focus.ref },
    items: [
      {
        field: 'values.status',
        value: 'draft',
        origin: { step: focus.ref, instancePath: ['second'] },
      },
    ],
  });
  expect(await host.locate(sources.items[0]!.ref, focus.base)).toMatchObject(
    target,
  );
  expect(
    await host.port.call('rehearse', {
      mode: 'replay',
      ref: focus.ref,
      base: focus.base,
    }),
  ).toMatchObject({
    passed: true,
    compiledCount: 4,
    totalCount: 4,
  });
  const standalone = (await host.focus({
    flowId: story.id,
    stepRef: 'publish#new',
  }))!;
  expect(
    await host.port.call('rehearse', {
      mode: 'replay',
      ref: standalone.ref,
      base: standalone.base,
    }),
  ).toMatchObject({
    passed: true,
    compiledCount: 1,
    totalCount: 1,
  });
  expect(
    await host.port.call('rehearse', {
      mode: 'what_if',
      ref: focus.ref,
      base: focus.base,
      changes: [{ kind: 'missing_evidence', ref: other.ref }],
    }),
  ).toMatchObject({ status: 'denied' });
  grant.contexts = [story.contextRef!];
  expect(await host.focus(target)).toBeUndefined();
  expect(await host.locate(focus.ref, focus.base)).toBeUndefined();
});

it('runs the persisted procurement story, inspects a step and simulates missing evidence without saving', async () => {
  const { host, base, root } = await setup(true);
  const before = await workspaceFingerprint(root);
  const result = await inspect(host, { view: 'search', query: 'payment' });
  if (result.view !== 'search') throw Error(result.view);
  const ref = result.items.find(
    (r) => r.ref.kind === 'story' && r.title === 'payment',
  )!.ref;
  const steps = await inspect(host, { view: 'outline', ref });
  if (steps.view !== 'outline') throw Error(steps.view);
  const step = steps.items[0].ref;
  expect(
    await inspect(host, {
      view: 'implementation',
      ref: step,
      fields: ['status'],
    }),
  ).toMatchObject({ items: [{ value: 'available' }] });
  expect(
    await host.port.call('rehearse', { base, mode: 'replay', ref }),
  ).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      steps: expect.arrayContaining([{ ref: expect.anything(), passed: true }]),
    },
  });
  expect(
    await host.port.call('rehearse', {
      base,
      mode: 'what_if',
      ref,
      changes: [{ kind: 'missing_evidence', ref: step }],
    }),
  ).toMatchObject({ status: 'ok', passed: false });
  expect(await workspaceFingerprint(root)).toBe(before);
});

it('pages candidate topology and resolves only reachable role routes, without publishing', async () => {
  const { host, root, grant, base } = await setup(true);
  grant.mode = 'R';
  const original = await workspaceFingerprint(root);
  const {
    data: { model },
  } = await state(host);
  const topology = await inspect(host, {
    view: 'topology',
    ref: model,
    limit: 1,
  });
  if (topology.view !== 'topology') throw Error('Missing topology');
  expect(topology.items[0]?.name).toBe('context');
  expect(topology.nextCursor).toBeTruthy();
  const operations = await inspect(host, {
    view: 'topology',
    ref: model,
    fields: ['operation'],
    limit: 30,
  });
  if (operations.view !== 'topology') throw Error('Missing operations');
  expect(operations.items).toContainEqual(
    expect.objectContaining({
      value: expect.objectContaining({
        routeId: expect.stringMatching(/^route\.sign\./),
        method: 'POST',
        path: expect.stringMatching(/^\//),
      }),
    }),
  );
  const outline = await inspect(host, { view: 'outline', depth: 2, limit: 30 });
  if (outline.view !== 'outline') throw Error('Missing roles');
  const roles = outline.items.filter(({ ref }) => ref.kind === 'role');
  const discovered = [];
  for (const { ref } of roles) {
    const page = await inspect(host, { view: 'next_hops', ref });
    if (page.view !== 'next_hops') throw Error('Missing entrypoints');
    for (const entry of page.items) {
      const { routeId } = entry.value as { routeId: string };
      const result = await inspect(host, { view: 'next_hops', ref, routeId });
      expect(result).toMatchObject({
        items: expect.arrayContaining([
          { name: 'route', type: 'object', value: entry.value },
        ]),
      });
      discovered.push(routeId);
    }
  }
  expect(discovered.length).toBeGreaterThan(0);
  await expect(
    host.port.call('inspect', {
      view: 'next_hops',
      ref: roles[0]!.ref,
      routeId: 'absent',
    }),
  ).resolves.toMatchObject({ status: 'denied' });
  await expect(
    host.port.call('inspect', { view: 'next_hops', ref: model }),
  ).rejects.toMatchObject({ code: 'invalid_arguments' });
  expect((await state(host)).base).toEqual(base);
  expect(await workspaceFingerprint(root)).toEqual(original);
  await expect(
    readFile(join(root, '.evidence/delivery/release/openapi.json')),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  await host.close();
});

it('exposes relationship endpoints only if both are in scope, never a partial delivery graph', async () => {
  const { host, grant, root } = await setup(true);
  const doc = (await readWorkspaceSnapshot(root)).document;
  const context = doc.entities.find(
    (e) => e.category === 'context' && e.label === '采购',
  )!;
  const readEdges = async () => {
    const page = await inspect(host, { view: 'outline' });
    if (page.view !== 'outline') throw Error('Missing outline');
    const ref = page.items.find((entry) => entry.title === context.label)!.ref;
    const result = await inspect(host, { view: 'relationships', ref });
    if (result.view !== 'relationships') throw Error('Missing edges');
    return { ref, edges: result.items };
  };
  const all = await readEdges();
  expect(all.edges.some(({ kind }) => kind === 'plays_role')).toBe(true);
  grant.contexts = [context.id];
  grant.mode = 'R';
  const { ref, edges } = await readEdges();
  expect(edges.some(({ kind }) => kind === 'references')).toBe(true);
  expect(edges.some(({ kind }) => kind === 'plays_role')).toBe(false);
  await expect(
    host.port.call('inspect', { view: 'topology', ref }),
  ).resolves.toMatchObject({ status: 'denied' });
  await host.close();
});

it('validates tool calls and executes real transactions over authenticated MCP HTTP', async () => {
  const { host, base, grant } = await setup();
  const server = await startModelingHttp(host.port);
  let session: string | undefined;
  try {
    const call = async (method: string, params: unknown) => {
      const response = await fetch(server.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${server.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(session && { 'Mcp-Session-Id': session }),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (method === 'initialize')
        session = response.headers.get('Mcp-Session-Id')!;
      const body = await response.text();
      return JSON.parse(body.startsWith('{') ? body : body.split('data: ')[1]);
    };
    const initialized = await call('initialize', {
      protocolVersion: '2025-03-26',
      clientInfo: { name: 'runtime-test', version: '1' },
      capabilities: {},
    });
    expect(initialized.result).toMatchObject({
      protocolVersion: '2025-03-26',
      capabilities: { tools: expect.any(Object) },
    });
    expect(session).toBeTruthy();
    const listed = await call('tools/list', {});
    expect(
      listed.result.tools.map((tool: { name: string }) => tool.name),
    ).toEqual([
      'get_state',
      'read_guide',
      'inspect',
      'execute',
      'rehearse',
      'review',
    ]);
    const stateTool = listed.result.tools.find(
      (tool: { name: string }) => tool.name === 'get_state',
    );
    expect(JSON.stringify(stateTool)).not.toMatch(/budget|generation limits/i);
    const state = await call('tools/call', {
      name: 'get_state',
      arguments: {},
    });
    expect(state.result.structuredContent).toMatchObject({
      status: 'ok',
      base,
    });
    expect(state.result.structuredContent.data).not.toHaveProperty('budget');
    const args = request(base, seed);
    expect(
      await call('tools/call', {
        name: 'execute',
        arguments: { ...args, approved: true },
      }),
    ).toMatchObject({ error: { data: { code: 'invalid_arguments' } } });
    const result = await call('tools/call', {
      name: 'execute',
      arguments: args,
    });
    expect(result.result.structuredContent).toMatchObject({
      status: 'committed',
      base: { revision: 1 },
    });
    grant.client = 'new client';
    expect(
      await call('tools/call', { name: 'get_state', arguments: {} }),
    ).toMatchObject({ error: { message: expect.any(String) } });
  } finally {
    await server.close();
  }
});
