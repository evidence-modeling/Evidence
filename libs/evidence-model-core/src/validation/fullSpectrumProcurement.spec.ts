import { fileURLToPath } from 'node:url';
import { buildFmCheckReport } from './fmCheck.js';
import { readModelRoot } from '../../tests/support/modelRoot.js';
import { compileCelExpression } from '@evidence/cel';
import { strictValidateDomainModel } from './strictValidate.js';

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

it('rejects a channel proposal issuer acting as its own contract acceptor', async () => {
  const { document } = await readModelRoot(modelRoot);
  const signing = document.stories.find(
    ({ id }) => id === 'procurement-signing',
  )!;
  const negotiation = document.stories.find(
    ({ id }) => id === signing.prerequisites?.[0]?.storyId,
  )!;
  signing.steps[0]!.actorRef = negotiation.steps.at(-1)!.actorRef;
  expect(strictValidateDomainModel(document).issues).toContainEqual(
    expect.objectContaining({
      code: 'story.reference',
      objectId: signing.id,
      path: expect.stringMatching(/\.steps\[0\]\.actorRef$/u),
    }),
  );
});
