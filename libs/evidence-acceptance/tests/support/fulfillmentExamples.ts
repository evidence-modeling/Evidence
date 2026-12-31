import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import { buildDeliveryWithExamples } from '@evidence/api';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import { evaluateRuleOnExample } from '@evidence/cel';
import {
  workspaceConfigSchema,
  type WorkspaceConfig,
} from '@evidence/delivery-contracts';
import type { DomainModelDocument } from '@evidence/schema';
import {
  initializeWorkspace,
  readModelDirectory,
  readWorkspaceConfig,
  resolveWorkspaceConfig,
  writeWorkspaceConfig,
} from '@evidence/model-io';
import {
  buildAcceptancePlan,
  projectAcceptanceTests,
  projectCompiledExample,
  type AcceptanceFlow,
  type AcceptancePlan,
} from '@evidence/acceptance-compiler';
import { renderAcceptanceManifest } from '../../src/renderers/suiteRenderer.js';
import { readAcceptanceSuite } from '../../src/suite/io.js';
import { suiteManifest } from '../../src/suite/schema.js';

const workspaceFixtures = {
  'home-renovation': 'acceptance/home-renovation',
  procurement: 'acceptance/procurement',
  'procurement-deposit': 'acceptance/procurement-deposit',

  'column-subscription': 'regression/column-subscription',
  'commodity-rfp': 'regression/commodity-rfp',
  'freight-dispatch': 'regression/freight-dispatch',
  'lab-testing-commission': 'regression/lab-testing-commission',
  'multi-channel-retail': 'regression/multi-channel-retail',
  'order-evolution/v1': 'regression/order-evolution/v1',
  'order-evolution/v2': 'regression/order-evolution/v2',
  'shared-evidence-performance': 'models/shared-evidence-performance',
} as const;

export function exampleRoot(name: string) {
  if (!Object.hasOwn(workspaceFixtures, name))
    throw Error(`Unknown acceptance fixture: ${name}`);
  const relative = workspaceFixtures[name as keyof typeof workspaceFixtures];
  return fileURLToPath(
    new URL(
      `../../../evidence-model-core/tests/fixtures/${relative}`,
      import.meta.url,
    ),
  );
}

export async function readFixtureModel(name: string) {
  const root = exampleRoot(name);
  const source =
    name === 'shared-evidence-performance'
      ? root
      : join(root, '.evidence', 'model');
  const { document, issues } = await readModelDirectory(source);
  expect(issues).toEqual([]);
  expect(document.entities.length).toBeGreaterThan(0);
  if (name === 'commodity-rfp') {
    const sources = authoredStories(document);
    const buyer = '7e478f09-9208-5ddf-92c7-d48551a25827';
    const order = '58bdffd7-04fb-5037-9f60-d1ae62f1a4d5';
    sources.push(
      {
        type: 'story',
        id: 'read.order-payment',
        title: '采购方核对订单与付款申请',
        contextRef: 'c4ba2d7b-cf05-58b9-95e4-d24365c36c34',
        inputs: {},
        prerequisites: [{ storyId: 'direct-order' }],
        scenes: [
          {
            id: 'main',
            title: '采购方核对订单与付款申请',
            steps: [
              {
                id: 'orders',
                activity: '查看订单列表',
                kind: 'operation',
                operation: { action: 'read', cardinality: 'many' },
                actorRef: buyer,
                scope: 'authorized',
                objectRef: order,
              },
              {
                id: 'order',
                activity: '核对订单总额',
                kind: 'operation',
                operation: { action: 'read', cardinality: 'one' },
                actorRef: buyer,
                scope: 'authorized',
                objectRef: order,
                targetRef: 'direct-order#sign',
                expect: { '$.total_amount_minor': 4500 },
              },
              {
                id: 'payment',
                activity: '查看该订单的付款申请',
                kind: 'operation',
                operation: { action: 'read', cardinality: 'one' },
                actorRef: buyer,
                scope: 'authorized',
                objectRef: '50acae6b-003e-5c2e-9fc6-e2c8e62e6e84',
                targetRef: 'order',
                halRel: 'ev:child-payment',
                readKind: 'canonical_detail',
              },
            ],
          },
        ],
      },
      {
        type: 'story',
        id: 'read.inquiries',
        title: '采购方查阅询价记录',
        contextRef: 'ea3e7c8c-c206-54ff-9e24-23a1437d3789',
        inputs: {},
        prerequisites: [
          { storyId: 'order-from-quotation-procurement-negotiation' },
        ],
        scenes: [
          {
            id: 'main',
            title: '采购方查阅询价记录',
            steps: [
              {
                id: 'inquiries',
                activity: '查看询价列表',
                kind: 'operation',
                operation: { action: 'read', cardinality: 'many' },
                actorRef: 'afcb98fa-15d1-5ab4-9b33-78b41085755d',
                scope: 'authorized',
                objectRef: 'c63aa53d-78a7-5476-b9f8-ea0ecdef5d46',
                queryParams: { sku: 'cotton-01' },
              },
            ],
          },
        ],
      },
    );
    applyStoryCatalog(document, sources);
  }
  return document;
}

export async function loadExample(name: string, config?: WorkspaceConfig) {
  const document = await readFixtureModel(name);
  const resolvedConfig = resolveWorkspaceConfig(
    config ?? readWorkspaceConfig(exampleRoot(name)),
  );
  const { delivery, acceptance } = resolvedConfig;
  // A delegated receipt only has a concrete value in the compiled journey.
  const { delivery: snapshot, value: projection } = buildDeliveryWithExamples(
    document,
    { policy: delivery },
    (candidate) => {
      const value = projectAcceptanceTests(
        document,
        candidate.routes,
        undefined,
        candidate.openapi,
        { delivery: candidate, execution: { auth: delivery.auth, acceptance } },
      );
      return { value, includeExample: projectCompiledExample(value) };
    },
  );
  expect(
    snapshot.diagnostics.filter(({ severity }) => severity === 'error'),
  ).toEqual([]);
  expect(snapshot.openapi.openapi).toBe('3.1.0');
  const { flows } = projection;
  expect(flows.some(({ origin }) => origin === 'authored')).toBe(true);
  const flow = (id: string) => {
    const chosen = flows.find((item) => item.id === id);
    if (!chosen)
      throw Error(`Missing flow ${id} in acceptance fixture ${name}`);
    return chosen;
  };
  const evaluate = (
    id: string,
    bindings: Record<string, unknown>,
    asOf: string,
  ) =>
    evaluateRuleOnExample(
      document,
      document.rules.find((rule) => rule.id === id)!,
      { bindings, asOf },
    );
  return {
    document,
    snapshot,
    projection,
    deliveryPolicy: delivery,
    config: resolvedConfig,
    flows,
    flow,
    evaluate,
  };
}

export const step = (flow: AcceptanceFlow, ref: string) =>
  flow.steps.find((item) => item.ref === ref)!;

const paymentConfig = workspaceConfigSchema.parse({
  delivery: {
    auth: { scheme: 'header' },
    idempotency: {
      collectionWriteMode: 'required',
      payloadMismatchStatus: 422,
    },
    cache: { etag: 'all-get' },
  },
  acceptance: {
    ownership: { mode: 'strict', rejectionStatus: 404 },
    verifyConditionalGet: true,
    singletonRaceConcurrency: 4,
  },
});

export function loadPaymentFixture() {
  return loadExample('procurement', paymentConfig);
}

export async function persistExamplePlan(plan: AcceptancePlan) {
  const suitePath = await mkdtemp(join(tmpdir(), 'evidence-example-plan-'));
  onTestFinished(() => rm(suitePath, { recursive: true, force: true }));
  await writeFile(
    join(suitePath, suiteManifest),
    renderAcceptanceManifest(plan),
  );
  return { suitePath, plan: await readAcceptanceSuite(suitePath) };
}

export async function prepareFixtureWorkspace(
  document: DomainModelDocument,
  config: WorkspaceConfig,
) {
  const workspaceRoot = await mkdtemp(
    join(tmpdir(), 'evidence-acceptance-model-'),
  );
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }));
  await initializeWorkspace(workspaceRoot, document);
  await writeWorkspaceConfig(workspaceRoot, config);
  return workspaceRoot;
}

export async function loadExamplePlan(name: string) {
  const example = await loadExample(name);
  const plan = buildAcceptancePlan(
    example.document,
    example.projection,
    undefined,
    example.deliveryPolicy,
  );
  const [workspaceRoot, published] = await Promise.all([
    prepareFixtureWorkspace(example.document, example.config),
    persistExamplePlan(plan),
  ]);
  return { ...example, workspaceRoot, ...published };
}
