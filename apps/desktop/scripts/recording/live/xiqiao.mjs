import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { compileStoryCatalog } from '@evidence/model-core';
import { storyOperation } from '@evidence/schema';
import {
  assertDefaultDelivery,
  openApi,
} from '../../../../cli/scripts/default-delivery-manifest.mjs';
import { readAcceptancePlan } from '../runtime/workspace.mjs';
import { checkDelivery } from '../runtime/sources.mjs';
import { publication } from '../runtime/provenance.mjs';

export const classroomPrompts = {
  browse:
    '从空白工程开始，帮我记录溪桥课堂的一段模拟故事，名叫“小林购买并阅读专栏”。张老师建立一份标价 39 元的系统设计专栏，放入免费试读和付费正文各一篇，发布。小林浏览公开专栏列表，查看这份专栏的公开介绍和价格，打开免费文章试读。小林想了两天才决定买，这期间没向平台提交任何东西。请把发布、浏览试读和决定购买记到这里并保存，先不要做交易。样例内容、编号和时点可用模拟值，不是业务规则。',
  subscribe:
    '请先查看已保存的溪桥课堂原件，接着“小林购买并阅读专栏”的决定购买往下讲，在同一条模拟故事里追加并保存，不重做前面的事。小林按标价直接订阅刚才的系统设计专栏，和溪桥课堂订立订阅协议，保留 39 元成交价。平台开出 39 元账单，限一小时内付款。小林按账单支付 39 元，平台核对并确认收到全款。小林凭这笔实收向平台申请开通，平台须在十分钟内完成。请把交接依据落实到同一笔具体记录。先保存到申请为止，不要提前开通。编号和时点可用模拟值。',
  grant:
    '核对已保存的模拟故事“小林购买并阅读专栏”。只在末尾追加平台开通权益这一步并保存，先不出回执、不阅读。独立的权益管理员根据小林刚才的开通申请和那笔实收，为他新建一条有效阅读权益。开通操作必须同时使用这两笔具体记录。权益要能核对读者、专栏和有效状态。时点可用模拟值。',
  receipt:
    '查看已保存的“小林购买并阅读专栏”，在同一条模拟故事末尾追加并保存平台向小林出具的开通回执，依据原开通申请和刚才实际生效的阅读权益，不再开通一遍。时点可用模拟值。',
  access:
    '查看已保存的“小林购买并阅读专栏”，在同一条模拟故事末尾追加并保存：小林打开张老师发布的那篇付费正文。系统核对刚才授予的本人有效权益才允许阅读全文，回执不能代替权益。复用原读者角色、原文章和原权益实例，不要重建。',
};

// Follow the actual scene aliases and inputs, not titles, generated IDs or the
// assistant's account of what happened. Repeated templates are distinct here.
function purchase({ files, sources }, storyId) {
  const entities = new Map();
  const relationships = [];
  for (const { value } of files.values()) {
    if (value?.type === 'rule') {
      assert(value.trigger?.event !== 'on_deadline');
      assert(!['timestamp', 'duration'].includes(value.resultType));
    }
    if (value?.type === 'relationship') {
      assert.notEqual(value.flowKind, 'automatic_expiry');
      relationships.push(value);
    }
    if (value?.type !== 'entity') continue;
    assert(!['pre_contract', 'rfp', 'proposal'].includes(value.kind));
    if (value.kind !== 'fulfillment_request')
      assert(
        !value.attributes?.some(
          (field) =>
            field.timeRole === 'deadline' || field.valueType === 'duration',
        ),
      );
    entities.set(value.id, value);
  }
  // Compile from disk, not the published report. This resolves inline steps,
  // nested calls and per-call value overrides with the same aliases as replay.
  const projected = compileStoryCatalog([...sources.values()], {
    entities: [...entities.values()],
    relationships,
  });
  const instances = new Map(
    [...projected.domainStories, ...projected.fulfillmentStories].map((s) => [
      s.id,
      s,
    ]),
  );
  const purchases = projected.businessStories.filter((s) =>
    storyId !== undefined
      ? s.id === storyId
      : s.scenes.some((scene) => scene.kind === 'narrative') &&
        s.scenes.some((scene) =>
          instances
            .get(scene.storyRef)
            ?.steps.some(
              (step) =>
                storyOperation(step.operation).action === 'read' &&
                step.entitlementRef,
            ),
        ),
  );
  assert.equal(
    purchases.length,
    1,
    'Expected one traceable subscription and reading experience',
  );
  const [plan] = purchases;
  const story = sources.get(plan.id);
  assert.equal(story?.provenance, 'simulation');
  const operations = [];
  let decision = -1;
  for (const scene of plan.scenes) {
    if (scene.kind === 'narrative') {
      if (/考虑|决定|想了|犹豫/.test(scene.text)) decision = operations.length;
      continue;
    }
    const instance = instances.get(scene.storyRef);
    const resolve = (ref) =>
      ref.startsWith('input.')
        ? scene.bindings[ref.slice(6)]
        : `${scene.id}#${ref.replace(`${instance.id}#`, '')}`;
    for (const step of instance.steps) {
      const objectRef = step.entityRef ?? step.evidenceRef;
      operations.push({
        ref: `${story.id}/${scene.id}#${step.id}`,
        key: `${scene.id}#${step.id}`,
        step: { ...step, objectRef, operation: storyOperation(step.operation) },
        entity: entities.get(objectRef),
        basedOn: (step.basedOn ?? []).map(resolve),
        uses: Object.values(step.uses ?? {}).map(resolve),
        entitlement: step.entitlementRef && resolve(step.entitlementRef),
        target: step.targetRef && resolve(step.targetRef),
      });
    }
  }
  const before = operations.slice(0, decision);
  const reads = before.filter(
    ({ entity, step }) =>
      entity.category === 'participant' &&
      step.operation.action === 'read' &&
      step.operation.cardinality === 'one',
  );
  const intro = reads.find((op) => op.step.scope === 'public');
  assert(intro?.target);
  assert(
    before
      .slice(0, before.indexOf(intro))
      .some(
        ({ step }) =>
          step.operation.action === 'read' &&
          step.operation.cardinality === 'many' &&
          step.scope === 'public' &&
          step.objectRef === intro.step.objectRef,
      ),
  );
  const trial = reads.find(
    (op) =>
      op.step.objectRef !== intro.step.objectRef &&
      ['public', 'authorized'].includes(op.step.scope) &&
      !op.entitlement &&
      op.target,
  );
  assert(trial && reads.indexOf(trial) > reads.indexOf(intro));
  return { story, operations, decision, trial, intro, scenes: plan.scenes };
}

export function xiqiao(disk) {
  const purchaseTrace = purchase(disk);
  const { story, operations, trial } = purchaseTrace;
  const full = operations.at(-1);
  assert.equal(full.entity.category, 'participant');
  assert.equal(full.step.objectRef, trial.step.objectRef);
  assert.deepEqual(full.step.operation, { action: 'read', cardinality: 'one' });
  assert.equal(full.step.scope, 'authorized');
  assert(full.target && full.target !== trial.target);
  assert.equal(full.step.actorRef, trial.step.actorRef);
  const grant = operations.find((op) => op.key === full.entitlement);
  checkGrant(purchaseTrace, grant);
  return { story, operations };
}

const isIssue = ({ entity, step }) =>
  entity.category === 'evidence' && step.operation.action === 'create';

function checkGrant({ operations, decision, intro, trial }, grant) {
  const issues = operations.filter(isIssue);
  assert.equal(grant?.entity.category, 'participant');
  assert.equal(grant.step.operation.action, 'create');
  // Trace back from the concrete entitlement. A new scene or an unrelated
  // operation must not change which payment this access was granted for.
  const unique = (kind, matches) => {
    const candidates = issues.filter(
      (op) => op.entity?.kind === kind && matches(op),
    );
    assert.equal(candidates.length, 1, `Expected one bound ${kind}`);
    return candidates[0];
  };
  const request = unique('fulfillment_request', (op) =>
    grant.uses.includes(op.key),
  );
  const paid = unique(
    'fulfillment_confirmation',
    (op) => grant.uses.includes(op.key) && request.basedOn.includes(op.key),
  );
  const payment = unique('fulfillment_confirmation', (op) =>
    paid.basedOn.includes(op.key),
  );
  const bill = unique('fulfillment_request', (op) =>
    payment.basedOn.includes(op.key),
  );
  const sale = unique('contract', (op) => bill.basedOn.includes(op.key));
  const receipt = unique(
    'fulfillment_confirmation',
    (op) => op.basedOn.includes(request.key) && op.uses.includes(grant.key),
  );
  const documents = [bill, payment, paid, request, receipt];
  assert.equal(
    new Set(documents.map((op) => op.step.objectRef)).size,
    documents.length,
  );
  const amounts = [sale, bill, payment, paid].flatMap(({ step }) =>
    Object.entries(step.values ?? {}).flatMap(([key, value]) => {
      if (value?.currency === 'CNY') return [value.minorUnits];
      return key.endsWith('_minor') ? [value] : [];
    }),
  );
  assert(
    amounts.length && amounts.every((amount) => amount === 3900),
    'Expected a 39 CNY payment',
  );
  assert(decision > 0 && operations.indexOf(sale) >= decision);
  assert(sale.uses.includes(intro.key) || sale.uses.includes(intro.target));
  assert.notEqual(sale.step.actorRef, paid.step.actorRef);
  assert.equal(payment.step.actorRef, sale.step.actorRef);
  assert.equal(paid.step.actorRef, bill.step.actorRef);
  assert.equal(request.step.actorRef, sale.step.actorRef);
  assert.equal(receipt.step.actorRef, bill.step.actorRef);
  assert.notEqual(grant.step.actorRef, trial.step.actorRef);
  assert(operations.indexOf(receipt) > operations.indexOf(grant));
}

// Standalone recording host only: allow one observed pair of simulated instances.
// Keep this outside the working copy; a model cannot supply its own access policy.
export async function authorizeClassroom(workspace, disk, file) {
  const reports = await readReports(workspace);
  const story = reports.stories.find((s) => s.title === '小林购买并阅读专栏');
  assert(
    story?.provenance === 'simulation' &&
      story.replay.provenance === 'simulation',
  );
  assert.equal(reports.source.modelId, disk.files.get('model.json').value.id);
  const trace = purchase(disk, story.id);
  assert.equal(story.title, trace.story.title);
  assert.deepEqual(story.scenes, trace.story.scenes);
  const results = new Map(
    story.replay.results.map(({ sceneId, stepId, result, provenance }) => {
      assert.equal(provenance, 'simulation');
      return [`${sceneId}#${stepId}`, result];
    }),
  );
  const one = (matches) => {
    const found = trace.operations.filter(
      (op) =>
        op.entity.category === 'participant' &&
        op.step.operation.action === 'create' &&
        matches(results.get(op.key)?.data),
    );
    assert.equal(found.length, 1);
    return found[0];
  };
  const trial = trace.trial.step;
  assert.equal(results.get(trace.trial.key)?.data?.title, '短链接如何跳转');
  const body = one((data) => data?.title === '短码映射表设计');
  const grant = one(
    (data) =>
      data?.reader === '小林' &&
      data.column === '系统设计专栏' &&
      data.status === '生效',
  );
  checkGrant(trace, grant);
  const target = results.get(body.key);
  const entitlement = results.get(grant.key);
  assert(
    trial.actorRef &&
      target.id &&
      entitlement.id &&
      body.key !== trace.trial.target,
  );
  assert(
    !body.entity.roleRefs.includes(trial.actorRef) &&
      !grant.entity.roleRefs.includes(trial.actorRef),
  );
  const issued = trace.operations.find(
    (op) => isIssue(op) && op.uses.includes(grant.key),
  );
  assert(issued && results.has(issued.key));
  await writeFile(
    file,
    JSON.stringify({
      workspace: await realpath(workspace),
      modelId: reports.source.modelId,
      storyId: story.id,
      actorRef: trial.actorRef,
      actor: 'primary',
      target,
      entitlement,
    }),
    { flag: 'wx', mode: 0o600 },
  );
}

async function readReports(workspace) {
  return JSON.parse(
    await readFile(
      path.join(workspace, '.evidence/stories/stories.json'),
      'utf8',
    ),
  );
}

export async function checkXiqiaoDelivery(workspace, disk) {
  const { story, operations } = xiqiao(disk);
  const published = (await readReports(workspace)).stories.find(
    (s) => s.id === story.id,
  );
  assert(
    published?.replay?.passed && published.replay.provenance === 'simulation',
  );
  assert.deepEqual(
    published.replay.results.map(
      ({ sceneId, stepId }) => `${sceneId}#${stepId}`,
    ),
    operations.map((op) => op.key),
  );
  const plan = await readAcceptancePlan(workspace);
  const { summary } = await assertDefaultDelivery(workspace, {
    authoredFlow: story.id,
    resolvedPlan: plan,
  });
  const contract = JSON.parse(
    await readFile(path.join(workspace, openApi), 'utf8'),
  );
  const steps = checkDelivery(plan, contract, story.id, operations);
  const flow = plan.data.flows.find(({ id }) => id === story.id);
  const grant = operations.find(
    (op) => op.key === operations.at(-1).entitlement,
  );
  const full = flow.steps.find((s) => s.occurrenceId === operations.at(-1).ref);
  assert(full.route.requiresAuth && full.dependencies.includes(grant.ref));
  const { model: _model, ...totals } = summary;
  return { ...totals, storySteps: steps, ...(await publication(workspace)) };
}
