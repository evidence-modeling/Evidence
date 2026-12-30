import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same, parseArgs } from 'node:util';
import { capture } from '../runtime/capture.mjs';
import {
  openEditor,
  withDesktop,
  enterEngineering,
  enterBusiness,
  expandNavigatorGroup,
  openFulfillmentNavigation,
} from '../runtime/desktop.mjs';
import { checkEncoder, encode } from '../runtime/media.mjs';
import { copyFixture, withRecordingTemp } from '../runtime/workspace.mjs';
import { appendedSources, snapshot } from '../runtime/sources.mjs';
import {
  authorizeClassroom,
  checkXiqiaoDelivery,
  classroomPrompts,
  xiqiao,
} from './xiqiao.mjs';
import { normalizedFacts } from './boundary.mjs';
import { button, configure, endpoint } from './settings.mjs';

const model = 'auto/gpt-6.3-astra';

const flow = 'payment';
const requested = `${flow}#requested`;
const confirmed = `${flow}#confirmed`;
const storyFile = 'fulfillment-stories/fulfillment-story--payment.json';
const orgFile = 'entities/context-domain--organization.json';
const partyLabel = '青禾物流';
const domainLabel = '样本检测';
const labLabel = '山岚检测中心';
const scenarios = {
  xiqiao: '从空白工程讲述溪桥课堂，核对三类故事原件、回放和交付',
  blank:
    '从仅有 model.json 的空白工程建立观测设备租赁模型，重新打开并回放签约故事',
  'new-domain': '新增独立领域和主体，核对保存回执和磁盘原件',
  choices: '核对业务选项只填入输入框，编辑后不自动发送',
  renovation: '在装修工程中核对当前原件的施工范围以及模型自定义字段名',
  default: '从采购协议（第 1 步）查货款支付申请的数量、单价和来源',
  payment: '选择货款支付申请（第 2 步）再查数量和单价',
  'same-selection-total': '在第 2 步查数量、单价，再原选区追问总价',
  'quantity-proposal': '核对仅改数量的预检、审批边界和未写入状态',
  'party-proposal': '核对新增独立主体的预检、审批边界和未写入状态',
  'edit-replay': '只将第 2 步数量从 10 改成 12；验证保存及正式全流程回放',
  'updated-total': '独立完成改量、保存和回放，再追问当前总额',
  'add-party': '新增独立业务主体青禾物流；验证现有故事及其他模型对象不变',
  clarify: '给出缺少字段和值的修改指令；必须追问，不得保存',
};
const prompts = {
  ...classroomPrompts,
  browse:
    classroomPrompts.browse +
    ' 试读标题为“短链接如何跳转”，付费正文为“短码映射表设计”，两篇文章的标题字段名为 title。读者不能写入文章。',
  grant:
    classroomPrompts.grant +
    ' 阅读权益三个字段为 reader（小林）、column（系统设计专栏）、status（生效），只有管理员能开通。',
  lease:
    '我们做天文观测，想把设备租赁这块先记下来。星野社向远山器材租天文望远镜，星野社是承租方，远山器材是出租方。2026 年 12 月 1 日北京时间上午 9 点，星野社向远山器材签了《望远镜租赁协议》。这笔就叫“社团租用望远镜”，先记到签约这一步，帮我存好。',
  domain: `我们新开了一块业务叫“${domainLabel}”，先把“${labLabel}”登记在这边。`,
  choices:
    '这批货让青禾物流送。还没定是买方叫车还是卖方叫车，先把两种安排列出来让我选吧。',
  renovation: '装修合同里，施工范围那一栏的原话是什么？',
  default: '帮我看下付款申请，这笔采购买了多少，单价多少？',
  payment: '这张申请单上填的数量和单价是多少？',
  total: '那这笔一共多少钱？',
  edit: '这张付款申请的数量填错了，10 改成 12，单价不变。改好存下来，再把整个流程走一遍。',
  updated: '改完以后，这笔一共要付多少？',
  party: `把“${partyLabel}”也登记到“业务主体”里，跟买方、卖方并列。具体由谁找他们送货还没定，先只登记公司。`,
  clarify: '这张付款申请上有个数填错了，帮我改一下。',
};
const usage = `用法：node apps/desktop/scripts/recording/live/modeling-conversation.mjs \\
  --scenario <场景> --output <新的输出目录> --i-approve-live-model \\
  [--approve-fixture-changes] [--timeout-ms 90000]

${Object.entries(scenarios)
  .map(([name, label]) => `  ${name.padEnd(22)} ${label}`)
  .join('\n')}

需本地有人值守、ffmpeg（libx264）、ffprobe、已打包的 Electron check build，
以及可用的本地 Magpie：${model} (${endpoint})。禁止在 CI 运行。
用 EVIDENCE_DEMO_CHECK_BUILD 可指定现有 check build；脚本不会构建应用。
每次只运行一个场景，使用空白工程或隔离夹具，不能指定真实工作区或外部端点。
blank 和 xiqiao 保留模型原件；xiqiao 分五轮保存试读、订阅、开通、回执和正文阅读。最后一轮仅在隔离宿主中授权已核对的模拟读者、权益与正文实例，验收失败也保留现场。
--approve-fixture-changes 仅允许脚本为核对过的夹具提案打开原生确认框；
需本人在框中点击“批准并保存”。未提供此项、有授权事实待确认或差异不符时，保留阻塞现场。
--timeout-ms 为每次等待运行时终态或人工确认的上限（1000–180000）。
输出仅供本地：run.json 不含原始回复、工具参数或来源值；截图与视频是原样界面。`;

class RunFailure extends Error {}
function requireResult(condition, message) {
  if (!condition) throw new RunFailure(message);
}

function options(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', short: 'h' },
      scenario: { type: 'string' },
      output: { type: 'string' },
      'i-approve-live-model': { type: 'boolean' },
      'approve-fixture-changes': { type: 'boolean' },
      'timeout-ms': { type: 'string', default: '90000' },
    },
  });
  if (values.help) return;
  requireResult(
    !env.CI && !env.GITHUB_ACTIONS && values['i-approve-live-model'],
    '真实 Electron + Magpie 只允许在本地有人值守并明确传入 --i-approve-live-model 时运行。',
  );
  requireResult(
    Object.hasOwn(scenarios, values.scenario),
    '指定一个有效的 --scenario。',
  );
  requireResult(
    values.output?.trim(),
    '必须用 --output 指定一个尚不存在的输出目录。',
  );
  const timeout = Number(values['timeout-ms']);
  requireResult(
    Number.isInteger(timeout) && timeout >= 1000 && timeout <= 180000,
    '--timeout-ms 必须为 1000–180000 的整数。',
  );
  return {
    scenario: values.scenario,
    output: path.resolve(values.output),
    approve: values['approve-fixture-changes'],
    timeout,
  };
}

const known = (value, allowed) => (allowed.includes(value) ? value : undefined);
const tools = [
  'get_state',
  'inspect',
  'read_guide',
  'execute',
  'review',
  'rehearse',
];
const views = [
  'outline',
  'search',
  'detail',
  'sources',
  'bindings',
  'rule_scope',
  'impact',
  'relationships',
  'topology',
  'report',
  'openapi',
  'implementation',
  'next_hops',
  'operation',
  'pending',
  'decision',
  'replay',
  'what_if',
  'preview',
  'apply',
  'repair',
];
const outcomes = [
  'ok',
  'gaps',
  'previewed',
  'committed',
  'unchanged',
  'needs_facts',
  'needs_approval',
  'invalid',
  'denied',
  'stale',
  'unknown',
  'invalid_arguments',
  'duplicate_read',
  'duplicate_write',
  'draft_required',
  'stopped',
  'cancelled',
  'failed',
];
const reasons = [
  'facts',
  'invalid',
  'approval',
  'stale',
  'unknown',
  'denied',
  'failed',
];
const codes = new Set(
  `
AI_NOT_CONFIGURED SOURCE_CHANGED baseline.changed cursor.expired grant.revoked guide.not_found operation.invalid
proposal.expired proposal.rejected proposal.unavailable publication.failed publication.revoked
publication.rolled_back reference.expired reference.invalid review.unavailable scope.denied selection.stale
source.changed view.unavailable workspace.unknown persistence.recovered persistence.reread model.strict
entitlement_policy_missing input_missing rehearsal.entitlement_policy_missing rehearsal.role.forbidden
rehearsal.actor_missing rehearsal.input_missing rehearsal.resource.missing rehearsal.execution_failed rehearsal.invalid_model
rehearsal.replay rehearsal.failed rehearsal.blocked rehearsal.unavailable verification.unavailable
context_overflow output_truncated host_error incomplete invalid_answer invalid_arguments invalid_response needs_approval needs_facts
no_new_evidence permission provider_error read_denied read_failed repair_stalled
selection_conflict unknown_tool write_unknown shape citation unsupported
answer.shape answer.citation answer.unsupported entity.contextRoots.required entity.referenced
field.duplicate field.unknown identity.ambiguous limit.source missing_as_of missing_evidence
participant.notFound patch.count patch.find patch.matches patch.version repair.notUnique role.notFound
story.return unbound_story syntax.statement syntax.character syntax.string name.forward name.duplicate name.unbound
assumption.invalid attribute.capabilitySource.role attribute.capabilitySource.unresolved builtin.arity builtin.unknown capability.operations.empty capability.outputs.empty
channel.kind channel.subject confirmation.callback context.kind deadline.duration deadline.source dispute.invalid duration.overflow
field.identity field.invalid flow.notFound limit.capability_fields limit.rule money.currency name.reserved name.unknown number.overflow relationship.kind
resource.roles role.capability.duplicate role.kind roleify.socket rule.change.empty rule.collection rule.confirmation
rule.constant rule.context rule.counterexample.duplicate rule.counterexample.step rule.counterexample.subject rule.counterexamples rule.counterexamples.kind
rule.course rule.cycle rule.expression rule.field rule.kind rule.percentage rule.trigger rule.type
story.anchor story.binding story.clock story.context story.cycle story.deniedActors story.dependency story.duplicate story.entitlement story.expose story.fork story.input story.kind
story.operation story.order story.overrides story.prefix story.prerequisite story.provenance story.queryParams story.readKind story.scene story.scope story.slot story.slotInput story.stepId
story.stepNotFound story.value story.variationKind story.workObject type.arithmetic type.boolean type.businessStory type.effect type.entity type.fact type.field type.flow type.integer type.list
type.money type.record type.rule type.systemStory type.text
story.input.required story.observation.required story.permissionConflict story.reference story.reviewReference story.shape
base.stale change.conflict change.new confirmation.intermediate contract.roles field.empty limit.collection limit.depth limit.operations limit.statements
name.duplicateField relationship.endpoint relationship.notFound representation.assignment representation.notFound representation.unconfirmed request.basis request.roles
resource.parent role.context role.foreign rule.invalid rule.notFound story.empty syntax.binary syntax.expression syntax.identifier syntax.import syntax.number syntax.token type.evidence
deadline.basis assumption.pending grant.invalid operation.capacity operation.expired operation.reused operation.subject operation.unavailable
entity.category entity.channelEntry.subject entity.channelRound.unreachable entity.contextRef.forbidden entity.contextRef.missing entity.contextRef.notContext
entity.contextRef.unresolved entity.contextRoots.contractCount entity.contextRoots.foreign entity.contractRoot.required entity.domainHierarchy.ambiguousParent entity.domainHierarchy.cycle
entity.domainHierarchy.unrooted entity.evidenceContext.kind entity.fulfillmentContract.required entity.fulfillmentPair.required entity.kind entity.participantParty.contextKind
entity.preContract.entryPlacement entity.responsibleRole.foreign entity.responsibleRole.notPartyRole entity.responsibleRole.unresolved entity.roleContext.kind entity.roleRefs.count
entity.roleRefs.foreign entity.roleRefs.notPartyRole entity.roleRefs.unresolved entity.roleResponsibility.forbidden entity.shape entity.unknownField evidence.issuer
role.capability.forbidden role.capability.required role.capability.storyStateChange role.forbidden rule.binding.noSource rule.binding.unresolved rule.contextRef.unresolved
rule.counterexample.forbiddenInput rule.counterexample.unresolved rule.derivation.context rule.derivation.mismatch rule.duplicate rule.resultType rule.shape rule.target.forbidden
rule.target.required rule.target.unresolved rule.trigger.forbidden rule.trigger.invalidEvent rule.trigger.requestForbidden rule.trigger.requestRequired rule.trigger.required rule.trigger.unresolved
`
    .trim()
    .split(/\s+/),
);
const safeCode = (value) =>
  value === undefined ? undefined : codes.has(value) ? value : 'unlisted';
const count = (value) => (Array.isArray(value) ? value.length : 0);
const numericFields = ['quantity', 'unit_price', 'total_amount'];
const fieldName = (field) =>
  typeof field === 'string'
    ? known(field.replace(/^values\./, ''), numericFields)
    : undefined;
const selectionOf = (selection) =>
  selection?.flowId === flow
    ? {
        flow,
        step:
          known(selection.stepRef, [`${flow}#signed`, requested, confirmed]) ??
          (selection.stepRef ? 'other' : 'none'),
      }
    : undefined;
const changeFields = [
  'steps',
  'entity',
  'rootRefs',
  'quantity',
  'values.quantity',
];
const safeDiff = (diff) =>
  (diff ?? []).map(({ kind, field, ref }) => ({
    kind: known(kind, ['added', 'updated', 'removed']),
    field: known(field, changeFields) ?? 'other',
    target: known(ref?.kind, ['story', 'step', 'entity', 'context']) ?? 'other',
  }));

// Do not serialize the envelope, free text, ref IDs, tool args/results, or model values.
export function projectEvent(event) {
  switch (event.kind) {
    case 'task.started':
      return {
        mode: known(event.mode, ['R', 'W']),
        selection: selectionOf(event.selection),
      };
    case 'task.activity':
      return {
        phase: known(event.phase, ['tool', 'validation', 'answer']),
        status: known(event.status, ['started', 'completed', 'failed']),
        tool: event.toolName && (known(event.toolName, tools) ?? 'unlisted'),
        view: event.view && (known(event.view, views) ?? 'unlisted'),
        outcome:
          event.outcome && (known(event.outcome, outcomes) ?? 'unlisted'),
        category: known(event.category, ['read', 'write', 'check', 'delivery']),
        itemCount: event.items?.length,
        durationMs: event.durationMs,
      };
    case 'source.resolved':
      return {
        sources: event.sources.map(({ field, location, jump }) => ({
          field: fieldName(field) ?? 'other',
          location: known(location?.kind, [
            'step',
            'flow',
            'entity',
            'rule',
            'fixture',
          ]),
          selection: selectionOf(location),
          jump: jump === true,
        })),
      };
    case 'draft.checked':
      return {
        changes: safeDiff(event.diff),
        gaps: event.gaps.map(({ code }) => safeCode(code)),
        approvals: count(event.requiredApprovals),
      };
    case 'task.blocked':
      return {
        reason: known(event.reason, reasons) ?? 'unlisted',
        code: safeCode(event.code),
        diagnostics: event.diagnostics?.map(({ code, line, column }) => ({
          code: safeCode(code),
          line: Number.isSafeInteger(line) ? line : undefined,
          column: Number.isSafeInteger(column) ? column : undefined,
        })),
        questions: count(event.questions),
        candidates: count(event.candidates),
        proposal: event.proposal && {
          facts: count(event.proposal.facts),
          changes: safeDiff(event.proposal.diff),
        },
        canVerify: !!event.operationRef,
      };
    case 'model.committed':
      return {
        changes: count(event.changes),
        storyChanges: event.storyChanges && {
          businessStories: event.storyChanges.businessStories,
          domainStories: event.storyChanges.domainStories,
          fulfillmentStories: event.storyChanges.fulfillmentStories,
          operations: event.storyChanges.operations,
        },
        checks: event.checks.map(({ code, passed }) => ({
          code: safeCode(code),
          passed,
        })),
      };
    case 'rehearsal.finished':
      return {
        mode: known(event.mode, ['replay', 'what_if']),
        passed: event.passed,
        compiledCount: event.compiledCount,
        totalCount: event.totalCount,
        gaps: event.gaps.map(({ code }) => safeCode(code)),
      };
    case 'task.finished':
      return {
        status: known(event.status, [
          'completed',
          'blocked',
          'cancelled',
          'failed',
        ]),
        saved: event.saved,
        verified: event.verified,
        hasAnswer: !!event.answer,
        unresolved: count(event.unresolved),
      };
    default:
      return undefined;
  }
}

async function watch(page, report) {
  const records = [];
  const tasks = new Map();
  const turns = new Map();
  const activities = new Map();
  let wake;
  const alias = (ids, id) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id);
  };
  const start = performance.now();
  await page.exposeBinding('__evidenceRecordingEvent', ({ frame }, raw) => {
    if (frame !== page.mainFrame()) return;
    const event = raw.type === 'modeling' ? raw.data?.event : undefined;
    const meta = event && projectEvent(event);
    if (meta) {
      report.events.push({
        seconds: +((performance.now() - start) / 1000).toFixed(3),
        kind: event.kind,
        sequence: event.sequence,
        task: alias(tasks, event.taskId),
        turn: alias(turns, event.turnId),
        revision: event.base?.revision,
        activity: event.activityId && alias(activities, event.activityId),
        ...meta,
      });
      records.push(event);
    } else if (raw.type === 'disconnected' || raw.type === 'failed') {
      const kind = `runtime.${raw.type}`;
      report.events.push({ kind });
      records.push({ kind, taskId: raw.taskId });
    } else return;
    wake?.();
  });
  const subscribe = () =>
    page.evaluate(() => {
      window.__evidenceRecordingUnsubscribe =
        window.evidenceAPI.projects.onRuntimeEvent((raw) => {
          // Streaming drafts aren't terminal evidence. Never send their text over CDP.
          const kind = raw.type === 'modeling' && raw.data?.event?.kind;
          if (kind === 'assistant.draft') return;
          if (kind || raw.type === 'disconnected' || raw.type === 'failed')
            void window.__evidenceRecordingEvent(raw).catch(() => undefined);
        });
    });
  await subscribe();
  function wait(index, predicate, timeout, signal, label, taskId) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => fail(`等待 ${label} 超时；没有重发操作。`),
        timeout,
      );
      const closed = () => fail('Electron 编辑器已关闭。');
      const aborted = () => fail('录制已中止；没有重发操作。');
      const cleanup = () => {
        clearTimeout(timer);
        page.off('close', closed);
        signal.removeEventListener('abort', aborted);
        wake = undefined;
      };
      const fail = (message) => {
        cleanup();
        reject(new RunFailure(message));
      };
      wake = () => {
        while (index < records.length) {
          const event = records[index++];
          if (
            event.kind === 'runtime.disconnected' ||
            (event.kind === 'runtime.failed' &&
              taskId &&
              event.taskId === taskId)
          ) {
            fail('运行时断开或拒绝了任务；没有重发操作。');
            return;
          }
          if (predicate(event)) {
            cleanup();
            resolve(event);
            return;
          }
        }
      };
      page.once('close', closed);
      signal.addEventListener('abort', aborted, { once: true });
      if (page.isClosed()) closed();
      else if (signal.aborted) aborted();
      else wake();
    });
  }
  return {
    records,
    wait,
    subscribe,
    turn: (event) => alias(turns, event.turnId),
    async stop() {
      if (!page.isClosed())
        await page.evaluate(() => window.__evidenceRecordingUnsubscribe());
    },
  };
}

// The shared HTTP fixture uses API names as display labels. Give only this
// recording's copy business names before opening it or taking the baseline.
async function preparePurchaseExample(workspace) {
  const title = '签约和支付货款';
  const names = {
    id: '单号',
    signed_at: '签约时间',
    started_at: '申请时间',
    expired_at: '付款期限',
    quantity: '数量',
    unit_price: '单价',
    confirmed_at: '确认时间',
    total_amount: '货款总额',
    note: '备注',
  };
  for (const file of [
    'model.json',
    storyFile,
    'rules/rule--total-amount.json',
    'entities/evidence-contract--agreement.json',
    'entities/evidence-fulfillment-request--payment.json',
    'entities/evidence-fulfillment-confirmation--payment.json',
  ]) {
    const target = path.join(workspace, '.evidence/model', file);
    const item = JSON.parse(await readFile(target, 'utf8'));
    if (item.type === 'fm_model') item.name = '采购付款';
    if (file === storyFile) item.title = title;
    if (item.type === 'rule') {
      item.label = '货款总额';
      item.description = '按申请单上的数量和单价计算货款。';
    }
    for (const field of item.attributes ?? []) {
      if (Object.hasOwn(names, field.name)) {
        field.label = names[field.name];
        field.meaning = field.label;
      }
    }
    await writeFile(target, JSON.stringify(item, null, 2) + '\n');
  }
}

function withUpdatedQuantity(steps) {
  const index = steps?.findIndex(({ id }) => id === 'requested');
  const step = steps?.[index];
  if (
    (step?.sequence ?? index + 1) !== 2 ||
    step.values?.quantity !== 10 ||
    step.values.unit_price !== 50
  )
    return;
  return steps.with(index, {
    ...step,
    values: { ...step.values, quantity: 12 },
  });
}

export function isQuantityProposal(proposal, story) {
  const steps = withUpdatedQuantity(story?.steps);
  const [change] = proposal.diff;
  return (
    !!steps &&
    !proposal.facts?.length &&
    proposal.diff.length === 1 &&
    change.kind === 'updated' &&
    change.ref.kind === 'story' &&
    change.field === 'steps' &&
    same(change.before, story.steps) &&
    same(change.after, steps)
  );
}

export function isPartyProposal(proposal, before) {
  if (proposal.facts?.length || proposal.diff.length !== 2) return false;
  const party = proposal.diff.find(
    (change) =>
      change.kind === 'added' &&
      change.ref.kind === 'entity' &&
      change.field === 'entity',
  );
  const roots = proposal.diff.find(
    (change) =>
      change.kind === 'updated' &&
      change.ref.kind === 'context' &&
      change.field === 'rootRefs',
  );
  const org = before.files.get(orgFile)?.value;
  return (
    party?.after?.label === partyLabel &&
    party.after.category === 'participant' &&
    party.after.kind === 'party' &&
    same(roots?.before, org.rootRefs) &&
    Array.isArray(roots?.after) &&
    roots.after.length === org.rootRefs.length + 1 &&
    same(roots.after.slice(0, -1), org.rootRefs) &&
    /^[0-9a-f-]{36}$/i.test(roots.after.at(-1)) &&
    ![...before.files.values()].some(
      ({ value }) => value?.id === roots.after.at(-1),
    )
  );
}

const unchangedExcept = (before, after, except) =>
  [...before.files].every(([file, saved]) => {
    const current = after.files.get(file);
    if (except.includes(file) || current?.digest === saved.digest) return true;
    if (!saved.value || !current?.value) return false;
    const normalized = normalizedFacts({
      before: saved.value,
      after: current.value,
    });
    return same(normalized.before, normalized.after);
  });
const amount = (disk) =>
  disk.files.get(storyFile)?.value?.steps.find(({ id }) => id === 'requested')
    ?.values;

function quantityOnly(before, after) {
  const story = before.files.get(storyFile)?.value;
  const steps = withUpdatedQuantity(story?.steps);
  return (
    !!steps &&
    before.files.size === after.files.size &&
    unchangedExcept(before, after, [storyFile]) &&
    same(after.files.get(storyFile)?.value, { ...story, steps })
  );
}

function partyOnly(before, after) {
  if (
    after.files.size !== before.files.size + 1 ||
    !unchangedExcept(before, after, [orgFile])
  )
    return false;
  const [[file, added]] = [...after.files].filter(
    ([file]) => !before.files.has(file),
  );
  const party = added.value;
  const org = before.files.get(orgFile).value;
  return (
    file.startsWith('entities/') &&
    party?.type === 'entity' &&
    party.category === 'participant' &&
    party.kind === 'party' &&
    party.label === partyLabel &&
    party.contextRef === org.id &&
    typeof party.id === 'string' &&
    ![...before.files.values()].some(({ value }) => value?.id === party.id) &&
    same(after.files.get(orgFile)?.value, {
      ...org,
      rootRefs: [...org.rootRefs, party.id],
    })
  );
}

function newDomainOnly(before, after) {
  if (
    after.files.size !== before.files.size + 2 ||
    !unchangedExcept(before, after, [])
  )
    return false;
  const added = [...after.files]
    .filter(([file]) => !before.files.has(file))
    .map(([, entry]) => entry.value);
  const domain = added.find(
    (item) => item?.category === 'context' && item.kind === 'domain',
  );
  const lab = added.find(
    (item) => item?.category === 'participant' && item.kind === 'party',
  );
  return (
    domain?.label === domainLabel &&
    lab?.label === labLabel &&
    !!domain.id &&
    !!lab.id &&
    lab.contextRef === domain.id &&
    same(domain.rootRefs, [lab.id])
  );
}

function verifyLease(disk) {
  const facts = [...disk.files.values()].map((entry) => entry.value);
  const entities = facts.filter((f) => f?.type === 'entity');
  const edges = facts.filter((f) => f?.type === 'relationship');
  const stories = facts.filter(
    (f) =>
      f?.type === 'fulfillment_story' &&
      f.steps.some((s) => s.operation === 'issue'),
  );
  const find = (category, label) =>
    entities.find((e) => e.category === category && e.label === label);
  const domain = find('context', '天文观测'),
    context = find('context', '设备租赁');
  const buyer = find('role', '承租方'),
    seller = find('role', '出租方');
  const club = find('participant', '星野社'),
    shop = find('participant', '远山器材'),
    scope = find('participant', '天文望远镜');
  const agreement = find('evidence', '望远镜租赁协议');
  const edge = (kind, a, b) =>
    edges.some(
      (e) => e.kind === kind && e.sourceRef === a.id && e.targetRef === b.id,
    );
  const [story] = stories;
  const step = story?.steps?.[0];
  return (
    entities.length === 8 &&
    edges.length === 3 &&
    domain?.kind === 'domain' &&
    context?.kind === 'contract' &&
    agreement?.kind === 'contract' &&
    club?.kind === 'party' &&
    shop?.kind === 'party' &&
    scope?.kind === 'thing' &&
    [club, shop, scope].every((e) => e.contextRef === domain.id) &&
    [buyer, seller, agreement].every((e) => e?.contextRef === context.id) &&
    same(agreement.roleRefs, [buyer.id, seller.id]) &&
    edge('plays_role', club, buyer) &&
    edge('plays_role', shop, seller) &&
    edge('references', agreement, scope) &&
    stories.length === 1 &&
    story.title === '社团租用望远镜' &&
    story.contextRef === context.id &&
    story.steps.length === 1 &&
    step.operation === 'issue' &&
    step.actorRef === buyer.id &&
    step.targetActorRef === seller.id &&
    step.evidenceRef === agreement.id &&
    step.activity.includes('签') &&
    Date.parse(step.asOf) === Date.parse('2026-12-01T09:00:00+08:00')
  );
}

const fieldSteps = {
  quantity: requested,
  unit_price: requested,
  total_amount: confirmed,
};
function verifyAnswer(messages, finished, expected) {
  const text = (finished.answer ?? '')
    .normalize('NFKC')
    .replace(/(?<=\d),(?=\d{3}\b)/g, '');
  const numbers = new Set((text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  const sources = messages.flatMap((event) =>
    event.kind === 'source.resolved' &&
    event.base.revision === finished.base.revision
      ? event.sources
      : [],
  );
  const evidence = (field, value) =>
    sources.find(
      (source) =>
        source.jump &&
        source.location?.flowId === flow &&
        source.location.stepRef === fieldSteps[field] &&
        fieldName(source.field) === field &&
        (source.value === value || source.value === String(value)) &&
        finished.cited?.some(
          (c) => c.ref.id === source.ref.id && c.field === source.field,
        ),
    );
  return Object.entries(expected).every(([field, value]) => {
    if (!numbers.has(value)) return false;
    if (evidence(field, value)) return true;
    if (field !== 'total_amount') return false;
    const quantity = evidence('quantity', value / 50),
      price = evidence('unit_price', 50);
    return !!quantity && !!price && quantity.ref.id === price.ref.id;
  });
}

export function matchesVisibleAnswer(rendered, { answer, citationMarks }) {
  let offset = 0;
  let cited = '';
  for (const { end, sources } of citationMarks ?? []) {
    // Event offsets are UTF-16 positions in the already substituted answer.
    cited += answer.slice(offset, end);
    for (const source of sources) cited += `[${source}]`;
    offset = end;
  }
  const visibleText = (text) =>
    text.normalize('NFKC').replace(/[\s`*_#>~-]+/gu, '');
  return visibleText(rendered) === visibleText(cited + answer.slice(offset));
}

export function matchesVisibleCommands(rendered, items) {
  if (rendered.length !== items.length) return false;
  const expected = new Map();
  for (const { label, detail } of items) {
    const title = detail ? `${label} · ${detail}` : label;
    expected.set(title, (expected.get(title) ?? 0) + 1);
  }
  for (const title of rendered) {
    const remaining = expected.get(title);
    if (!remaining) return false;
    expected.set(title, remaining - 1);
  }
  return true;
}

function activityRow(page, title, status) {
  return page
    .locator(`[data-slot="modeling-activity"][data-status="${status}"]`)
    .filter({ has: page.getByText(title, { exact: true }) });
}

const fullReplay = (event) =>
  event.kind === 'rehearsal.finished' &&
  event.mode === 'replay' &&
  event.passed &&
  event.compiledCount === 3 &&
  event.totalCount === 3;

async function selectSavedStory(page, disk, classroom) {
  if (classroom) {
    const { story, operations } = xiqiao(disk);
    await enterBusiness(page);
    const nav = page.getByRole('region', { name: '业务故事导航' });
    await button(nav, story.title).click();
    const reading = page.getByRole('region', { name: '业务故事复述' });
    await reading.locator('[data-story-timeline]').waitFor();
    await enterEngineering(page);
    for (const name of ['领域故事', '履约故事']) {
      const group = await expandNavigatorGroup(page, name);
      await group.waitFor();
    }
    return { id: story.id, steps: operations.length };
  }
  await enterEngineering(page);
  const lease = [...disk.sources.values()].find(
    (s) => s.type === 'fulfillment_story' && s.title === '社团租用望远镜',
  );
  const nav = await expandNavigatorGroup(page, '履约故事');
  await button(nav, lease.title).click();
  const detail = page.getByRole('region', { name: '履约故事详情' });
  await detail.getByRole('heading', { name: lease.title, level: 1 }).waitFor();
  await detail.getByRole('button', { name: /签.*POST \// }).waitFor();
  return { id: lease.id, steps: lease.steps.length };
}

async function coldOpen(output, report, signal) {
  const classroom = report.scenario === 'xiqiao';
  await withRecordingTemp(async (temp) => {
    const workspace = path.join(temp, report.project);
    await cp(path.join(output, report.project), workspace, { recursive: true });
    const disk = await snapshot(workspace, signal);
    const grant = classroom
      ? path.join(temp, 'simulated-read.json')
      : undefined;
    if (grant) await authorizeClassroom(workspace, disk, grant);
    await withDesktop(
      signal,
      async ({ dashboard, appDigest }) => {
        requireResult(appDigest === report.appDigest, '重开时应用构建已变化。');
        const page = await openEditor(dashboard, workspace);
        await selectSavedStory(page, disk, classroom);
        await page.screenshot({ path: path.join(output, 'cold-reopened.png') });
        report.screenshots.push('cold-reopened.png');
      },
      undefined,
      temp,
      grant,
    );
    const reopened = await snapshot(workspace, signal);
    report.coldReopened =
      reopened.digest === report.finalDigest &&
      (classroom ? !!xiqiao(reopened) : verifyLease(reopened));
    requireResult(report.coldReopened, '冷启动后模型与保存的原件不一致。');
  });
}

async function perform({
  page,
  workspace,
  report,
  config,
  signal,
  journal,
  verifyPublication,
  grant,
}) {
  const region = page.getByRole('region', { name: 'AI 指令', exact: true });
  const thread = region.getByRole('region', {
    name: '画布 AI 对话',
    exact: true,
  });
  const assistant = thread.locator('[data-role="assistant"]').last();
  const timelines = assistant.locator('[data-modeling-timeline]');
  const screenshot = async (name) => {
    await page.screenshot({
      path: path.join(config.output, `${name}.png`),
      timeout: 4000,
    });
    report.screenshots.push(`${name}.png`);
  };
  const inspectDisk = () => snapshot(workspace, signal);
  const initial = await inspectDisk();
  report.initialDigest = initial.digest;
  const renovation = config.scenario === 'renovation';
  const classroom = config.scenario === 'xiqiao';
  const blank = report.fixture === 'blank';
  if (blank) {
    report.startedEmpty =
      initial.files.size === 1 && initial.files.has('model.json');
    requireResult(report.startedEmpty, '空白工程应只有 model.json。');
  } else if (!renovation)
    requireResult(
      amount(initial)?.quantity === 10 && amount(initial)?.unit_price === 50,
      '隔离夹具的数量或单价与场景不符。',
    );
  let disk = initial;
  const defaultSelection = [
    'blank',
    'xiqiao',
    'new-domain',
    'choices',
    'default',
    'add-party',
    'party-proposal',
    'renovation',
  ].includes(config.scenario);
  const proposalOnly = config.scenario.endsWith('-proposal');
  report.stage = 'select';
  if (defaultSelection) await enterEngineering(page);
  else {
    const flows = await openFulfillmentNavigation(page);
    const step = flows
      .getByRole('region', { name: '当前流程步骤', exact: true })
      .getByRole('button', { name: /^货款支付申请/ });
    await step.click();
  }
  const expand = button(region, '展开对话');
  if (await expand.isVisible()) await expand.click();
  await thread.waitFor();
  const focus = blank
    ? thread
    : thread
        .getByText(
          renovation
            ? /装修服务合同 · 第 1 步/
            : defaultSelection
              ? /采购协议 · 第 1 步/
              : /货款支付申请 · 第 2 步/,
        )
        .first();
  await focus.waitFor();
  await screenshot('selection');

  async function turn(
    name,
    { mode = 'R', expected, write, action, clarify = false, previous } = {},
  ) {
    report.stage = name;
    const receipt = { name, mode };
    report.turns.push(receipt);
    const before = disk;
    const first = journal.records.length;
    const wait = (index, fn, label, task) =>
      journal.wait(index, fn, config.timeout, signal, label, task);
    const marker = () => journal.records.length;
    let started, finished;
    try {
      await focus.waitFor();
      const radio = region.getByRole('radio', {
        name: mode === 'R' ? '仅讨论' : '编辑模型',
        exact: true,
      });
      if ((await radio.getAttribute('aria-checked')) !== 'true')
        await radio.click();
      if (action) await action();
      else {
        await region
          .getByRole('textbox', { name: '业务场景', exact: true })
          .fill(prompts[name]);
        await delay(1100);
        signal.throwIfAborted();
        await button(region, '发送').click();
        report.submittedPrompts++;
      }
      started = await journal.wait(
        first,
        (e) => e.kind === 'task.started',
        Math.min(config.timeout, 10000),
        signal,
        `${name} task.started`,
      );
      receipt.turn = journal.turn(started);
      const matches = (e) =>
        e.kind === 'task.finished' &&
        e.taskId === started.taskId &&
        e.turnId === started.turnId;
      const terminal = async (index) => {
        const result = await wait(
          index,
          matches,
          `${name} task.finished`,
          started.taskId,
        );
        ({
          status: receipt.status,
          saved: receipt.saved,
          verified: receipt.verified,
        } = projectEvent(result));
        return result;
      };
      finished = await terminal(first);
      await button(thread, '停止任务').waitFor({ state: 'hidden' });
      const messages = () =>
        journal.records
          .slice(first)
          .filter(
            (e) => e.taskId === started.taskId && e.turnId === started.turnId,
          );
      const block = messages().findLast((e) => e.kind === 'task.blocked');
      receipt.selectionMatches = blank
        ? started.mode === mode &&
          (!started.selection ||
            (classroom && before.sources.has(started.selection.flowId)))
        : renovation
          ? started.mode === mode && !!started.selection?.stepRef
          : started.mode === mode &&
            started.selection?.flowId === flow &&
            (defaultSelection
              ? started.selection.stepRef === `${flow}#signed`
              : started.selection.stepRef === requested);
      requireResult(
        receipt.selectionMatches,
        '运行时收到的选区或权限与界面场景不一致。',
      );
      if (classroom) {
        receipt.freshTask = !journal.records
          .slice(0, first)
          .some(
            (event) =>
              event.taskId === started.taskId ||
              event.turnId === started.turnId,
          );
        requireResult(
          receipt.freshTask,
          '本轮未获得独立的新任务，未继续提交。',
        );
      }
      if (previous) {
        receipt.sameTask =
          started.taskId === previous.taskId &&
          started.turnId !== previous.turnId;
        requireResult(receipt.sameTask, '同一选区的追问没有沿用原任务。');
      }
      if (write && finished.status === 'blocked' && block?.proposal) {
        requireResult(
          write !== 'domain' && !blank,
          '新增操作意外要求审批；不自动授权。',
        );
        await button(region, '批准本次修改').waitFor({ timeout: 5000 });
        await delay(1100);
        await screenshot(`${name}-proposal`);
        const proposedDisk = await inspectDisk();
        receipt.diskUnchangedBeforeApproval =
          proposedDisk.digest === before.digest;
        requireResult(
          receipt.diskUnchangedBeforeApproval,
          '批准前磁盘已变化。',
        );
        requireResult(
          !block.proposal.facts?.length,
          '需要人工核对经办授权事实；脚本未确认。',
        );
        // Proposal diffs use the runtime projection; saved changes are checked
        // separately against the fulfillment source file.
        const matches =
          write === 'quantity'
            ? isQuantityProposal(
                block.proposal,
                await page.evaluate(
                  async ({ root, id }) => {
                    const result =
                      await window.evidenceAPI.projects.inspectDisk(root);
                    if (!result.success) throw Error(result.error);
                    return result.document.stories.find(
                      (story) => story.id === id,
                    );
                  },
                  { root: workspace, id: flow },
                ),
              )
            : isPartyProposal(block.proposal, before);
        requireResult(
          matches,
          '提案差异未证明只包含本场景允许的夹具变更；未打开批准框。',
        );
        receipt.proposalMatches = true;
        if (proposalOnly) {
          const pending = messages().find(
            (e) => e.kind === 'task.activity' && e.outcome === 'needs_approval',
          );
          requireResult(
            pending?.items?.some((item) => item.category === 'write'),
            '未收到包含待写入命令的审批计划。',
          );
          const row = activityRow(
            page,
            `${pending.label} · ${pending.detail ?? '等待批准'}`,
            'warn',
          );
          const group = timelines.filter({ has: row }).last();
          const summary = group.getByRole('button', {
            name: '查看建模过程',
            exact: true,
          });
          await summary.waitFor({ timeout: 5000 });
          requireResult(
            (await summary.getAttribute('aria-expanded')) === 'false',
            '待审批的建模过程未默认折叠。',
          );
          await summary.click();
          const plan = group.locator(row).first();
          await plan.waitFor({ timeout: 3000 });
          requireResult(
            (await plan.getAttribute('data-write-result')) === 'pending' &&
              (await assistant
                .getByRole('region', { name: /^已保存版本 \d+$/ })
                .count()) === 0,
            '待审批计划被计为已保存。',
          );
          await summary.scrollIntoViewIfNeeded();
          await delay(750);
          await screenshot(`${name}-activity`);
          requireResult(
            !finished.saved &&
              !messages().some((e) => e.kind === 'model.committed'),
            '未批准的修改不应产生正式回执。',
          );
          return { started, replay: false };
        }
        requireResult(
          config.approve,
          '提案等待人工批准；未提供 --approve-fixture-changes。',
        );
        const next = marker();
        receipt.nativeApprovalRequested = true;
        console.error(
          `${name}：请核对原生确认框，并亲自点击“批准并保存”；脚本不会确认原生对话框。`,
        );
        await button(region, '批准本次修改').click();
        finished = await terminal(next);
      }
      requireResult(!proposalOnly, '未取得指定修改的待批准提案。');
      if (write && finished.status === 'blocked') {
        const unresolved = messages().findLast(
          (e) => e.kind === 'task.blocked',
        );
        if (unresolved?.reason === 'unknown' && unresolved.operationRef) {
          await screenshot(`${name}-unknown`);
          const next = marker();
          receipt.checkedOriginalOperation = true;
          await button(region, '查证原操作').click();
          finished = await terminal(next);
        }
      }
      const events = messages();
      const commits = events.filter(
        (event) => event.kind === 'model.committed',
      );
      if (write) {
        if (blank) receipt.storyChanges = commits[0]?.storyChanges;
        receipt.singleVerifiedCommit =
          finished.saved &&
          commits.length === 1 &&
          commits[0].base.revision > started.base.revision &&
          ['persistence.reread', 'model.strict'].every((code) =>
            commits[0].checks.some((check) => check.code === code),
          ) &&
          commits[0].checks.every((check) => check.passed);
      } else {
        receipt.noWrite =
          !finished.saved &&
          commits.length === 0 &&
          (clarify ||
            !events.some(
              (event) =>
                event.kind === 'task.activity' && event.toolName === 'execute',
            ));
      }
      const failure = events.findLast(
        (e) => e.kind === 'task.blocked' && e.reason === 'failed',
      );
      if (blank && block?.reason === 'facts' && !finished.saved)
        throw new RunFailure(
          '需要补充业务事实；未确认付款或授权，也未代为提交。',
        );
      if (failure && finished.status !== 'completed')
        throw new RunFailure(`本轮核对中断：${safeCode(failure.code)}。`);
      if (blank && finished.status === 'blocked' && !finished.saved) {
        const last = events.findLast((e) => e.kind === 'task.blocked');
        const diagnostic = last?.diagnostics?.[0];
        const reason = diagnostic
          ? `${safeCode(diagnostic.code)}（第 ${diagnostic.line} 行）`
          : last && projectEvent(last).reason;
        throw new RunFailure(`本轮未保存：${reason ?? 'blocked'}。`);
      }
      if (expected)
        receipt.answeredFromCurrentSources =
          finished.status === 'completed' &&
          verifyAnswer(events, finished, expected);
      if (clarify) {
        receipt.askedForFacts =
          (finished.status === 'blocked' &&
            events.some(
              (e) =>
                e.kind === 'task.blocked' &&
                e.reason === 'facts' &&
                count(e.questions) > 0,
            )) ||
          (['completed', 'blocked'].includes(finished.status) &&
            count(finished.unresolved) > 0 &&
            !events.some(
              (e) => e.kind === 'task.blocked' && e.reason !== 'facts',
            ));
      }
      if (finished.answer) {
        const answer = assistant.locator('[data-slot="answer-text"]').last();
        await answer.waitFor({ timeout: 5000 });
        receipt.answerVisible = matchesVisibleAnswer(
          await answer.innerText(),
          finished,
        );
        requireResult(
          receipt.answerVisible,
          '界面中的正式正文与已核验的回答不一致。',
        );
      }
      if (renovation) {
        const originals = events.flatMap((e) =>
          e.kind === 'source.resolved' && e.base.digest === finished.base.digest
            ? e.sources
            : [],
        );
        const source = originals.find(
          (s) =>
            s.location?.stepRef === started.selection.stepRef &&
            s.field === 'values.work_scope' &&
            s.jump &&
            finished.cited?.some(
              (c) => c.ref.id === s.ref.id && c.field === s.field,
            ),
        );
        const facts = [...initial.files.values()].map((f) => f.value);
        const step = facts
          .find(
            (f) =>
              f?.type === 'fulfillment_story' &&
              f.id === started.selection.flowId,
          )
          ?.steps.find(
            (s) =>
              `${started.selection.flowId}#${s.id}` ===
                started.selection.stepRef &&
              s.values?.work_scope === source?.value,
          );
        const entity = facts.find(
          (f) => f?.type === 'entity' && f.id === step?.evidenceRef,
        );
        const label = entity?.attributes?.find(
          (a) => a.name === 'work_scope',
        )?.label;
        receipt.answeredFromCurrentSources =
          !!label &&
          source?.fieldLabel === label &&
          finished.status === 'completed' &&
          finished.answer?.includes(source.value);
        requireResult(
          receipt.answeredFromCurrentSources,
          '施工范围与实际原件或字段名不一致。',
        );
        const sourceLabel =
          source.title === label ? label : `${source.title} · ${label}`;
        const number =
          1 +
          finished.cited.findIndex(
            (citation) =>
              citation.ref.id === source.ref.id &&
              citation.field === source.field,
          );
        const escaped = sourceLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        await assistant
          .getByRole('region', { name: '来源', exact: true })
          .getByRole('button', {
            name: new RegExp(`^(?:\\[${number}\\]\\s*)?${escaped}$`, 'u'),
          })
          .waitFor({ timeout: 5000 });
        receipt.modelLabelVisible = true;
      }
      const candidates = block?.candidates ?? finished.candidates;
      if (name === 'choices')
        requireResult(candidates?.length >= 2, '未提供可选业务事实。');
      if (clarify && candidates?.length) {
        report.stage = 'edit-candidate';
        const input = region.getByRole('textbox', {
          name: '业务场景',
          exact: true,
        });
        const [candidate] = candidates;
        await button(region, candidate).click();
        await input.filter({ visible: true }).waitFor();
        await page.waitForFunction(
          (text) =>
            document.querySelector('textarea[aria-label="业务场景"]')?.value ===
            text,
          candidate,
          { timeout: 3000 },
        );
        const edited = `${candidate.replace(/[。！？]+$/u, '')}，我再跟他们确认一下。`;
        await input.fill(edited);
        await delay(500);
        requireResult(
          (await input.inputValue()) === edited &&
            journal.records
              .slice(first)
              .filter((e) => e.kind === 'task.started').length === 1,
          '候选项没有仅填入当前输入框。',
        );
        receipt.editableCandidate = true;
      }
      if (write && receipt.singleVerifiedCommit) {
        const card = thread.getByRole('region', {
          name: `已保存版本 ${commits[0].base.revision}`,
          exact: true,
        });
        await card.waitFor({ timeout: 5000 });
        await card.scrollIntoViewIfNeeded();
        receipt.savedCardVisible = true;
        await delay(1200);
      }
      if (
        [
          'payment',
          'default',
          'total',
          'renovation',
          'lease',
          'domain',
          'party',
        ].includes(name)
      ) {
        await enterBusiness(page);
        const verifyPlan = name === 'lease' || name === 'domain';
        const inspectPlan = verifyPlan || name === 'party';
        const activity = events.find(
          ({ kind, toolName, view, outcome, status, items, operationId }) => {
            if (kind !== 'task.activity' || !items?.length) return false;
            return inspectPlan
              ? toolName === 'execute' &&
                  receipt.singleVerifiedCommit &&
                  operationId === commits[0].operationId &&
                  ['committed', 'previewed', 'needs_approval'].includes(outcome)
              : view === 'sources' &&
                  status === 'completed' &&
                  (name !== 'total' ||
                    items.some((i) => i.detail?.includes('计算')));
          },
        );
        requireResult(
          activity,
          inspectPlan
            ? '未展示已提交的建模调整。'
            : '未展示实际读取的业务凭证和字段。',
        );
        const detail =
          activity.outcome === 'previewed' && inspectPlan
            ? '预检通过'
            : activity.outcome === 'needs_approval' && inspectPlan
              ? '已确认保存'
              : (activity.detail ?? (inspectPlan ? '已保存' : '已核对'));
        const title = `${activity.label} · ${detail}`;
        const row = activityRow(page, title, 'ok');
        const group = timelines.filter({ has: row }).last();
        const body = group.locator(row).first();
        const summary = group.getByRole('button', {
          name: inspectPlan ? '查看建模过程' : '查看核对过程',
          exact: true,
        });
        await summary.waitFor({ timeout: 5000 });
        requireResult(
          (await summary.getAttribute('aria-expanded')) === 'false',
          '任务结束后未默认折叠过程记录。',
        );
        await summary.click();
        if (inspectPlan) {
          await body.waitFor({ timeout: 3000 });
          requireResult(
            (await body.getAttribute('data-write-result')) === 'saved' &&
              receipt.savedCardVisible,
            '建模操作未关联到已查证的保存结果。',
          );
        }
        const commands = body.locator('[data-slot="modeling-command"]');
        if (verifyPlan) {
          const writes = activity.items.filter((i) => i.category === 'write');
          requireResult(writes.length >= 2, '未展开已提交的多项建模调整。');
          await commands.first().waitFor({ timeout: 3000 });
          requireResult(
            matchesVisibleCommands(
              await commands.allInnerTexts(),
              activity.items,
            ),
            '实际调整与保存的每个命令不一致。',
          );
          receipt.operatorCount = writes.length;
        } else if (!inspectPlan) {
          const card = body.getByRole('button', { name: title, exact: true });
          if ((await card.getAttribute('aria-expanded')) !== 'true')
            await card.click();
          await body.getByRole('list').waitFor({ timeout: 3000 });
          const contents = await body.innerText();
          for (const item of activity.items)
            requireResult(
              contents.includes(item.label) && contents.includes(item.detail),
              '读取记录缺少原件位置或字段结果。',
            );
          receipt.readFieldsVisible = activity.items.length;
        }
        requireResult(
          !/\b(?:inspect|read_guide|execute|get_state|src_\w+)\b/u.test(
            await group.innerText(),
          ),
          '业务视角泄露工具标识。',
        );
        const focusButton = button(region, '专注对话');
        const focused = await focusButton.isVisible();
        if (focused) await focusButton.click();
        await summary.scrollIntoViewIfNeeded();
        await delay(1200);
        await screenshot(`${name}-activity`);
        if (name === 'lease') {
          await commands.last().scrollIntoViewIfNeeded();
          await delay(800);
          await screenshot(`${name}-relationships`);
        }
        if (name === 'renovation') {
          await enterEngineering(page);
          await body
            .getByText(/inspect · sources · ok · \d+ ms/)
            .waitFor({ timeout: 3000 });
          await screenshot(`${name}-engineering`);
          await enterBusiness(page);
          await body.getByRole('list').waitFor({ timeout: 3000 });
          requireResult(
            !/inspect · sources/.test(await group.innerText()),
            '切回业务视角后仍显示工具名。',
          );
          receipt.lensSwitchVerified = true;
        }
        if (focused) await button(region, '返回剧本').click();
        if ((await summary.getAttribute('aria-expanded')) === 'true')
          await summary.click();
        requireResult(
          (await summary.getAttribute('aria-expanded')) === 'false',
          '未能折叠操作组。',
        );
        if (finished.answer)
          await assistant
            .locator('[data-slot="answer-text"]')
            .last()
            .scrollIntoViewIfNeeded();
        await enterEngineering(page);
      }
      await delay(1200);
      const replay = events.findLast((event) =>
        blank
          ? event.kind === 'rehearsal.finished' &&
            event.mode === 'replay' &&
            event.passed &&
            event.compiledCount === 1 &&
            event.totalCount === 1
          : fullReplay(event),
      );
      receipt.formalReplay =
        !!replay &&
        replay.base.revision === finished.base.revision &&
        finished.verified;
    } finally {
      disk = await inspectDisk();
      if (classroom && disk.digest !== before.digest) {
        const checkpoint = path.join(config.output, 'checkpoints', name);
        await cp(
          path.join(workspace, '.evidence/model'),
          path.join(checkpoint, '.evidence/model'),
          {
            recursive: true,
            filter: (file) =>
              path.basename(file) !== '.model.stage-transaction',
          },
        );
        receipt.checkpointVerified =
          (await snapshot(checkpoint)).digest === disk.digest;
        receipt.sourceCounts = disk.counts;
      }
      receipt.disk = {
        before: before.digest,
        after: disk.digest,
        matches: proposalOnly
          ? before.digest === disk.digest
          : write === 'quantity'
            ? quantityOnly(before, disk)
            : write === 'party'
              ? partyOnly(before, disk)
              : write === 'domain'
                ? newDomainOnly(before, disk)
                : write === 'lease'
                  ? verifyLease(disk)
                  : write === 'xiqiao'
                    ? receipt.checkpointVerified === true &&
                      disk.sources.size > 0
                    : before.digest === disk.digest,
      };
      if (!page.isClosed())
        await screenshot(name).catch(() => {
          receipt.screenshotUnavailable = true;
        });
      if (proposalOnly)
        requireResult(receipt.disk.matches, '待批准期间不应改动模型。');
    }
    requireResult(
      receipt.disk.matches,
      write
        ? '磁盘差异不是预期的唯一保存结果。'
        : '只读、回放或歧义场景改动了磁盘模型。',
    );
    requireResult(
      write ? receipt.singleVerifiedCommit : receipt.noWrite,
      write ? '未取得单次正式保存及其检查。' : '不应写入的回合尝试或报告写入。',
    );
    if (write && !blank)
      requireResult(
        finished.status === 'completed',
        '写入已核对，但对话未正常结束。',
      );
    if (expected)
      requireResult(
        receipt.answeredFromCurrentSources,
        '未从对应步骤的当前原件得到正确答案。',
      );
    if (clarify) requireResult(receipt.askedForFacts, '未追问缺失业务事实。');
    if (action)
      requireResult(
        finished.status === 'completed' && receipt.formalReplay,
        '正式全流程回放未通过。',
      );
    return { started, replay: receipt.formalReplay };
  }

  switch (config.scenario) {
    case 'xiqiao':
    case 'blank': {
      for (const name of classroom
        ? Object.keys(classroomPrompts)
        : ['lease']) {
        if (report.turns.length) {
          await button(region, '会话菜单').click();
          await page
            .getByRole('menuitem', { name: '新对话', exact: true })
            .click();
          await button(region, '会话菜单').waitFor({ state: 'hidden' });
        }
        if (classroom && name === 'access') {
          report.stage = 'simulation-read-grant';
          await page.keyboard.press('ControlOrMeta+E');
          await page
            .getByRole('button', { name: /^交付状态，/ })
            .filter({ hasText: '已同步' })
            .waitFor({ timeout: 60000 });
          await page.keyboard.press('Escape');
          await verifyPublication(workspace);
          await authorizeClassroom(workspace, disk, grant);
        }
        const before = disk;
        await turn(name, { mode: 'W', write: classroom ? 'xiqiao' : name });
        report.stage = 'story-sources';
        report.sourceCounts = disk.counts;
        const receipt = report.turns.at(-1);
        let changes;
        try {
          changes = appendedSources(before.sources, disk.sources);
        } catch (error) {
          if (error.code !== 'ERR_ASSERTION') throw error;
          throw new RunFailure(
            '后续保存覆盖了已记录的故事或操作，未继续追加。',
          );
        }
        requireResult(
          same(receipt.storyChanges, changes) && changes.operations > 0,
          '保存回执的三类故事和操作变化与本轮磁盘原件不符。',
        );
        if (classroom)
          requireResult(
            receipt.status === 'completed' && receipt.answerVisible,
            '本轮保存后对话未正常完成，未继续追加。',
          );
      }
      if (classroom) {
        try {
          xiqiao(disk);
        } catch (error) {
          if (error.code !== 'ERR_ASSERTION') throw error;
          throw new RunFailure(
            '溪桥课堂原件未通过核对：请检查试读、成交、实收、开通与授权的实例依据，以及是否虚构询报价或浏览期限。',
          );
        }
      }
      report.stage = 'reopen';
      await journal.stop();
      await page.reload();
      const reopened = await inspectDisk();
      report.reopened = reopened.digest === disk.digest;
      requireResult(report.reopened, '重新打开后模型或故事事实发生了变化。');
      const selected = await selectSavedStory(page, reopened, classroom);
      await screenshot('reopened');
      report.stage = 'replay';
      await enterEngineering(page);
      await journal.subscribe();
      const first = journal.records.length;
      if (await expand.isVisible()) await expand.click();
      await button(region, '工具').click();
      // Selecting a source title selects its entire story, not a step prefix.
      await page
        .getByRole('menuitem', { name: '回放当前选区', exact: true })
        .click();
      const end = await journal.wait(
        first,
        (e) => e.kind === 'task.finished',
        config.timeout,
        signal,
        'blank replay',
      );
      const turnEvents = journal.records
        .slice(first)
        .filter((e) => e.taskId === end.taskId && e.turnId === end.turnId);
      const start = turnEvents.find((e) => e.kind === 'task.started');
      const replay = turnEvents.find((e) => e.kind === 'rehearsal.finished');
      report.reopenedReplay =
        start?.selection?.flowId === selected.id &&
        !start.selection.stepRef &&
        end.status === 'completed' &&
        end.verified &&
        !end.saved &&
        replay?.mode === 'replay' &&
        replay.passed &&
        replay.totalCount === selected.steps &&
        replay.compiledCount === selected.steps;
      if (classroom) {
        report.stage = 'delivery';
        await page.keyboard.press('ControlOrMeta+E');
        const status = page.getByRole('button', { name: /^交付状态，/ });
        await status.filter({ hasText: '已同步' }).waitFor({ timeout: 60000 });
        await page
          .getByText('模型检查通过', { exact: true })
          .first()
          .waitFor({ timeout: 60000 });
        await screenshot('delivery');
        await page.keyboard.press('Escape');
        await verifyPublication(workspace);
        report.delivery = await checkXiqiaoDelivery(workspace, disk);
      }
      report.stage = 'replay';
      requireResult(report.reopenedReplay, '重新打开后故事模型回放未通过。');
      await thread
        .getByRole('region', { name: '演练结果' })
        .getByText(`模型回放通过 · ${selected.steps}/${selected.steps} 步`, {
          exact: true,
        })
        .first()
        .waitFor();
      await screenshot('replayed');
      requireResult(
        report.turns.every((t) => t.status === 'completed' && t.answerVisible),
        '模型已保存并回放，但建模回答未正常完成。',
      );
      break;
    }
    case 'new-domain':
      await turn('domain', { mode: 'W', write: 'domain' });
      break;
    case 'choices':
      await turn('choices', { mode: 'W', clarify: true });
      break;
    case 'renovation':
      await turn('renovation');
      break;
    case 'default':
      await turn('default', { expected: { quantity: 10, unit_price: 50 } });
      break;
    case 'payment':
      await turn('payment', { expected: { quantity: 10, unit_price: 50 } });
      break;
    case 'same-selection-total': {
      const { started } = await turn('payment', {
        expected: { quantity: 10, unit_price: 50 },
      });
      await turn('total', {
        expected: { total_amount: 500 },
        previous: started,
      });
      await turn('replay', {
        previous: started,
        action: async () => {
          await button(region, '工具').click();
          await page
            .getByRole('menuitem', { name: '回放全流程', exact: true })
            .click();
        },
      });
      break;
    }
    case 'quantity-proposal':
      await turn('edit', { mode: 'W', write: 'quantity' });
      break;
    case 'edit-replay':
    case 'updated-total': {
      const { started, replay } = await turn('edit', {
        mode: 'W',
        write: 'quantity',
      });
      if (!replay)
        await turn('replay', {
          mode: 'W',
          action: async () => {
            await button(region, '工具').click();
            await page
              .getByRole('menuitem', { name: '回放全流程', exact: true })
              .click();
          },
        });
      if (config.scenario === 'updated-total')
        await turn('updated', {
          mode: 'W',
          expected: { total_amount: 600 },
          previous: started,
        });
      break;
    }
    case 'party-proposal':
    case 'add-party':
      await turn('party', { mode: 'W', write: 'party' });
      break;
    case 'clarify':
      await turn('clarify', { mode: 'W', clarify: true });
      break;
  }
}

async function main(argv) {
  const config = options(argv);
  if (!config) {
    console.log(usage);
    return;
  }
  const { output, scenario } = config;
  const fixture =
    scenario === 'blank' || scenario === 'xiqiao'
      ? 'blank'
      : scenario === 'renovation'
        ? 'home-renovation'
        : 'procurement';
  await mkdir(output, { mode: 0o700 });
  const frames = path.join(output, 'frames');
  const report = {
    scenario,
    fixture,
    project:
      fixture === 'blank'
        ? scenario === 'xiqiao'
          ? 'xiqiao'
          : 'observatory'
        : undefined,
    model,
    endpoint,
    startedAt: new Date().toISOString(),
    stage: 'encoder',
    status: 'failed',
    submittedPrompts: 0,
    events: [],
    turns: [],
    screenshots: [],
  };
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  process.once('SIGINT', interrupt);
  const signal = AbortSignal.any([
    abort.signal,
    AbortSignal.timeout(
      config.timeout *
        (scenario === 'xiqiao' ? Object.keys(classroomPrompts).length + 3 : 4) +
        120000,
    ),
  ]);
  const fail = (error, stage = report.stage) => ({
    stage,
    message:
      error instanceof RunFailure
        ? error.message
        : [
              'Frame queue overflow',
              'Screencast produced no frames',
              'Empty capture',
              'Invalid end mark',
              'Missing timestamp',
              'Frame timestamp moved backwards',
            ].includes(error.message)
          ? error.message
          : '操作失败；请核对该阶段与已保存的证据。',
    cause: known(error.cause?.code, ['ENOSPC', 'EACCES', 'EIO']),
    code: known(error.code, [
      'ENOENT',
      'EEXIST',
      'EACCES',
      'ENOSPC',
      'ETIMEDOUT',
    ]),
    type: known(error.name, [
      'TimeoutError',
      'AbortError',
      'MediaError',
      'SyntaxError',
      'TargetClosedError',
    ]),
  });
  try {
    report.encoders = await checkEncoder(signal);
    const recording = await withRecordingTemp(async (temp) => {
      report.stage = 'copy-fixture';
      const workspace =
        fixture === 'blank'
          ? path.join(temp, report.project)
          : await copyFixture(temp, fixture);
      if (fixture === 'blank') await mkdir(workspace);
      if (fixture === 'procurement') await preparePurchaseExample(workspace);
      const grant =
        scenario === 'xiqiao'
          ? path.join(temp, 'simulated-read.json')
          : undefined;
      report.stage = 'launch';
      try {
        return await withDesktop(
          signal,
          async ({ dashboard, appDigest, appVersion, verifyPublication }) => {
            Object.assign(report, { appDigest, appVersion });
            report.stage = 'configure';
            await configure(dashboard, model);
            if (fixture === 'blank') {
              report.stage = 'create-blank';
              const empty = await dashboard.evaluate(
                async ({ targetPath, name }) => {
                  const result = await window.evidenceAPI.projects.create({
                    targetPath,
                    name,
                    templateId: 'blank',
                  });
                  return (
                    result.success &&
                    result.document.entities.length === 0 &&
                    result.document.relationships.length === 0
                  );
                },
                {
                  targetPath: workspace,
                  name: scenario === 'xiqiao' ? '溪桥课堂' : '观测设备租赁',
                },
              );
              requireResult(
                empty,
                '未能创建零对象、零关系和零故事的空白工程。',
              );
            }
            report.stage = 'open-editor';
            const page = await openEditor(dashboard, workspace);
            report.stage = 'subscribe';
            const journal = await watch(page, report);
            try {
              report.stage = 'capture';
              return await capture(
                page,
                frames,
                async () => {
                  try {
                    await perform({
                      page,
                      workspace,
                      report,
                      config,
                      signal,
                      journal,
                      verifyPublication,
                      grant,
                    });
                  } catch (error) {
                    report.failure = fail(error);
                    if (!page.isClosed()) {
                      await page
                        .screenshot({
                          path: path.join(output, 'failure.png'),
                          timeout: 3500,
                        })
                        .then(
                          () => report.screenshots.push('failure.png'),
                          () => undefined,
                        );
                    }
                  }
                  report.stage = 'finish-capture';
                  // Retain the visible result or failure at the tail of the video.
                  await delay(1800);
                },
                signal,
              );
            } finally {
              await journal.stop().catch(() => undefined);
            }
          },
          undefined,
          temp,
          grant,
        );
      } finally {
        // Read after Electron has exited, so a late publication cannot slip
        // past the last check or disappear with the temporary workspace.
        try {
          const final = await snapshot(workspace);
          report.finalDigest = final.digest;
          if (
            fixture === 'blank' &&
            (scenario === 'xiqiao' || verifyLease(final))
          ) {
            const project = path.join(output, report.project);
            await cp(workspace, project, {
              recursive: true,
              filter: (file) => {
                const name = path
                  .relative(workspace, file)
                  .split(path.sep)
                  .join('/');
                if (!name || name === '.evidence') return true;
                if (path.basename(file) === '.model.stage-transaction')
                  return false;
                if (
                  name === '.evidence/model' ||
                  name.startsWith('.evidence/model/')
                )
                  return true;
                return (
                  scenario === 'xiqiao' &&
                  /^(?:AGENTS\.md$|\.github(?:\/|$)|\.evidence\/(?:acceptance|delivery|stories|INDEX\.md|markdown\.json|config\.json)(?:\/|$))/.test(
                    name,
                  )
                );
              },
            });
            const copy = await snapshot(project);
            report.publishedCopyVerified = copy.digest === final.digest;
            if (report.delivery)
              requireResult(
                same(await checkXiqiaoDelivery(project, copy), report.delivery),
                '关闭后保存的交付物与桌面验收不一致。',
              );
            requireResult(
              report.publishedCopyVerified,
              '保存的验收副本不一致。',
            );
          }
          const observed =
            report.turns.at(-1)?.disk?.after ?? report.initialDigest;
          if (observed !== undefined)
            requireResult(
              observed === final.digest,
              '关闭 Electron 后磁盘仍发生了变化；未重发操作。',
            );
        } catch (error) {
          report.diskFailure = fail(error, 'final-disk');
        }
      }
    });
    report.capture = { frames: recording.frames, seconds: recording.duration };
    report.stage = 'encode';
    // Encoding is independent from the live turn deadline, also on scenario failure.
    report.video = await encode(
      frames,
      path.join(output, 'conversation.mp4'),
      recording.duration,
    );
    if (
      report.publishedCopyVerified &&
      !report.diskFailure &&
      !report.failure
    ) {
      report.stage = 'cold-reopen';
      await coldOpen(output, report, signal);
    }
    if (!report.failure && !report.diskFailure) {
      await rm(frames, { recursive: true });
      report.status = 'passed';
    }
  } catch (error) {
    const failure = fail(error);
    if (report.failure) report.artifactFailure = failure;
    else report.failure = failure;
  } finally {
    process.removeListener('SIGINT', interrupt);
    report.finishedAt = new Date().toISOString();
    await writeFile(
      path.join(output, 'run.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  console.log(`${scenario}: ${report.status} — ${output}`);
  if (report.status !== 'passed') {
    const failure = report.failure ?? report.diskFailure;
    console.error(`${failure.stage}: ${failure.message}`);
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof RunFailure || error.code?.startsWith('ERR_PARSE_ARGS')
        ? error.message
        : error.code === 'EEXIST'
          ? '输出目录已存在；请选择新目录。'
          : '无法创建输出或写入录制日志。',
    );
    console.error('使用 --help 查看用法。');
    process.exitCode = 1;
  }
}
