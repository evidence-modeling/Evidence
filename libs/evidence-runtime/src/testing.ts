import { storyTarget } from '@evidence/model-core';
import { cpSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readModelDirectory } from '@evidence/model-io';
import type { RuleAST } from '@evidence/schema';

export const initialPaymentCounterexample = 'nonpositive';

export async function copyPaymentGuardModel(model: string) {
  cpSync(
    resolve(
      import.meta.dirname,
      '../../evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
    ),
    model,
    { recursive: true },
  );
  const { document, issues } = await readModelDirectory(model);
  const request = storyTarget(document, 'payment', 'requested');
  if (issues.length || !request?.contextRef)
    throw new Error('Missing payment request in test fixture');
  const rule = {
    type: 'rule',
    id: 'rule.minimum-quantity',
    kind: 'eligibility',
    label: 'Minimum order quantity',
    description: 'Quantity must be greater than zero',
    contextRef: request.contextRef,
    trigger: { event: 'before_write', subjectRef: request.step.objectRef },
    bindings: { request: { ref: request.step.objectRef } },
    expression: 'request.quantity > 0',
    resultType: 'bool',
    counterexamples: [
      {
        id: initialPaymentCounterexample,
        title: 'Reject zero quantity',
        storyId: request.storyId,
        atStepId: request.stepId,
        inputs: { quantity: 0 },
      },
    ],
  } satisfies RuleAST;
  writeFileSync(
    resolve(model, 'rules/rule--minimum-quantity.json'),
    JSON.stringify(rule),
  );
  return { document, rule };
}
