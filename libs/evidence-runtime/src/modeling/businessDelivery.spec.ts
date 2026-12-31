import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { prepareAcceptancePlan } from '@evidence/acceptance/runner';
import { readCompiledAcceptancePlan } from '@evidence/acceptance-compiler';
import { createHttpDispatcher } from '@evidence/api';
import { compileSource } from '@evidence/compiler';
import { workspaceConfigSchema } from '@evidence/delivery-contracts';
import { projectDeliverables } from '@evidence/delivery-pipeline';
import { createFulfillmentRuntime, rehearseStory } from '@evidence/fulfillment';
import { strictValidateDomainModel } from '@evidence/model-core';
import {
  readModelDirectory,
  resolveWorkspaceConfig,
  writeModelDirectory,
} from '@evidence/model-io';
import { createModelSession } from '@evidence/model-session';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  course,
  interruption,
  performance,
  reviseShare,
} from '../../tests/modeling/deliveryPrograms.js';
import { rental } from '../../tests/modeling/rentalProgram.js';

async function save(program: string, model = createEmptyDomainModel()) {
  const session = createModelSession({ document: model });
  const scope = { contexts: 'all', createContexts: true } as const;
  const compiled = compileSource(program, {
    model,
    scope,
    base: session.version(),
  });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const result = session.applyPlan(compiled.plan, scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  const root = await mkdtemp(join(tmpdir(), 'evidence-business-'));
  try {
    await writeModelDirectory(root, result.document);
    const { document, issues } = await readModelDirectory(root);
    expect(issues).toEqual([]);
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    return document;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function deliver(
  document: DomainModelDocument,
  rejection?: 'short' | 'forbidden',
) {
  const story = document.stories.find((source) =>
    source.scenes.some(({ steps }) =>
      steps.some((step) => step.kind === 'reference'),
    ),
  )!;
  // The reference service has a trusted port for causal relationships not
  // present in an HTTP path. Obtain just those relationships from the authored
  // story, independently of the acceptance compiler, and discard all values.
  const bindings: {
    id: string;
    basedOn?: string[];
    uses?: Record<string, string>;
    asOf: string;
  }[] = [];
  const replay = rehearseStory(document, {
    storyId: story.id,
    onStep({ step, basedOn, uses }, result, { effects }) {
      if (step.operation === 'read' || step.operation === 'list') return;
      if (!result || !('id' in result) || !effects.asOf)
        throw Error(`Expected a write for ${step.id}`);
      bindings.push({
        id: result.id,
        asOf: effects.asOf,
        basedOn: basedOn?.map((parent) => parent.id),
        uses:
          uses &&
          Object.fromEntries(
            Object.entries(uses).map(([name, parent]) => [name, parent.id]),
          ),
      });
    },
  });
  expect(replay.gaps).toEqual([]);
  expect(replay.passed).toBe(true);
  const effectiveConfig = resolveWorkspaceConfig(
    workspaceConfigSchema.parse({ delivery: { auth: { scheme: 'header' } } }),
  );
  const { delivery, projection, contract, compiledAcceptance } =
    await projectDeliverables(document, {
      openapi: true,
      tests: true,
      effectiveConfig,
    });
  expect(projection.incompleteStories).toEqual([]);
  expect(projection.partialStories).toEqual([]);
  const { plan } = readCompiledAcceptancePlan(compiledAcceptance!);
  const flow = projection.flows.find(({ id, counterexample, derivation }) =>
    rejection === 'short'
      ? counterexample?.counterexampleId === 'short'
      : rejection === 'forbidden'
        ? derivation?.rule === 'auth.forbidden_role' &&
          derivation.sourceStepRef.endsWith('#assess')
        : id === story.id,
  );
  if (!flow) throw Error(`No acceptance for ${story.title}`);
  const runtime = createFulfillmentRuntime(document, {
    clock: () => bindings[0]!.asOf,
    idGenerator: (_, n) => `issued-${n}`,
    capabilities: {
      invoke({ operation, inputs }) {
        if (operation !== 'meter') throw Error(operation);
        const readings: Record<string, number> = {
          '2026-01': 12,
          '2026-02': 5,
        };
        const hours = readings[String(inputs.period)];
        if (hours === undefined) throw Error('Unknown meter period');
        return { ok: true, outputs: { hours } };
      },
    },
  });
  const { handle } = createHttpDispatcher({
    document,
    runtime,
    routes: delivery.routes,
    hypermedia: {
      links: delivery.hypermedia,
      affordances: delivery.affordances,
    },
  });
  // One isolated story per server. Bind non-URL parents only to IDs actually
  // issued by this dispatcher. The runner's assertions never supply responses.
  const ids = new Map<string, string>();
  const observed: Record<string, unknown>[] = [];
  const capture = (key: string) => {
    const id = ids.get(key);
    if (!id) throw Error(`Missing captured parent: ${key}`);
    return id;
  };
  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers(req.headers as Record<string, string>);
      const roleRef = headers.get('x-evidence-role');
      const step =
        req.method === 'POST' ? bindings[observed.length] : undefined;
      const body = await text(req);
      const response = handle({
        method: req.method!,
        path: req.url!,
        headers: Object.fromEntries(headers),
        principal: roleRef
          ? { roleRef, actor: headers.get('x-evidence-actor') ?? undefined }
          : undefined,
        asOf: headers.get('x-evidence-asof') ?? undefined,
        body: body ? JSON.parse(body) : undefined,
        basedOn: step?.basedOn?.map(capture),
        factBindings:
          step?.uses &&
          Object.fromEntries(
            Object.entries(step.uses).map(([name, key]) => [
              name,
              capture(key),
            ]),
          ),
      });
      if (step) {
        observed.push(response.body);
        if (response.instanceId) ids.set(step.id, response.instanceId);
      }
      res
        .writeHead(response.status, response.headers)
        .end(JSON.stringify(response.body));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  const writes = flow.steps.filter((step) => step.route.method === 'POST');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw Error('No loopback port');
    const prepared = await prepareAcceptancePlan({
      current: { plan, openApi: contract },
      suitePath: story.title,
      targetUrl: `http://127.0.0.1:${address.port}`,
      exactFlowId: flow.id,
      tiers: [flow.tier],
    });
    const report = await prepared.execute();
    expect(
      report.steps
        .filter((s) => !s.passed && !s.skipped)
        .map((s) => [
          s.name,
          s.status,
          s.failureDetails,
          s.assertions.filter((a) => !a.passed),
        ]),
    ).toEqual([]);
    expect(observed).toHaveLength(writes.length);
    if (!rejection) expect(observed).toHaveLength(bindings.length);
    expect(report.passed).toBe(true);
    expect(report.validation.data.conclusion).toBe('passed');
    expect(report.validation.data.coverage.executed).toBeGreaterThan(0);
    expect(report.steps.some((s) => s.skipped)).toBe(false);
    expect(
      report.steps.filter((s) => s.method === 'POST' && s.status === 201),
    ).toHaveLength(writes.length - (rejection ? 1 : 0));
    if (rejection) {
      expect(report.steps.at(-1)?.status).toBe(
        rejection === 'short' ? 409 : 403,
      );
      expect(observed.at(-1)?.code).toBe(
        rejection === 'short' ? 'guard.rejected' : 'role.forbidden',
      );
    }
  } finally {
    await server[Symbol.asyncDispose]();
  }
  const step = (id: string) => {
    const found = flow.steps.find((s) => s.ref.endsWith(`#${id}`));
    if (!found) throw Error(`Missing HTTP step ${id}`);
    expect(contract.paths[found.route.path]?.post).toBeDefined();
    return { ...found, result: observed[writes.indexOf(found)] };
  };
  return { step, flow };
}

const cny = (minorUnits: number) => ({ currency: 'CNY', minorUnits });
it('locks subscription pricing, grants access on receipt and recalculates the same proceeds after a six-tenths revision', async () => {
  const original = await save(course);
  const revised = await save(reviseShare, original);
  for (const [model, amount] of [
    [original, 13930],
    [revised, 11940],
  ] as const) {
    const { step } = await deliver(model);
    expect(step('list').route.channelBasisRef).toBeUndefined();
    expect(step('order').route.channelBasisRef).toBe(
      step('list').route.entityRef,
    );
    expect(step('bill').result?.due).toEqual(cny(19900));
    expect(step('received').result?.received).toEqual(cny(19900));
    expect(step('received').actingRoleRef).not.toBe(step('pay').actingRoleRef);
    expect(step('request').dependencies).toContain(step('received').ref);
    expect(step('confirm').factBindings).toEqual({ right: step('grant').ref });
    expect(step('royalty').dependencies).toEqual(
      expect.arrayContaining([step('terms').ref, step('received').ref]),
    );
    expect(step('royalty').inputs).not.toHaveProperty('payable');
    expect(step('royalty').result?.payable).toEqual(cny(amount));
  }
});

it('rejects short payment before granting access', async () => {
  const { flow } = await deliver(await save(course), 'short');
  expect(flow.counterexample?.sourceStepRef).toMatch(/\/buy#pay$/);
  expect(flow.steps.at(-1)?.inputs.paid).toEqual(cny(9900));
  expect(flow.steps.some((step) => step.ref.endsWith('#grant'))).toBe(false);
});

it('links missed teaching, the actual subscriber refund and author compensation across contracts', async () => {
  const model = await save(interruption, await save(course));
  const { step } = await deliver(model);
  expect(step('take').dependencies).toContain(step('update').ref);
  expect(step('taken').dependencies).toContain(step('take').ref);
  expect(step('demand').dependencies).toEqual(
    expect.arrayContaining([step('received').ref, step('taken').ref]),
  );
  expect(step('demand').result?.due).toEqual(cny(19900));
  expect(step('claim').route.breachBranch?.breachedRequestRef).toBe(
    step('update').route.entityRef,
  );
  expect(step('claim').dependencies).toContain(step('reimburse').ref);
  expect(step('claim').result?.loss).toEqual(step('reimburse').result?.amount);
  expect(step('remedy').actingRoleRef).not.toBe(
    step('reimburse').actingRoleRef,
  );
});

it.each([false, true])(
  'settles two distinct external meter readings and resolves the inspected rental, damaged=%s',
  async (damaged) => {
    const { step } = await deliver(await save(rental(damaged)));
    expect(step('answer').dependencies).toContain(step('ask').ref);
    expect(step('sign').dependencies).toContain(step('answer').ref);
    expect(step('pickup').dependencies).toContain(step('secured').ref);
    for (const [month, total] of [
      ['01', 3600],
      ['02', 1500],
    ] as const) {
      const reading = step(`usage-${month}`);
      expect(reading.inputs).not.toHaveProperty('hours');
      expect(reading.route.allowedCallbackRoleRefs).toContain(
        reading.actingRoleRef,
      );
      expect(step(`bill-${month}`).dependencies).toContain(reading.ref);
      expect(step(`bill-${month}`).result?.due).toEqual(cny(total));
    }
    const remedy = step(damaged ? 'claim' : 'refund');
    expect(remedy.dependencies).toContain(step('inspect').ref);
    expect(remedy.result?.due).toEqual(cny(damaged ? 5000 : 20000));
    expect(step(damaged ? 'compensate' : 'refunded').result?.amount).toEqual(
      remedy.result?.due,
    );
  },
);

it('keeps assessment internal and ties manager approval to this goal, progress and visit evidence', async () => {
  const model = await save(performance);
  expect(model.entities.some((e) => e.category === 'evidence')).toBe(false);
  const { step, flow } = await deliver(model);
  expect(
    flow.steps.every(
      (s) => s.route.contextRef === step('client').route.contextRef,
    ),
  ).toBe(true);
  expect(step('goal').result?.assignee).toBe('小周');
  expect(step('visit').factBindings).toEqual({ appointment: step('call').ref });
  expect(step('proof').factBindings).toEqual({ visit: step('visit').ref });
  expect(step('assess').factBindings).toEqual({
    review: step('review').ref,
    proof: step('proof').ref,
  });
  expect(step('assess').route.allowedPartyRoleRefs).toEqual([
    step('goal').actingRoleRef,
  ]);
  expect(step('assess').actingRoleRef).not.toBe(step('visit').actingRoleRef);
  expect(step('assess').result?.qualified).toBe(true);
  await deliver(model, 'forbidden');
});
