import {
  readCompiledAcceptancePlan,
  serializeAcceptancePlan,
  validateAcceptancePlan,
  type AcceptancePlan,
  type AcceptancePlanSource,
  type CompiledAcceptancePlan,
  type PublishedAcceptancePlan,
} from '@evidence/acceptance-compiler';
import { bindDefaultProduct } from '@evidence/acceptance-compiler/products';
import { compactCanonicalJson } from '@evidence/schema';
import { suiteManifest } from '../suite/schema.js';
import { validatePlanDelivery } from '../suite/planOpenApi.js';
import { renderBrunoPlan } from '../extensions.js';
import type { BrunoRenderDelivery } from './bruno/brunoToolBinding.js';

export function renderAcceptanceManifest(plan: AcceptancePlan): string {
  if (!plan.data.flows.length)
    throw new Error(
      'Cannot publish an acceptance plan without executable flows',
    );
  return `${compactCanonicalJson(serializeAcceptancePlan(plan))}\n`;
}

/** Publish the native plan; only project the collection when explicitly selected. */
export function renderAcceptancePlan(
  input: AcceptancePlan | PublishedAcceptancePlan,
  {
    delivery,
    expectedSource,
    bruno = false,
  }: {
    readonly bruno?: boolean;
    readonly delivery?: BrunoRenderDelivery;
    readonly expectedSource?: AcceptancePlanSource;
  } = {},
): Record<string, string> {
  return renderPlan(
    validateAcceptancePlan(input, expectedSource),
    delivery,
    bruno,
  );
}

export function renderCompiledAcceptancePlan(
  input: CompiledAcceptancePlan,
  delivery?: BrunoRenderDelivery,
  bruno = false,
): Record<string, string> {
  return renderPlan(input, delivery, bruno);
}

const renderPlan = bindDefaultProduct(
  'export',
  'acceptance.plan',
  'acceptance.acceptancePlanProjector',
  (
    input: AcceptancePlan | CompiledAcceptancePlan,
    delivery: BrunoRenderDelivery | undefined,
    bruno: boolean,
  ): Record<string, string> => {
    const plan =
      'plan' in input ? readCompiledAcceptancePlan(input).plan : input;
    if (!bruno && delivery) validatePlanDelivery(plan, delivery);
    return {
      ...(bruno && renderBrunoPlan(input, delivery).result.data.files),
      [suiteManifest]: renderAcceptanceManifest(plan),
    };
  },
  '2',
);
