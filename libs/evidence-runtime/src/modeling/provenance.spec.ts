import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evidenceScene,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { expect, it } from 'vitest';
import { StoryReader } from '../storyService.js';
import { createWorkspace, readWorkspaceSnapshot } from '../workspaces.js';
import {
  CitationLedger,
  renderModelingAnswer,
  resolveModelingCitation,
} from './citations.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';

it('preserves simulated samples on disk and through source references, rule outputs and grounded answers', async () => {
  const document = createRehearsablePaymentModel();
  const [payment] = document.stories;
  const [sign, request] = evidenceScene(payment).steps;
  const recorded = {
    ...payment,
    id: 'purchase-replay',
    title: '采购回放',
    scenes: [
      {
        ...evidenceScene(payment),
        steps: [
          {
            ...sign,
            id: 'recorded',
            asOf: '2026-01-01T00:05:00Z',
            values: { id: 'recorded-order', quantity: 2 },
          },
        ],
      },
    ],
  };
  document.stories.push(recorded);
  document.entities
    .find(({ id }) => id === request.objectRef)!
    .attributes!.push({
      name: 'copied_quantity',
      label: '合同采购数量',
      meaning: '付款请求所引用的采购合同约定数量',
      required: false,
      valueType: 'int',
      source: {
        kind: 'reference',
        entityRef: sign.objectRef,
        attribute: 'quantity',
      },
    });
  const root = await mkdtemp(join(tmpdir(), 'evidence-simulation-provenance-'));
  const grant: ModelingGrant = {
    subject: 'editor',
    task: 'test',
    client: 'test',
    mode: 'W',
    contexts: 'all',
    createContexts: false,
    expires: Date.now() + 60_000,
  };
  let host: Awaited<ReturnType<typeof openModelingWorkspace>> | undefined;
  try {
    await createWorkspace(root, document);
    host = await openModelingWorkspace(root, () => grant);
    const state = ModelingGetStateResponseSchema.parse(
      await host.port.call('get_state', {}),
    );
    if (state.status !== 'ok') throw Error(state.status);
    const program = `const c = FindContext("采购合同上下文")
const buyer = FindRole(c, "买方")
const seller = FindRole(c, "卖方")
const contract = FindEvidence(c, "采购合同")
const s = Story("模拟采购", {context:c, provenance:"simulation"})
Create(s, contract, {id:"sign", actor:buyer, target:seller, activity:"签署", narration:"买卖双方签署了一份示例采购合同。", asOf:"2026-01-01T00:00:00Z", values:{id:"example-order", quantity:3}})
const follow = FindStory("采购回放")
const instance = Use(follow, s, {as:"sample", through:s.sign})
Create(follow, FindEvidence(c,"付款请求"), {id:"request", actor:seller, target:buyer, activity:"发起", asOf:"2026-01-01T00:15:00Z", basedOn:[instance.sign], values:{id:"example-request", expiredAt:"2026-01-01T01:00:00Z", requestedMinorUnits:300}})
Create(follow, contract, {id:"other", actor:buyer, target:seller, activity:"签署", provenance:"simulation", asOf:"2026-01-01T01:00:00Z", values:{id:"other-order", quantity:7}})`;
    const applied = await host.port.call('execute', {
      base: state.base,
      intent: 'apply',
      description: '记录模拟采购',
      operationId: randomUUID(),
      program,
    });
    expect(applied).toMatchObject({ status: 'committed' });
    await host.close();
    host = undefined;

    const { document: persisted } = await readWorkspaceSnapshot(root);
    const original = persisted.stories.find(
      ({ title }) => title === '模拟采购',
    )!;
    const following = persisted.stories.find(
      ({ title }) => title === '采购回放',
    )!;
    expect(original).toMatchObject({
      provenance: 'simulation',
      scenes: [
        {
          steps: [
            { id: 'sign', narration: '买卖双方签署了一份示例采购合同。' },
          ],
        },
      ],
    });
    expect(following).not.toHaveProperty('provenance');
    expect(following.scenes[0].steps[0]).toEqual(recorded.scenes[0].steps[0]);
    expect(following.scenes[0].steps[2]).toMatchObject({
      id: 'other',
      provenance: 'simulation',
    });
    expect(following.scenes[0].steps[1]).not.toHaveProperty('provenance');
    const reader = new StoryReader(persisted);
    expect(
      reader.read(original.id).projection.scenes[0]?.narrative,
    ).toMatchObject({
      status: 'recorded',
      prose: '买卖双方签署了一份示例采购合同。',
    });
    const mixed = reader.read(following.id).projection;
    expect(mixed.scenes[0]).not.toHaveProperty('provenance');
    expect(mixed.scenes.slice(1)).toMatchObject([
      { provenance: 'simulation' },
      { provenance: 'simulation' },
    ]);
    expect(mixed).toMatchObject({
      provenance: 'simulation',
      receiptTrace: { prerequisiteScenes: [{ provenance: 'simulation' }] },
    });
    expect(reader.read(payment.id).projection).not.toHaveProperty('provenance');

    host = await openModelingWorkspace(root, () => ({ ...grant, mode: 'R' }));
    const { port } = host;
    const outline = ModelingInspectResponseSchema.parse(
      await port.call('inspect', { view: 'outline', limit: 30 }),
    );
    if (outline.status !== 'ok' || outline.data.view !== 'outline')
      throw Error('Missing outline');
    const { items: outlineItems } = outline.data;
    expect(
      outlineItems.find(({ title }) => title === original.title),
    ).toMatchObject({ provenance: 'simulation' });
    const ref = (title: string) => {
      const found = outlineItems.find(
        (item) => item.title === title && item.ref.kind === 'story',
      );
      if (!found) throw Error(`Missing story '${title}' from outline`);
      return { kind: 'story' as const, id: found.ref.id };
    };
    const inspectSources = async (target: ModelingRef, fields: string[]) => {
      const response = ModelingInspectResponseSchema.parse(
        await port.call('inspect', {
          view: 'sources',
          ref: target,
          fields,
          limit: 12,
        }),
      );
      if (response.status !== 'ok' || response.data.view !== 'sources')
        throw Error('Missing sources');
      return { base: response.base, items: response.data.items };
    };
    const { items, base } = await inspectSources(ref(following.title), [
      'asOf',
      'values.quantity',
      'values.total_minor_units',
      'values.copied_quantity',
    ]);
    const source = items.find(
      ({ field, value }) =>
        field === 'values.total_minor_units' && value === 300,
    )!;
    const quantity = items.find(
      ({ field, value }) => field === 'values.quantity' && value === 3,
    )!;
    const copied = items.find(
      ({ field }) => field === 'values.copied_quantity',
    )!;
    expect(source).toMatchObject({
      provenance: 'simulation',
      origin: { valueSource: { kind: 'derivation' } },
    });
    expect(copied).toMatchObject({
      value: 3,
      provenance: 'simulation',
      origin: { valueSource: { kind: 'reference', ref: quantity.ref } },
    });
    const nestedStep = quantity.origin?.step;
    if (!nestedStep) throw Error('Missing nested occurrence path');
    const nested = await inspectSources(nestedStep, [quantity.field]);
    expect(nested.items).toContainEqual(quantity);
    const clocks = items.filter(({ field }) => field === 'asOf');
    const originalClock = clocks.find(
      (item) => item.value === recorded.scenes[0].steps[0].asOf,
    );
    expect(originalClock).not.toHaveProperty('provenance');
    expect(clocks.filter((item) => item !== originalClock)).toMatchObject([
      { provenance: 'simulation' },
      { provenance: 'simulation' },
      { provenance: 'simulation' },
    ]);
    const observed = await inspectSources(ref(payment.title), [
      'values.paid_minor_units',
    ]);
    expect(observed.items[0]?.value).toBe(200);
    expect(observed.items[0]).not.toHaveProperty('provenance');
    expect(
      await port.call('rehearse', {
        base,
        mode: 'replay',
        ref: ref(original.title),
      }),
    ).toMatchObject({
      status: 'ok',
      sources: expect.arrayContaining([
        expect.objectContaining({ field: 'asOf', provenance: 'simulation' }),
      ]),
    });

    const ledger = new CitationLedger();
    const issued = ledger.collect(base, [source, quantity, copied]);
    expect(issued.map(({ provenance }) => provenance)).toEqual([
      'simulation',
      'simulation',
      'simulation',
    ]);
    const [totalKey, qtyKey, copiedKey] = issued.map(
      ({ citation }) => citation,
    );
    const verified = await ledger.verify([totalKey, qtyKey, copiedKey], port);
    if (!verified) throw Error('Missing verified citations');
    const answer = renderModelingAnswer(
      `引用数量 {{${copiedKey}}}，计算 {{calc:total}}。`,
      verified.cited,
      [{ id: 'total', op: 'multiply', operands: [totalKey, qtyKey] }],
    );
    if (!answer) throw Error('Missing grounded answer');
    expect(answer.answer).toBe(
      '本回答使用了模拟样例，不能据此确认实际业务记录。\n\n引用数量 3，计算 900。',
    );
    expect(answer.citationMarks).toEqual([
      { end: answer.answer.indexOf('3，') + 1, sources: [3] },
      { end: answer.answer.indexOf('900。') + 3, sources: [1, 2] },
    ]);
    const misrepresented = { ...verified.citations[0] };
    delete misrepresented.provenance;
    expect(await resolveModelingCitation(port, misrepresented)).toEqual({
      status: 'stale',
    });
    expect(
      await resolveModelingCitation(port, verified.citations[0]),
    ).toMatchObject({ status: 'ok', citation: { provenance: 'simulation' } });
  } finally {
    await host?.close();
    await rm(root, { recursive: true, force: true });
  }
});
