import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  applyStorySources,
  DomainModelDocumentSchema,
  storySources,
} from '@evidence/model-core';
import { createSensorsEngine, type SensorOutcome } from '@evidence/sensors';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';

const fixtures = path.resolve(import.meta.dirname, '../../tests/fixtures');
const fixtureFiles = {
  agreement: 'agreement.json',
  subscription: 'subscription.json',
  renewal: 'renewal.json',
  settlement: 'settlement.json',
  catalog: 'catalog.json',
  renovation: 'renovation.json',
} as const;
const modelRoot = path.join(fixtures, 'empty-model');
const engine = createSensorsEngine({
  now: () => new Date('2026-01-01T00:00:00Z'),
});

export type FixtureName = keyof typeof fixtureFiles;

export interface FixtureDocumentOptions {
  fixture?: FixtureName;
  document?: DomainModelDocument;
  assumptions?: DomainModelDocument['assumptions'];
}

export async function loadEvalDocument({
  fixture,
  document,
  assumptions,
}: FixtureDocumentOptions): Promise<DomainModelDocument> {
  let source: unknown;
  let filename: string | undefined;
  if (fixture !== undefined) {
    if (typeof fixture !== 'string' || !Object.hasOwn(fixtureFiles, fixture))
      throw new Error(`Unknown eval fixture: ${fixture}`);
    if (document !== undefined)
      throw new Error('Supply either an eval fixture or a document');
    filename = path.join(fixtures, fixtureFiles[fixture]);
    try {
      source = JSON.parse(await readFile(filename, 'utf8'));
    } catch (error) {
      throw new Error(`Invalid eval fixture ${filename}: ${String(error)}`, {
        cause: error,
      });
    }
  } else {
    source = document === undefined ? createEmptyDomainModel() : document;
  }
  const parsed = DomainModelDocumentSchema.safeParse(source);
  if (!parsed.success) {
    if (!filename) throw parsed.error;
    throw new Error(
      `Invalid eval fixture ${filename}: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }
  const initial = parsed.data;
  if (
    filename &&
    (!initial.entities.length || !initial.manifest.entryContextRefs.length)
  )
    throw new Error(
      `Invalid eval fixture ${filename}: expected entities and an entry context`,
    );
  return assumptions
    ? DomainModelDocumentSchema.parse({
        ...initial,
        assumptions: [...(initial.assumptions ?? []), ...assumptions],
      })
    : initial;
}

export function runEvalSensors(
  document: DomainModelDocument,
  baseDocument: DomainModelDocument = document,
  scopeRefs?: readonly string[],
): Promise<SensorOutcome> {
  return engine.runFullSensors({
    document,
    baseDocument,
    modelRoot,
    ...(scopeRefs ? { scopeRefs } : {}),
  });
}

export function runEvalStageGate(document: DomainModelDocument) {
  return engine.checkStageGate({
    target: 'api',
    document,
    scopeRefs: 'manifest',
    modelRoot,
  });
}

export function addOrderInquiry(
  document: DomainModelDocument,
  orderId: 'direct-order' | 'wholesale-order',
  deniedActorRefs?: string[],
) {
  const order = document.stories.find(({ id }) => id === orderId)!;
  const sign = order.steps.find(({ id }) => id === 'sign')!;
  const sources = storySources(document);
  sources.fulfillmentStories.push({
    type: 'fulfillment_story',
    id: 'order-inquiry',
    title: '采购方核对订单',
    contextRef: order.primaryContextRef,
    inputs: {},
    prerequisites: [{ storyId: orderId }],
    steps: [
      {
        id: 'check-order',
        operation: 'read',
        activity: '核对签约内容',
        scope: 'authorized',
        actorRef: sign.actorRef,
        evidenceRef: sign.workObjectRef,
        targetRef: `${orderId}#sign`,
        deniedActorRefs,
      },
    ],
  });
  applyStorySources(document, sources);
}
