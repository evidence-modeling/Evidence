import { expect, it } from 'vitest';
import { createEmptyDomainModel } from '@evidence/schema';
import {
  createInMemoryMcpClient,
  type FixtureOptions,
} from './inMemoryMcpClient.js';

it('rejects unknown model fixtures and ambiguous document sources', async () => {
  for (const fixture of ['', '../agreement', 'toString'])
    await expect(
      createInMemoryMcpClient({ fixture } as FixtureOptions),
    ).rejects.toThrow('Unknown eval fixture');
  await expect(
    createInMemoryMcpClient({
      fixture: 'agreement',
      document: createEmptyDomainModel(),
    }),
  ).rejects.toThrow('Supply either an eval fixture or a document');
  await expect(
    createInMemoryMcpClient({ document: null } as unknown as FixtureOptions),
  ).rejects.toThrow();
});

it('opens a real v2 workspace with only the six modeling tools', async () => {
  const host = await createInMemoryMcpClient({ fixture: 'catalog' });
  try {
    expect(host.port.listTools().map(({ name }) => name)).toEqual([
      'get_state',
      'read_guide',
      'inspect',
      'execute',
      'rehearse',
      'review',
    ]);
    const state = await host.state();
    expect(state).toMatchObject({
      status: 'ok',
      base: { revision: 0 },
      data: { mode: 'W' },
    });
    const reader = await createInMemoryMcpClient({
      fixture: 'catalog',
      mode: 'R',
    });
    try {
      expect(reader.port.listTools().map(({ name }) => name)).toEqual([
        'get_state',
        'read_guide',
        'inspect',
        'rehearse',
      ]);
    } finally {
      await reader.close();
    }
  } finally {
    await host.close();
  }
});

it('commits EML writes atomically, keeps rejected programs off disk and preserves operation receipts', async () => {
  const host = await createInMemoryMcpClient({ fixture: 'catalog' });
  try {
    const before = await host.snapshot();
    const invalid = await host.execute(
      'Context("无效域", {kind:"domain"})\nUnknownCall("x")',
    );
    expect(invalid.status).toBe('invalid');
    expect(await host.snapshot()).toEqual(before);

    const program = `const domain = Context("评估域", {kind:"domain"})
const party = Party("评估方", {domain:domain})
Assign(party, FindRole(domain, "评估角色"))`;
    const missingRole = await host.execute(program);
    expect(missingRole.status).toBe('invalid');
    expect(await host.snapshot()).toEqual(before);

    const operationId = '123e4567-e89b-42d3-a456-426614174011';
    const valid = `const domain = Context("评估域", {kind:"domain"})
const party = Party("评估方", {domain:domain})
const role = Role(domain, "评估角色", {kind:"party"})
Assign(party, role)`;
    const preview = await host.execute(valid, { intent: 'preview' });
    expect(preview.status).toBe('previewed');
    expect((await host.snapshot()).revision).toBe(0);

    const committed = await host.execute(valid, { operationId });
    expect(committed.status).toBe('committed');
    const after = await host.snapshot();
    expect(after.revision).toBe(1);
    expect(
      after.document.entities.filter(({ key }) => key.endsWith('.n')),
    ).toHaveLength(3);
    const replayed = await host.call('execute', {
      operationId,
      base: { revision: before.revision, digest: before.digest },
      description: 'eval modeling change',
      intent: 'apply',
      program: valid,
    });
    expect(replayed).toMatchObject(committed);
    const receipt = await host.inspect({
      view: 'operation',
      ref: { kind: 'operation', id: operationId },
    });
    expect(receipt).toMatchObject({
      status: 'ok',
      data: {
        view: 'operation',
        receipt: { status: 'committed' },
      },
    });

    const previewed = await host.execute(
      'Change(FindContext("商品目录"), {label:"评估商品目录"})',
      { intent: 'preview' },
    );
    expect(previewed.status).toBe('previewed');
    expect(
      previewed.status === 'previewed' && previewed.requiredApprovals,
    ).toEqual([]);
    expect(
      (await host.snapshot()).document.entities.find(
        ({ label }) => label === '评估商品目录',
      ),
    ).toBeUndefined();
  } finally {
    await host.close();
  }
});

it('honors explicit workspace approval policy and supports undo', async () => {
  const host = await createInMemoryMcpClient({
    fixture: 'catalog',
    approveEach: true,
  });
  try {
    const before = await host.snapshot();
    const context = before.document.entities.find(
      ({ category, label }) => category === 'context' && label === '商品目录',
    )!;
    const proposed = await host.execute(
      'Change(FindContext("商品目录"), {label:"评估商品目录"})',
    );
    expect(proposed.status).toBe('needs_approval');
    expect((await host.snapshot()).revision).toBe(0);
    const rejected = await host.decide(false);
    expect(rejected?.status).toBe('denied');
    expect((await host.snapshot()).revision).toBe(0);

    const applying = await host.execute(
      'Change(FindContext("商品目录"), {label:"评估商品目录"})',
    );
    expect(applying.status).toBe('needs_approval');
    const approved = await host.decide(true);
    expect(approved?.status).toBe('committed');
    const committed = await host.snapshot();
    expect(committed.revision).toBe(1);
    expect(
      committed.document.entities.find(({ id }) => id === context.id)?.label,
    ).toBe('评估商品目录');
    if (approved?.status !== 'committed')
      throw new Error('Approval did not commit');
    const undone = await host.undo(approved.checkpoint, approved.base);
    expect(undone.status).toBe('committed');
    expect((await host.snapshot()).revision).toBe(2);
    expect(
      (await host.snapshot()).document.entities.find(
        ({ id }) => id === context.id,
      )?.label,
    ).toBe('商品目录');
  } finally {
    await host.close();
  }
});

it('rehearses saved flows through the real engine and keeps the model read-only', async () => {
  const host = await createInMemoryMcpClient({
    fixture: 'subscription',
    mode: 'R',
  });
  try {
    const before = await host.snapshot();
    const search = await host.inspect({
      view: 'search',
      query: '预付账户订阅',
    });
    expect(search.status).toBe('ok');
    if (search.status !== 'ok' || search.data.view !== 'search')
      throw new Error('Missing journey');
    const item = search.data.items.find(
      ({ title }) => title === '预付账户订阅',
    )!;
    if (item.ref.kind !== 'journey') throw new Error('Expected a journey');
    const ref = { kind: 'journey' as const, id: item.ref.id };
    const rehearsal = await host.rehearse({
      ref,
      base: search.base,
      mode: 'replay',
    });
    expect(rehearsal).toMatchObject({
      status: 'ok',
      mode: 'replay',
      passed: true,
    });
    if (rehearsal.status === 'ok' && rehearsal.mode === 'replay') {
      expect(rehearsal.totalCount).toBeGreaterThan(0);
      expect(rehearsal.compiledCount).toBe(rehearsal.totalCount);
    }
    expect(await host.snapshot()).toEqual(before);
    const denied = await host.call('execute', {
      operationId: '123e4567-e89b-42d3-a456-426614174012',
      base: search.base,
      description: 'read-only write',
      intent: 'apply',
      program: 'Context("禁止域", {kind:"domain"})',
    });
    expect(denied).toMatchObject({ status: 'denied' });
    expect(await host.snapshot()).toEqual(before);
  } finally {
    await host.close();
  }
});

it('merges fixture assumptions and runs deterministic sensors', async () => {
  const host = await createInMemoryMcpClient({
    fixture: 'catalog',
    assumptions: [
      {
        type: 'assumption',
        id: 'assumption.eval',
        category: 'pricing_and_derivation',
        impact: 'high',
        status: 'ai_assumed',
        summary: '评估口径',
        rationale: '确认测试宿主可以读取假设',
        currentChoice: '保留当前值',
        alternatives: [
          {
            id: 'alternative',
            label: '改口径',
            businessEffect: '影响试算',
          },
        ],
        targetRefs: [{ storyId: 'wholesale-order' }],
      },
    ],
  });
  try {
    const pending = await host.call('review', { view: 'pending' });
    expect(pending).toMatchObject({
      status: 'ok',
      data: {
        view: 'pending',
        items: expect.arrayContaining([
          expect.objectContaining({ title: '评估口径' }),
        ]),
      },
    });
    const sensors = await host.runSensors();
    expect(sensors.report.issues).toEqual(expect.any(Array));
    expect(typeof host.exposesTopLevelCollections()).toBe('boolean');
  } finally {
    await host.close();
  }
});
