import { fileURLToPath } from 'node:url';
import { buildFmCheckReport } from './fmCheck.js';
import { readModelRoot } from '../../tests/support/modelRoot.js';
import { compileCelExpression } from '@evidence/cel';
import { strictValidateDomainModel } from './strictValidate.js';
import { resolveStoryTraces } from '../trace/storyResolver.js';
import { issueScene } from '../testing/modelFixture.js';

const modelRoot = fileURLToPath(
  new URL(
    '../../tests/fixtures/models/multi-context-procurement/.evidence/model',
    import.meta.url,
  ),
);

it('keeps the full-spectrum example schema-valid, traceable and CEL-compilable', async () => {
  const parsed = await readModelRoot(modelRoot);
  expect(parsed.issues).toEqual([]);
  const { report } = buildFmCheckReport({ model: parsed.document });
  expect(report.errors).toEqual([]);
  expect(report.valid).toBe(true);
  for (const rule of parsed.document.rules)
    expect(() => compileCelExpression(rule.expression)).not.toThrow();
});

it('TR02 retains the specific formal quotation used at signing, not an equal-priced alternative', async () => {
  const { document } = await readModelRoot(modelRoot);
  const negotiation = document.stories.find(
    ({ id }) => id === 'procurement-signing-ctx-sourcing',
  )!;
  const { steps } = issueScene(negotiation);
  const offered = steps[1]!;
  steps.push({ ...offered, id: 'also-offered', sequence: 3 });
  const flow = resolveStoryTraces(document).find(
    ({ flowId }) => flowId === 'procurement-signing',
  )!;
  const signed = flow.steps.at(-1)!;
  expect(signed.basedOn).toEqual([`${negotiation.id}#${offered.id}`]);
  const proposal = flow.steps.find((step) => signed.basedOn.includes(step.ref));
  expect(proposal?.values.quoted_total_price).toEqual({
    currency: 'CNY',
    minorUnits: 100000000,
  });
  expect(signed.values.contract_total_amount).toEqual(
    proposal!.values.quoted_total_price,
  );
});

it('rejects a channel proposal issuer acting as its own contract acceptor', async () => {
  const { document } = await readModelRoot(modelRoot);
  const signing = document.stories.find(
    ({ id }) => id === 'procurement-signing',
  )!;
  const negotiation = document.stories.find(
    ({ id }) => id === signing.prerequisites?.[0]?.storyId,
  )!;
  issueScene(signing).steps[0]!.actorRef =
    issueScene(negotiation).steps.at(-1)!.actorRef;
  expect(strictValidateDomainModel(document).issues).toContainEqual(
    expect.objectContaining({
      code: 'story.reference',
      objectId: signing.id,
      path: expect.stringMatching(/\.steps\[0\]\.actorRef$/u),
    }),
  );
});
