import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { readModelDirectory } from '@evidence/model-io';
import { ModelingWorkbenchDurableEventSchema } from '@evidence/protocol/modeling';
import type { EditReceipt } from '@evidence/runtime';
import type { DomainModelDocument } from '@evidence/schema';
import { expect, it } from 'vitest';
const binary = resolve(import.meta.dirname, '../dist/cli.js');
function call(root: string, args: string[], status = 0, input?: string) {
  const r = spawnSync(process.execPath, [binary, ...args], {
    cwd: root,
    timeout: 15000,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      EVIDENCE_PI_AGENT_DIR: undefined,
      EVIDENCE_PI_HARNESS_CONFIG: undefined,
    },
  });
  expect(r.status, r.stderr + r.stdout.slice(0, 240)).toBe(status);
  return r.stdout.trim();
}

function workbenchEvents(stdout: string) {
  return stdout
    .split('\n')
    .map((line) => ModelingWorkbenchDurableEventSchema.parse(JSON.parse(line)));
}

function savedFiles(root: string) {
  const evidence = resolve(root, '.evidence');
  return Object.fromEntries(
    readdirSync(evidence, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = resolve(entry.parentPath, entry.name);
        return [
          file,
          { content: readFileSync(file), mtime: statSync(file).mtimeMs },
        ];
      }),
  );
}

function entityFacts({ entities }: DomainModelDocument) {
  const keys = new Map(entities.map(({ id, key }) => [id, key]));
  return Object.fromEntries(
    entities.map(({ id, ...entity }) => [
      keys.get(id),
      entity.category === 'context'
        ? { ...entity, rootRefs: entity.rootRefs?.map((ref) => keys.get(ref)) }
        : { ...entity, contextRef: keys.get(entity.contextRef) },
    ]),
  );
}
it('edits a new workspace from a batch and rejects stale or invalid batches without a partial save', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'cli-edit-'));
  try {
    call(root, ['init', '--name', 'Start', '--no-github']);
    const digest = call(root, ['inspect', '--digest']);
    const rename = (name: string) => ({
      operator: 'update_model_manifest',
      input: { name },
    });
    const input = resolve(root, 'input.json');
    writeFileSync(
      input,
      JSON.stringify([
        rename('采购'),
        { method: 'checkpoint.create', name: 'one' },
        rename('变更'),
        { method: 'model.undo' },
        { method: 'model.redo' },
        { method: 'checkpoint.restore', name: 'one' },
      ]),
    );
    const argv = ['model', 'apply', '--input', input, '--json'];
    const result = JSON.parse(call(root, [...argv, '--if-digest', digest]));
    expect(result.persistedRevision).toBe(5);
    expect(result.sourceDigest).not.toBe(digest);
    const receipts: EditReceipt[] = result.receipts;
    expect(receipts.map(({ revision }) => revision)).toEqual([
      1, 1, 2, 3, 4, 5,
    ]);
    expect(receipts[1].checkpointId).toEqual(expect.any(String));
    expect(new Set(receipts.map(({ operationId }) => operationId)).size).toBe(
      6,
    );
    expect(
      JSON.parse(call(root, [...argv, '--if-digest', digest], 1)).error,
    ).toBe('SOURCE_CHANGED');
    writeFileSync(
      input,
      JSON.stringify([rename('改名'), { operator: 'missing', input: {} }]),
    );
    expect(JSON.parse(call(root, argv, 1)).passed).toBe(false);
    expect(JSON.parse(call(root, ['inspect', '--json'])).modelName).toBe(
      '采购',
    );
    expect(call(root, ['inspect', '--digest'])).toBe(result.sourceDigest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
it('persists equivalent manual and offline EML edits without saving previews or approving changes headlessly', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'cli-authoring-'));
  try {
    const manual = resolve(root, 'manual');
    const eml = resolve(root, 'eml');
    mkdirSync(manual);
    mkdirSync(eml);
    call(manual, ['init', '--name', 'Start', '--no-github']);
    cpSync(resolve(manual, '.evidence'), resolve(eml, '.evidence'), {
      recursive: true,
    });

    const manualInput = resolve(root, 'edit.json');
    writeFileSync(
      manualInput,
      JSON.stringify({
        operator: 'upsert_entities',
        input: {
          entities: [
            {
              key: 'context.catalog',
              label: 'Catalog',
              category: 'context',
              kind: 'domain',
              rootRefs: ['participant.shop'],
            },
            {
              key: 'participant.shop',
              label: 'Shop',
              category: 'participant',
              kind: 'party',
              contextRef: 'context.catalog',
            },
          ],
        },
      }),
    );
    const manualResult = JSON.parse(
      call(manual, ['model', 'apply', '--input', manualInput, '--json']),
    );

    const program = resolve(root, 'edit.eml');
    writeFileSync(
      program,
      `const catalog = Context("Catalog", {kind:"domain"})
Party("Shop", {domain:catalog})`,
    );
    const before = savedFiles(eml);
    const preview = workbenchEvents(
      call(eml, ['workbench', 'preview', '--input', program, '--json']),
    );
    expect(
      preview.find((event) => event.kind === 'draft.checked'),
    ).toMatchObject({
      diff: expect.arrayContaining([
        expect.objectContaining({
          kind: 'added',
          after: expect.objectContaining({ label: 'Shop' }),
        }),
      ]),
    });
    expect(preview.at(-1)).toMatchObject({
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      base: { revision: 0 },
    });
    expect(preview.some((event) => event.kind === 'model.committed')).toBe(
      false,
    );
    expect(savedFiles(eml)).toEqual(before);

    const applied = workbenchEvents(
      call(eml, ['workbench', 'apply', '--input', program, '--json']),
    );
    const commits = applied.filter((event) => event.kind === 'model.committed');
    expect(commits).toMatchObject([
      { base: { revision: 1 }, checkpoint: { kind: 'checkpoint' } },
    ]);
    expect(applied.at(-1)).toMatchObject({
      kind: 'task.finished',
      status: 'completed',
      saved: true,
    });
    const [manualModel, emlModel] = await Promise.all(
      [manual, eml].map((workspace) =>
        readModelDirectory(resolve(workspace, '.evidence/model')),
      ),
    );
    expect(manualResult).toMatchObject({
      persistedRevision: 1,
      receipts: [
        {
          revision: 1,
          data: {
            createdIds: expect.arrayContaining(
              manualModel.document.entities.map(({ id }) => id),
            ),
          },
        },
      ],
    });
    const facts = entityFacts(manualModel.document);
    expect(facts).toMatchObject({
      'context.catalog': { label: 'Catalog', rootRefs: ['participant.shop'] },
      'participant.shop': { label: 'Shop', contextRef: 'context.catalog' },
    });
    expect(entityFacts(emlModel.document)).toEqual(facts);

    writeFileSync(program, 'Change(FindParty("Shop"), {label:"New Shop"})');
    const saved = savedFiles(eml);
    // Even an affirmative response on piped stdin is not approval authority.
    const blocked = call(
      eml,
      ['workbench', 'apply', '--input', program],
      1,
      'y\n',
    );
    expect(blocked).toContain('等待本次修改批准');
    expect(blocked).toContain('本轮暂停 · 无新保存');
    expect(savedFiles(eml)).toEqual(saved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it('previews a candidate story without claiming a verified saved replay', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'cli-preview-'));
  try {
    cpSync(
      resolve(
        import.meta.dirname,
        '../../../libs/evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
      ),
      resolve(root, '.evidence/model'),
      { recursive: true },
    );
    const program = resolve(root, 'rename.eml');
    writeFileSync(
      program,
      'Change(FindRole(FindContext("采购"),"买方"),{label:"采购方"})',
    );
    const before = savedFiles(root);
    const output = call(root, ['workbench', 'preview', '--input', program]);
    expect(output).toContain('候选演练 · ');
    expect(output).toContain('无新保存 · 未通过正式回放验证');
    expect(savedFiles(root)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('lists and evaluates triggers from a journey without persisting a speculative branch', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'cli-simulate-'));
  try {
    cpSync(
      resolve(
        import.meta.dirname,
        '../../../libs/evidence-model-core/tests/fixtures/regression/column-subscription/.evidence/model',
      ),
      resolve(root, '.evidence/model'),
      { recursive: true },
    );
    const id = 'journey-subscribe-prepaid';
    const result = JSON.parse(call(root, ['journey', 'run', '--flow', id]));
    const step = result.flow.steps.find(
      (s: { entityKind: string; asOf?: string }) =>
        s.entityKind === 'fulfillment_request' && s.asOf,
    );
    const args = ['story', 'simulate', '--flow', id, '--step', step.ref];
    const trigger = JSON.parse(call(root, args)).triggers[0];
    expect(
      JSON.parse(call(root, [...args, '--trigger', trigger.id])).evaluation
        .trigger.id,
    ).toBe(trigger.id);
    expect(call(root, ['inspect', '--digest'])).toBe(result.sourceDigest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
it('records a pending business assumption and resolves it using an explicit decision', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'cli-assumption-'));
  try {
    cpSync(
      resolve(
        import.meta.dirname,
        '../../../libs/evidence-model-core/tests/fixtures/regression/column-subscription/.evidence/model',
      ),
      resolve(root, '.evidence/model'),
      { recursive: true },
    );
    const input = resolve(root, 'ops.json');
    const assumption = {
      type: 'assumption',
      id: 'payment-choice',
      impact: 'high',
      status: 'ai_assumed',
      category: 'pricing_and_derivation',
      summary: '现付不计折扣',
      rationale: '折扣条件尚待确认',
      currentChoice: '不计折扣',
      alternatives: [{ id: 'discount', label: '折扣', businessEffect: '少收' }],
      targetRefs: [{ storyId: 'subscribe-core' }],
    };
    writeFileSync(
      input,
      JSON.stringify({
        operator: 'record_assumptions',
        input: { assumptions: [assumption] },
      }),
    );
    call(root, ['model', 'apply', '--input', input]);
    expect(
      JSON.parse(call(root, ['check', '--json', '--strict'], 1))
        .pendingAssumptions,
    ).toContainEqual(expect.objectContaining({ id: assumption.id }));
    writeFileSync(
      input,
      JSON.stringify({
        resolutions: [{ id: assumption.id, action: 'confirm' }],
      }),
    );
    call(root, ['assumption', 'resolve', '--input', input]);
    expect(
      JSON.parse(call(root, ['check', '--json'])).pendingAssumptions,
    ).not.toContainEqual(expect.objectContaining({ id: assumption.id }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
