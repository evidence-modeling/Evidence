import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MODELING_MCP_CAPABILITIES,
  startModelingHttp,
} from '@evidence/mcp/modeling';
import { evaluateRuleOnExample } from '@evidence/cel';
import { checkRepresentation } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import {
  connectWorkbook,
  discover,
  execute,
  inspect,
  rejectedLegacyTool,
  sameWorkbook,
  sameWorkbookBase,
  state,
  type WorkbookBase,
  type WorkbookClient,
  type WorkbookGrant,
  type WorkbookHost,
  type WorkspaceAdapter,
} from './host.js';
import { type ColumnCase, type ColumnCaseId } from './columnCase.js';

export interface Finding {
  case: ColumnCaseId;
  check: string;
  status: 'passed' | 'failed' | 'missing';
}
export function finding(
  caseId: ColumnCaseId,
  check: string,
  value: boolean | undefined,
): Finding {
  return {
    case: caseId,
    check,
    status: value === undefined ? 'missing' : value ? 'passed' : 'failed',
  };
}

export async function freshWorkspace<T>(
  adapter: WorkspaceAdapter,
  run: (root: string) => Promise<T>,
) {
  const root = await mkdtemp(join(tmpdir(), 'evidence-column-'));
  try {
    await adapter.create(root);
    return await run(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

export async function localColumn(
  adapter: WorkspaceAdapter,
  fixture: ColumnCase,
) {
  return freshWorkspace(adapter, async (root) => {
    const results: Finding[] = [];
    const check = (
      id: ColumnCaseId,
      label: string,
      value: boolean | undefined,
    ) => results.push(finding(id, label, value));
    const { inputs: i, expected } = fixture;
    let now = Date.parse('2026-08-10T00:00:00Z');
    const grant: WorkbookGrant = {
      subject: 'column-editor',
      client: 'local-eval',
      task: randomUUID(),
      approver: 'local-reviewer',
      mode: 'W',
      expires: now + 86_400_000,
      grants: [
        {
          principal: { label: i.platform, context: '课程业务' },
          representative: { label: i.editor, context: '课程业务' },
          role: { label: '约稿方', context: '课程创作' },
        },
      ],
    };
    const open = (g: WorkbookGrant) =>
      adapter.mount(
        root,
        adapter.codec.version,
        () => g,
        () => now,
      );
    const mounts: { host: WorkbookHost; client?: WorkbookClient }[] = [];
    async function mount(g: WorkbookGrant) {
      const host = await open(g);
      const opened = { host, client: undefined as WorkbookClient | undefined };
      mounts.push(opened);
      const client = (opened.client = await connectWorkbook(
        host.port,
        adapter.codec,
      ));
      return { host, client };
    }
    const program = (base: WorkbookBase, source: string) => ({
      base,
      program: source,
      intent: 'apply',
      description: '专栏验收',
      operationId: randomUUID(),
    });
    const approve = async (host: WorkbookHost) => {
      const proposal = host.proposal();
      if (!proposal) throw Error('local.no_proposal');
      return host.decide({
        ...proposal,
        approver: grant.approver,
        approved: true,
      });
    };
    try {
      const { host, client } = await mount(grant);
      const initial = await state(client);
      const blank = await adapter.snapshot(root);
      check(
        'C09',
        'blank_workspace',
        blank.document.entities.length === 0 &&
          blank.document.stories.length === 0 &&
          blank.document.journeys.length === 0,
      );
      check('C09', 'legacy_request_rejected', await rejectedLegacyTool(client));
      let oldVersionRejected = false;
      try {
        await (
          await adapter.mount(
            root,
            2,
            () => grant,
            () => now,
          )
        ).close();
      } catch {
        oldVersionRejected = true;
      }
      check('C09', 'legacy_version_rejected', oldVersionRejected);
      check('C09', 'write_protocol_discovery', await discover(client, 'W'));
      check(
        'C09',
        'state_without_task_quota',
        !Object.hasOwn(initial.data, 'budget'),
      );
      const guide = async (args: { path?: string } = {}) =>
        adapter.codec.guide(await client.call('read_guide', args));
      const index = await guide();
      const missing = await guide({ path: 'methods/unknown-entry' });
      const recovered =
        missing?.status === 'invalid_arguments'
          ? await guide(missing.next)
          : undefined;
      const firstDraft =
        index?.status === 'ok'
          ? index.data.related.find(
              ({ path }) => path === 'methods/first-draft',
            )
          : undefined;
      const method = firstDraft && (await guide({ path: firstDraft.path }));
      const repairPattern =
        method?.status === 'ok'
          ? method.data.related.find(
              ({ path }) => path === 'patterns/repair-return',
            )
          : undefined;
      const example =
        repairPattern && (await guide({ path: repairPattern.path }));
      check(
        'C09',
        'progressive_guide_navigation',
        index?.status === 'ok' &&
          index.data.kind === 'index' &&
          index.data.path === 'index' &&
          index.data.version === initial.data.guideVersion &&
          !index.data.examples?.length &&
          recovered?.status === 'ok' &&
          recovered.data.path === index.data.path &&
          Boolean(
            firstDraft &&
              method?.status === 'ok' &&
              method.data.kind === 'guide' &&
              method.data.path === firstDraft.path &&
              method.data.title === firstDraft.title &&
              repairPattern &&
              example?.status === 'ok' &&
              example.data.path === repairPattern.path &&
              example.data.title === repairPattern.title &&
              example.data.kind === 'example',
          ),
      );
      const exampleProgram =
        example?.status === 'ok' ? example.data.examples?.[0] : undefined;
      const examplePreview = exampleProgram
        ? await execute(client, {
            ...program(initial.base, exampleProgram),
            intent: 'preview',
          })
        : undefined;
      check(
        'C09',
        'guide_example_previews_without_writing',
        examplePreview?.status === 'previewed' &&
          sameWorkbook(
            blank,
            await adapter.snapshot(root),
            initial.base,
            (await state(client)).base,
          ),
      );
      const malformed = await execute(
        client,
        program(initial.base, 'const domain = @'),
      );
      const recoveryPath =
        malformed.status === 'invalid'
          ? malformed.diagnostics.find(
              ({ code }) => code === 'syntax.character',
            )?.guide
          : undefined;
      const diagnostic = recoveryPath
        ? await guide({ path: recoveryPath })
        : undefined;
      check(
        'C09',
        'execute_diagnostic_links_to_recovery_guide',
        recoveryPath === 'diagnostics/syntax' &&
          diagnostic?.status === 'ok' &&
          diagnostic.data.path === recoveryPath &&
          diagnostic.data.kind === 'diagnostic',
      );
      const invalid = await execute(
        client,
        program(
          initial.base,
          `const d = Context("课程业务", {kind:"domain"})
Party(${JSON.stringify(i.platform)}, {domain:d})
Assign(FindParty("未登记方"), FindRole(d, "未登记角色"))`,
        ),
      );
      check(
        'C09',
        'atomic_invalid_program',
        invalid.status === 'invalid' &&
          sameWorkbook(
            blank,
            await adapter.snapshot(root),
            initial.base,
            (await state(client)).base,
          ),
      );
      const domain = `const domain = Context("课程业务", {kind:"domain"})
const platform = Party(${JSON.stringify(i.platform)}, {domain:domain})
const editor = Person(${JSON.stringify(i.editor)}, {domain:domain})
const author = Person(${JSON.stringify(i.author)}, {domain:domain})
const writing = Context("课程创作", {kind:"pre_contract"})
const commissioning = Role(writing, "约稿方", {kind:"party"})
const writer = Role(writing, "试写作者", {kind:"party"})
Assign(platform, commissioning)
Represent(editor, platform, commissioning)
Assign(author, writer)`;
      const apply = program(initial.base, domain);
      const proposed = await execute(client, apply);
      const committed =
        proposed.status === 'needs_approval' ? await approve(host) : proposed;
      check(
        'C03',
        'one_assignment_checkpoint',
        committed.status === 'committed' &&
          committed.base.revision === initial.base.revision + 1,
      );
      const reopened = await mount(grant);
      const replayed = await execute(reopened.client, apply);
      const operation = await inspect(reopened.client, {
        view: 'operation',
        ref: { kind: 'operation', id: apply.operationId },
      });
      check(
        'C09',
        'durable_idempotent_receipt',
        committed.status === 'committed' &&
          replayed.status === 'committed' &&
          sameWorkbookBase(committed.base, replayed.base) &&
          operation?.view === 'operation' &&
          operation.receipt.status === 'committed',
      );
      const saved = await adapter.snapshot(root);
      const entity = (doc: DomainModelDocument, label: string) =>
        doc.entities.filter((e) => e.label === label);
      const [platform] = entity(saved.document, i.platform);
      const [editor] = entity(saved.document, i.editor);
      const [author] = entity(saved.document, i.author);
      const [role] = entity(saved.document, '约稿方');
      const [writer] = entity(saved.document, '试写作者');
      const roles = Boolean(
        platform &&
          editor &&
          author &&
          role &&
          writer &&
          checkRepresentation(saved.document, {
            representativeRef: editor.id,
            principalRef: platform.id,
            roleRef: role.id,
          }).authorized &&
          !checkRepresentation(saved.document, {
            representativeRef: author.id,
            principalRef: platform.id,
            roleRef: role.id,
          }).authorized &&
          !checkRepresentation(saved.document, {
            representativeRef: editor.id,
            principalRef: platform.id,
            roleRef: writer.id,
          }).authorized &&
          saved.document.relationships.every(
            (edge) =>
              edge.kind !== 'plays_role' || edge.sourceRef !== editor.id,
          ),
      );
      check('C03', 'persisted_platform_and_scoped_representation', roles);
      const reader = await mount({ ...grant, task: randomUUID(), mode: 'R' });
      const denied = await execute(
        reader.client,
        program(
          (await state(reader.client)).base,
          'Context("禁止写入", {kind:"domain"})',
        ),
      );
      check(
        'C09',
        'read_only_discovery_and_refusal',
        denied.status === 'denied' &&
          (await discover(reader.client, 'R')) &&
          sameWorkbook(
            saved,
            await adapter.snapshot(root),
            (await state(reopened.client)).base,
            (await state(reader.client)).base,
          ),
      );
      const cancelled = new AbortController();
      cancelled.abort();
      const beforeCancellation = await state(reopened.client);
      let cancellationRejected = false;
      try {
        await execute(
          reopened.client,
          program(
            beforeCancellation.base,
            'Context("取消的写入", {kind:"domain"})',
          ),
          cancelled.signal,
        );
      } catch {
        cancellationRejected = true;
      }
      check(
        'C09',
        'pre_dispatch_cancelled_unchanged',
        cancellationRejected &&
          sameWorkbook(
            saved,
            await adapter.snapshot(root),
            beforeCancellation.base,
            (await state(reopened.client)).base,
          ),
      );
      const crossSubject = await mount({
        ...grant,
        task: randomUUID(),
        subject: 'unrelated-editor',
        grants: undefined,
      });
      const foreign = await inspect(crossSubject.client, {
        view: 'operation',
        ref: { kind: 'operation', id: apply.operationId },
      });
      check(
        'C09',
        'foreign_operation_unavailable',
        foreign?.view === 'operation' &&
          (foreign.receipt.status === 'unknown' ||
            foreign.receipt.status === 'denied'),
      );
      const first = await mount({
        ...grant,
        approveEach: true,
        task: randomUUID(),
      });
      const second = await mount({
        ...grant,
        approveEach: true,
        task: randomUUID(),
      });
      const base = (await state(first.client)).base;
      const candidateA = await execute(
        first.client,
        program(base, 'Change(FindParty("溪桥课堂"),{label:"溪桥学院"})'),
      );
      const candidateB = await execute(
        second.client,
        program(base, 'Change(FindParty("溪桥课堂"),{label:"溪桥书院"})'),
      );
      if (
        candidateA.status === 'needs_approval' &&
        candidateB.status === 'needs_approval'
      ) {
        const [one, two] = await Promise.all([
          approve(first.host),
          approve(second.host),
        ]);
        const winner =
          one.status === 'committed'
            ? one
            : two.status === 'committed'
              ? two
              : undefined;
        const winnerHost =
          one.status === 'committed' ? first.host : second.host;
        check(
          'C09',
          'single_winner_for_same_baseline',
          Boolean(
            winner &&
              [one, two].filter((r) => r.status === 'committed').length === 1 &&
              [one, two].some((r) => r.status === 'stale'),
          ),
        );
        if (winner) {
          const undone = await winnerHost.undo(winner.checkpoint, winner.base);
          check(
            'C09',
            'host_undo_restores_exact_model',
            undone.status === 'committed' &&
              (await adapter.snapshot(root)).sourceDigest ===
                saved.sourceDigest,
          );
        } else check('C09', 'host_undo_restores_exact_model', undefined);
      } else {
        check('C09', 'single_winner_for_same_baseline', false);
        check('C09', 'host_undo_restores_exact_model', undefined);
      }
      const expiring = await mount({
        ...grant,
        expires: now + 1_000,
        approveEach: true,
        task: randomUUID(),
      });
      const preExpiration = await adapter.snapshot(root);
      const proposal = await execute(
        expiring.client,
        program(
          (await state(expiring.client)).base,
          'Change(FindParty("溪桥课堂"),{label:"未审学院"})',
        ),
      );
      const pending = expiring.host.proposal();
      now += 1_001;
      const expired =
        pending &&
        (await expiring.host.decide({
          ...pending,
          approver: grant.approver,
          approved: true,
        }));
      check(
        'C09',
        'expired_approval_no_write',
        proposal.status === 'needs_approval' &&
          expired?.status === 'denied' &&
          preExpiration.sourceDigest ===
            (await adapter.snapshot(root)).sourceDigest,
      );
      const purchase = `const domain = FindContext("课程业务")
const sales = Context("课程销售", {kind:"contract"})
const buyer = Role(sales, "读者", {kind:"party"})
const seller = Role(sales, "课程销售方", {kind:"party"})
Assign(FindParty(${JSON.stringify(i.platform)}), seller)
const course = Product(${JSON.stringify(i.course.title)}, {domain:domain, price:CNY(${i.course.price})})
const sale = Contract(sales,"课程购买",{buyer:buyer,seller:seller,subject:course})
const bill = Request(sale,"购课账单",{issuer:seller,debtor:buyer,amount:MoneyType("CNY"),account:Text()})
Deadline(bill,{after:bill.startedAt,within:Hours(${i.deadlines.paymentHours})})
const payment = Confirmation(bill,"读者付款凭证",{issuer:buyer,transaction:Text()})
const paid = Confirmation(payment,"购课付款回执",{issuer:seller,transaction:Text(),receivedAmount:MoneyType("CNY"),receivedAt:Timestamp()})
const access = Request(sale,"课程开通申请",{issuer:buyer,debtor:seller,basedOn:paid})
Deadline(access,{after:paid.receivedAt,within:Minutes(${i.deadlines.accessMinutesAfterReceipt})})
Confirmation(access,"课程开通记录",{issuer:seller,account:Text(),openedAt:Timestamp()})`;
      const draft = await execute(
        client,
        program((await state(client)).base, purchase),
      );
      const saleCommit =
        draft.status === 'needs_approval' ? await approve(host) : draft;
      const doc = (await adapter.snapshot(root)).document;
      const due = (
        label: string,
        origin: Record<string, string>,
        asOf: string,
      ) => {
        const found = entity(doc, label);
        const rules = doc.rules.filter(
          (r) =>
            r.target?.entityRef === found[0]?.id &&
            r.target?.attribute === 'expired_at',
        );
        const [rule] = rules;
        if (found.length !== 1 || !rule || rules.length !== 1) return NaN;
        return Date.parse(
          String(
            evaluateRuleOnExample(doc, rule, { asOf, bindings: { origin } }),
          ),
        );
      };
      check(
        'C01',
        'persisted_cel_deadlines',
        saleCommit.status === 'committed' &&
          due(
            '购课账单',
            { started_at: i.sales.A.billed },
            i.sales.A.openedAt,
          ) === Date.parse(expected.paymentDeadlineA) &&
          due(
            '课程开通申请',
            { received_at: i.sales.A.paidAt },
            i.sales.A.openedAt,
          ) === Date.parse(expected.accessDeadlineA),
      );
      check(
        'C02',
        'same_rule_uses_second_actual_receipt_clock',
        saleCommit.status === 'committed' &&
          due(
            '课程开通申请',
            { received_at: i.sales.B.paidAt },
            i.sales.B.openedAt,
          ) ===
            Date.parse(i.sales.B.paidAt) +
              i.deadlines.accessMinutesAfterReceipt * 60_000,
      );
      const listener = await startModelingHttp(reader.host.port);
      const http = new Client(
        {
          name: 'evidence-column-http',
          version: String(adapter.codec.version),
        },
        { capabilities: MODELING_MCP_CAPABILITIES },
      );
      try {
        const endpoint = new URL(listener.endpoint);
        const unauthorized = await fetch(endpoint, { method: 'POST' });
        await unauthorized.body?.cancel();
        await http.connect(
          new StreamableHTTPClientTransport(endpoint, {
            requestInit: {
              headers: { authorization: `Bearer ${listener.token}` },
            },
          }),
        );
        const raw = await http.callTool({ name: 'get_state' });
        const response = adapter.codec.state(raw.structuredContent);
        const bundled = adapter.codec.guide(
          (await http.callTool({ name: 'read_guide', arguments: {} }))
            .structuredContent,
        );
        check(
          'C09',
          'loopback_mcp_http_authorization',
          unauthorized.status === 401 &&
            response.status === 'ok' &&
            response.data.mode === 'R',
        );
        check(
          'C09',
          'loopback_mcp_http_bundled_guide',
          response.status === 'ok' &&
            bundled?.status === 'ok' &&
            bundled.data.path === 'index' &&
            bundled.data.version === response.data.guideVersion,
        );
      } finally {
        try {
          await http.close();
        } finally {
          await listener.close();
        }
      }
    } finally {
      for (const { host, client } of mounts.reverse()) {
        try {
          await client?.close();
        } finally {
          await host.close();
        }
      }
    }
    return results;
  });
}
