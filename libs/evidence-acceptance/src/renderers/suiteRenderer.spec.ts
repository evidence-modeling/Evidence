import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFixtureModel } from '../../tests/support/fulfillmentExamples.js';
import { assert, expect, it, onTestFinished } from 'vitest';
import { buildDelivery } from '@evidence/api';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';

import { workspaceConfigSchema } from '@evidence/delivery-contracts';
import { prepareAcceptancePlan } from '../runner/index.js';
import { assertAcceptanceDelivery } from './acceptanceDelivery.js';
import { fingerprintFlow, selectAcceptanceFlows } from '../suite/selection.js';
import { createAcceptanceModel } from '@evidence/api/testing';
import {
  acceptancePlanDigest,
  compileAcceptancePlan,
  iterateObligations,
  projectAcceptanceTests,
  serializeAcceptancePlan,
  type AcceptancePlanFlow,
} from '@evidence/acceptance-compiler';
import {
  consumeSuitePlan,
  parseSuite,
  suiteManifest,
} from '../suite/schema.js';
import {
  renderAcceptanceManifest,
  renderCompiledAcceptancePlan,
} from './suiteRenderer.js';
import { renderBruno } from './bruno/brunoRenderer.js';

it('writes the complete compiled plan and retains ordered flows, source, occurrences and obligations', () => {
  const model = createAcceptanceModel();
  const delivery = buildDelivery(model);
  const projection = projectAcceptanceTests(
    model,
    delivery.routes,
    undefined,
    delivery.openapi,
    { delivery },
  );
  const compiled = compileAcceptancePlan(model, projection, {
    kind: 'live',
    generation: 'native-manifest',
    revision: 4,
  });
  const files = renderCompiledAcceptancePlan(compiled, delivery);
  const text = files[suiteManifest]!;
  expect(Object.keys(files)).toEqual([suiteManifest]);
  expect(JSON.parse(text).data).not.toHaveProperty('obligations');
  const persisted = parseSuite(text);
  expect(acceptancePlanDigest(persisted)).toBe(
    acceptancePlanDigest(compiled.plan),
  );
  expect(persisted.data.flows.flatMap(({ steps }) => steps)).toEqual(
    compiled.plan.data.flows.flatMap(({ steps }) => steps),
  );
  expect([...iterateObligations(persisted)]).toEqual([
    ...iterateObligations(compiled.plan),
  ]);
  expect(Object.isFrozen(persisted.data.flows[0]!.steps[0])).toBe(true);
  assertAcceptanceDelivery(compiled, files);
  for (const malformed of [
    text.trimEnd(),
    text + '\n',
    text.slice(0, -2) + ' \n',
  ]) {
    expect(() =>
      assertAcceptanceDelivery(compiled, {
        ...files,
        [suiteManifest]: malformed,
      }),
    ).toThrow(
      `DEFAULT_PRODUCT_OUTPUT: required or invalid .evidence/acceptance/${suiteManifest}`,
    );
  }
  const altered = structuredClone(persisted);
  Object.values(altered.data.examples)[0]!.value.amount = 1;
  expect(() =>
    assertAcceptanceDelivery(compiled, {
      ...files,
      [suiteManifest]: renderAcceptanceManifest(altered),
    }),
  ).toThrow(
    `DEFAULT_PRODUCT_OUTPUT: required or invalid .evidence/acceptance/${suiteManifest}`,
  );
});

it('checks Bruno handoff and runnable requests without a separate index', () => {
  const model = createAcceptanceModel();
  const delivery = buildDelivery(model);
  const projection = projectAcceptanceTests(
    model,
    delivery.routes,
    undefined,
    delivery.openapi,
    { delivery },
  );
  const compiled = compileAcceptancePlan(model, projection);
  const files = renderCompiledAcceptancePlan(compiled, delivery, true);
  expect(
    Object.keys(files).filter((file) => file.startsWith('index/')),
  ).toEqual([]);
  expect(files['README.md']).toContain(
    '.evidence/delivery/implementation/manifest.json',
  );
  expect(files['README.md']).toContain(
    '.evidence/delivery/implementation/triage.json',
  );
  expect(files['README.md']).not.toContain('index/');
  assertAcceptanceDelivery(compiled, files, undefined, true);

  const request = Object.keys(files).find(
    (file) =>
      /\/\d{3,}-[^/]+\.bru$/.test(file) &&
      !files[file]!.includes('evidenceChecks.summary('),
  );
  assert(request);
  for (const [file, content] of [
    [request, ''],
    ['bruno-tool-binding.json', '{}'],
  ] as const) {
    expect(() =>
      assertAcceptanceDelivery(
        compiled,
        { ...files, [file]: content },
        undefined,
        true,
      ),
    ).toThrow(
      `DEFAULT_PRODUCT_OUTPUT: required or invalid .evidence/acceptance/${file}`,
    );
  }
});

it('refuses expanded, mixed, unknown-version and incomplete plans at the disk boundary', () => {
  const model = createAcceptanceModel();
  const expanded = compileAcceptancePlan(
    model,
    projectAcceptanceTests(model),
  ).plan;
  const plan = serializeAcceptancePlan(expanded);
  const indexed = { projection: plan.data, stepDefinitions: [] };
  const missingStep = structuredClone(plan);
  Reflect.deleteProperty(missingStep.data.stepDefinitions[0]!, 'provenance');
  const wrongSchema = structuredClone(plan);
  wrongSchema.data.stepDefinitions[0]!.responseSchemaRef = 'missing';
  const ordinalStep = structuredClone(plan);
  ordinalStep.data.flows[0]!.steps[0] = plan.data.stepDefinitions.length;
  const invalid = [
    [indexed, 'Expected AcceptancePlan'],
    [{ ...plan, ...indexed }, 'Invalid plan field'],
    [{ ...plan, schemaVersion: 18 }, 'Invalid plan field'],
    [missingStep, 'provenance'],
    [wrongSchema, 'Unknown response schema'],
    [ordinalStep, 'Unknown step'],
    [expanded, 'Run evidence export'],
    [
      { ...plan, data: { ...plan.data, obligations: [] } },
      'Run evidence export',
    ],
  ] as const;
  for (const [raw, error] of invalid)
    expect(() => parseSuite(JSON.stringify(raw))).toThrow(error);
});

it('rejects old or mixed plans, duplicate members and invalid example references', () => {
  const model = createAcceptanceModel();
  const plan = compileAcceptancePlan(model, projectAcceptanceTests(model)).plan;
  const wire = serializeAcceptancePlan(plan);
  const { examples, ...oldData } = wire.data;
  for (const data of [oldData, wire.data])
    expect(() =>
      parseSuite(
        JSON.stringify({ ...plan, data: { ...data, exampleValues: {} } }),
      ),
    ).toThrow(/Run evidence export/);
  const bytes = JSON.stringify(wire);
  expect(() =>
    parseSuite(bytes.replace('"examples":', '"ex\\u0061mples":{},"examples":')),
  ).toThrow('Duplicate JSON member');
  const first = plan.data.flows[0]!.steps[0]!;
  const ref = first.exampleRef!;
  expect(() =>
    parseSuite(bytes.replace(`"${ref}":`, `"${ref}":{},"${ref}":`)),
  ).toThrow('Duplicate JSON member');
  const wrong = Object.keys(examples).find((key) => key !== ref)!;
  for (const exampleRef of [undefined, `sha256:${'0'.repeat(64)}`, wrong]) {
    const changed = structuredClone(wire);
    changed.data.stepDefinitions[0]!.exampleRef = exampleRef;
    expect(() => parseSuite(JSON.stringify(changed))).toThrow(
      /ACCEPTANCE_PLAN_(REFERENCE|PROVENANCE)/,
    );
  }
  const changed = structuredClone(wire);
  changed.data.examples[ref]!.value.amount = 123;
  expect(() => parseSuite(JSON.stringify(changed))).toThrow('Changed example');
});

it('refuses template injection in literal example data', () => {
  const projection = projectAcceptanceTests(createAcceptanceModel());
  projection.flows[0]!.steps[0]!.inputs['id'] = '${{env.host}}';
  expect(() => renderBruno(projection)).toThrow('TEST_TEMPLATE_UNSUPPORTED');
});

async function projectColumnSubscription({
  clockHeader,
  withHistory,
}: { clockHeader?: null; withHistory?: boolean } = {}) {
  const document = await readFixtureModel('column-subscription');
  if (withHistory) {
    const sources = authoredStories(document);
    sources.push({
      type: 'story',
      id: 'read.prepaid-subscriptions',
      title: '预付订阅后核对订阅记录',
      contextRef: '3cfa87d0-ea5c-5e09-8f99-f72ccd3f5bc6',
      inputs: {},
      prerequisites: [{ storyId: 'journey-subscribe-prepaid' }],
      scenes: [
        {
          id: 'main',
          title: '预付订阅后核对订阅记录',
          steps: [
            {
              id: 'subscriptions',
              activity: '查阅订阅列表',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'many' },
              actorRef: 'ad265ca1-91b0-5b37-8a39-5c6107f27dd3',
              scope: 'own',
              objectRef: '84ada3a1-7c62-58ac-b6a7-ac699c065298',
            },
          ],
        },
      ],
    });
    applyStoryCatalog(document, sources);
  }
  const { routes, openapi } = buildDelivery(document);
  const { delivery, acceptance } = workspaceConfigSchema.parse({
    acceptance: { clockHeader },
  });
  const projection = projectAcceptanceTests(
    document,
    routes,
    undefined,
    openapi,
    {
      execution: { auth: delivery.auth, acceptance },
    },
  );
  return { projection, document, delivery };
}

it('validates and round-trips skipped derivation sources in manifest and report JSON', async () => {
  const { projection, document, delivery } = await projectColumnSubscription({
    clockHeader: null,
  });
  const compiled = compileAcceptancePlan(
    document,
    projection,
    undefined,
    delivery,
  );
  const parsed = parseSuite(renderAcceptanceManifest(compiled.plan));
  const skips = projection.skippedDerivations!;
  const deadline = skips.find(({ rule }) => rule === 'state.deadline_expired')!;
  expect(parsed.data.skippedDerivations).toEqual(skips);

  const server = createServer((_request, response) =>
    response.writeHead(204).end(),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => server[Symbol.asyncDispose]());
  const address = server.address();
  assert(address && typeof address !== 'string');
  const prepared = await prepareAcceptancePlan({
    suitePath: suiteManifest,
    targetUrl: `http://127.0.0.1:${address.port}`,
    current: { plan: parsed },
    baseline: { plan: parsed },
    gate: 'dod',
  });
  const report = await prepared.execute();
  expect(report.steps).toEqual([]);
  expect(JSON.parse(JSON.stringify(report)).skippedDerivations).toEqual(skips);

  const other = parsed.data.flows.find(
    ({ origin, steps }) =>
      origin === 'authored' &&
      !steps.some(
        ({ occurrenceId }) => occurrenceId === deadline.sourceStepRef,
      ),
  )!;
  const invalid: [Partial<typeof deadline>, string][] = [
    [{ sourceFlowId: undefined }, 'sourceFlowId'],
    [{ sourceStepRef: undefined }, 'sourceStepRef'],
    [
      { sourceFlowId: 'missing' },
      "Acceptance source flow 'missing' must be authored",
    ],
    [{ sourceStepRef: 'missing' }, "Unknown acceptance source step 'missing'"],
    [
      { sourceFlowId: other.id },
      `Unknown acceptance source step '${deadline.sourceStepRef}' in flow '${other.id}'`,
    ],
  ];
  for (const origin of ['derived', 'rule_counterexample'] as const) {
    const { id, steps } = parsed.data.flows.find(
      (flow) => flow.origin === origin,
    )!;
    invalid.push([
      { sourceFlowId: id, sourceStepRef: steps[0]!.occurrenceId },
      `Acceptance source flow '${id}' must be authored`,
    ]);
  }
  const manifest = serializeAcceptancePlan(parsed);
  for (const [changes, error] of invalid) {
    const data = {
      ...manifest.data,
      skippedDerivations: [{ ...deadline, ...changes }],
    };
    expect(() => parseSuite(JSON.stringify({ ...manifest, data }))).toThrow(
      error,
    );
  }
}, 45_000);

it('round-trips derived rejections and selects them without running their parent flow', async () => {
  const { projection, document, delivery } = await projectColumnSubscription();
  const files = renderCompiledAcceptancePlan(
    compileAcceptancePlan(document, projection, undefined, delivery),
    undefined,
    true,
  );
  const { suite: parsed } = consumeSuitePlan(parseSuite(files[suiteManifest]!));
  const flows = selectAcceptanceFlows(parsed, {
    tiers: ['derived_negative'],
  }).flows;
  expect(flows.map(({ id }) => id)).toEqual(
    projection.flows
      .filter(({ tier }) => tier === 'derived_negative')
      .map(({ id }) => id),
  );
  expect(flows.length).toBeGreaterThan(0);
  for (const flow of flows) {
    expect(fingerprintFlow({ ...flow, origin: 'authored' })).not.toBe(
      fingerprintFlow(flow),
    );
  }
  expect(parsed.flows).toHaveLength(projection.flows.length);
  expect(files['30-derived-neg/folder.bru']).toBeDefined();
  const negatives = flows.filter(
    ({ steps }) =>
      !steps.some((step) => step.idempotencyMode || step.raceCount),
  );
  expect(
    Object.keys(files).filter(
      (path) =>
        path.startsWith('30-') && /^30[^/]+\/[^/]+\/folder\.bru$/.test(path),
    ),
  ).toEqual(
    negatives.map(
      ({ id }) => `30-derived-neg/${encodeURIComponent(id)}/folder.bru`,
    ),
  );
}, 45_000);

it('validates negative provenance within the named authored flow', async () => {
  const { document, projection, delivery } = await projectColumnSubscription({
    withHistory: true,
  });
  const compiled = compileAcceptancePlan(
    document,
    projection,
    undefined,
    delivery,
  );
  const parsed = parseSuite(renderAcceptanceManifest(compiled.plan));
  const { flows } = parsed.data;
  const read = flows.find(({ id }) => id === 'read.prepaid-subscriptions')!;
  const derived = flows.find(
    ({ derivation }) => derivation && derivation.sourceFlowId !== read.id,
  )!;
  const checked = flows.find(
    ({ counterexample }) =>
      counterexample?.sourceFlowId === 'journey-subscribe-prepaid',
  )!;
  const derivation = derived.derivation!;
  const counterexample = checked.counterexample!;
  const source = flows.find(({ id }) => id === derivation.sourceFlowId)!;
  const counterexampleSource = flows.find(
    ({ id }) => id === counterexample.sourceFlowId,
  )!;
  for (const { steps } of [counterexampleSource, read]) {
    expect(
      steps.filter(
        ({ occurrenceId }) => occurrenceId === counterexample.sourceStepRef,
      ),
    ).toHaveLength(1);
  }
  const sourceRefs = new Set(
    source.steps.map(({ occurrenceId }) => occurrenceId),
  );
  const foreignRef = read.steps.find(
    ({ occurrenceId }) => !sourceRefs.has(occurrenceId),
  )!.occurrenceId;
  const invalidMetadata = 'Invalid acceptance provenance metadata';
  const invalidTier = 'Invalid acceptance origin for tier';
  const mismatchedParent = 'must match parent flow';
  const unknownStep = 'Unknown acceptance source step';
  const invalidCases: [
    AcceptancePlanFlow,
    Partial<AcceptancePlanFlow>,
    string,
  ][] = [
    [source, { derivation }, invalidMetadata],
    [source, { counterexample }, invalidMetadata],
    [derived, { derivation: undefined }, invalidMetadata],
    [checked, { counterexample: undefined }, invalidMetadata],
    [derived, { derivation: undefined, counterexample }, invalidMetadata],
    [checked, { derivation }, invalidMetadata],
    [derived, { origin: 'authored', derivation: undefined }, invalidTier],
    [
      checked,
      { origin: 'derived', counterexample: undefined, derivation },
      invalidTier,
    ],
    [derived, { parentFlowId: undefined }, mismatchedParent],
    [
      derived,
      { derivation: { ...derivation, sourceFlowId: read.id } },
      mismatchedParent,
    ],
    [
      checked,
      { counterexample: { ...counterexample, sourceStepRef: 'missing' } },
      unknownStep,
    ],
    [
      derived,
      { derivation: { ...derivation, sourceStepRef: foreignRef } },
      unknownStep,
    ],
    [
      derived,
      {
        parentFlowId: checked.id,
        derivation: {
          ...derivation,
          sourceFlowId: checked.id,
          sourceStepRef: checked.steps[0]!.occurrenceId,
        },
      },
      `Acceptance source flow '${checked.id}' must be authored`,
    ],
  ];
  const manifest = structuredClone(parsed);
  for (const [flow, changes, error] of invalidCases) {
    const index = flows.indexOf(flow);
    const original = manifest.data.flows[index]!;
    manifest.data.flows[index] = { ...original, ...changes };
    expect(() => parseSuite(renderAcceptanceManifest(manifest))).toThrow(error);
    manifest.data.flows[index] = original;
  }
  const sourceFlow = manifest.data.flows[flows.indexOf(source)]!;
  const duplicate = sourceFlow.steps.find(
    ({ occurrenceId }) => occurrenceId === derivation.sourceStepRef,
  )!;
  sourceFlow.steps.push({ ...duplicate, captures: {} });
  expect(() => parseSuite(renderAcceptanceManifest(manifest))).toThrow(
    `Invalid step reference in ${duplicate.occurrenceId}`,
  );
}, 60_000);

it('checks embedded summaries at the collection URL resolved by the authored write', () => {
  const model = createAcceptanceModel();
  const delivery = buildDelivery(model);
  const projection = projectAcceptanceTests(
    model,
    delivery.routes,
    undefined,
    delivery.openapi,
  );
  const files = renderCompiledAcceptancePlan(
    compileAcceptancePlan(model, projection),
    delivery,
    true,
  );
  const read = Object.values(files).find((text) =>
    text.includes('evidenceChecks.summary('),
  );
  expect(
    Object.values(files).some((text) =>
      text.includes('address_1_1_1: res.headers.location'),
    ),
  ).toBe(true);
  const collection = read?.match(/url: \{\{(collection_\d+_\d+)\}\}/)?.[1];
  expect(collection).toBeDefined();
  expect(
    Object.values(files).some(
      (text) =>
        text.includes(`${collection}: req.getUrl()`) && text.includes('post {'),
    ),
  ).toBe(true);
  expect(read).toContain('ev:payments');
  expect(read).toContain('additionalProperties');
  expect(files['collection.bru']).toContain('to.have.jsonSchema(schema');
});
