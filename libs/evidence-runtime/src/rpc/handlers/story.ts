import { projectModelStories } from '@evidence/model-core';
import { analyzeStoryDeleteImpact } from '@evidence/model-session';
import {
  listBusinessCounterexamples,
  runBusinessCounterexamples,
  saveBusinessCounterexample,
} from '../../businessCounterexamples.js';
import { verifyStory } from '../../simulation.js';
import { rehearse } from '../../modeling/rehearse.js';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import { reviewStoryChanges } from '../../storyChangeReview.js';
import { workspaceFingerprint } from '../../workspaces.js';
import { EditorError } from '../../editor.js';
import type { SessionHandlers } from '../request.js';

export const storyHandlers = {
  'story.compare': (call, { params: { flowId, variantId, checkpointId } }) => {
    const { document, checkpoints } = call.snapshot;
    const project = (doc: typeof document, targetFlowId: string) =>
      projectModelStories(doc, { targetFlowId }).selected?.projection;
    if (checkpointId) {
      const checkpoint = checkpoints.find((c) => c.turnId === checkpointId);
      if (!checkpoint) throw Error('CHECKPOINT_NOT_FOUND');
      return call.view({
        before: project(checkpoint.beforeDocument, flowId),
        after: project(checkpoint.afterDocument, flowId),
      });
    }
    if (!variantId) throw Error('INVALID_PARAMS');
    return call.view({
      before: project(document, flowId),
      after: project(document, variantId),
    });
  },
  'story.reviewChanges': async (call, { params: { baseline } }) => {
    const { document, checkpoints } = call.snapshot;
    let baselineDocument;
    if (baseline.kind === 'opening') baselineDocument = call.session.baseline;
    if (baseline.kind === 'checkpoint') {
      const checkpoint = checkpoints.find(
        (item) => item.turnId === baseline.checkpointId,
      );
      if (!checkpoint) throw Error('CHECKPOINT_NOT_FOUND');
      baselineDocument =
        baseline.position === 'before'
          ? checkpoint.beforeDocument
          : checkpoint.afterDocument;
    }
    const result = await reviewStoryChanges(
      call.root,
      document,
      baselineDocument,
    );
    call.signal?.throwIfAborted();
    call.assertCurrentRevision();
    return call.view(result);
  },
  'story.deleteImpact': (call, { params }) =>
    call.view(
      analyzeStoryDeleteImpact(call.snapshot.document, params.storyId, params),
    ),
  'story.step': (call, { params }) =>
    call.view(call.stories().step(params.flowId, params.stepRef)),
  'story.read': (call, { params }) =>
    call.view(call.stories().read(params.flowId)),
  'story.verify': (call, { params: { flowId, through, omit } }) =>
    call.view(
      verifyStory(call.root, call.snapshot.document, flowId, through, omit),
    ),
  'story.simulate': (call, { params: { flowId, changes } }) =>
    call.view(
      call.stories().simulation(flowId, changes.stepRef, changes.triggerId),
    ),
  'story.rehearse': async (call, { params: { flowId, changes } }) => {
    const { document, revision, persistedRevision, sourceDigest } =
      call.snapshot;
    if (revision !== persistedRevision)
      throw new EditorError('REVISION_CONFLICT', revision);
    if ((await workspaceFingerprint(call.root)) !== sourceDigest)
      throw new EditorError('SOURCE_CHANGED', revision);
    call.signal?.throwIfAborted();
    call.assertCurrentRevision();
    const base = { revision, digest: sourceDigest };
    const ref = { kind: 'story', id: flowId } as const;
    return call.view(
      rehearse(
        document,
        changes
          ? {
              base,
              ref,
              mode: 'what_if',
              changes: changes.map(({ stepRef, ...change }) => ({
                ...change,
                ref: { kind: 'step', id: `${flowId}/${stepRef}` },
              })),
            }
          : { base, ref, mode: 'replay' },
        { resolve: ({ id }) => id, issue: (kind, id) => ({ kind, id }) },
        undefined,
        simulationReadPolicy(call.root),
      ),
    );
  },
  'story.counterexamples': (call) =>
    call.view({ cases: listBusinessCounterexamples(call.root) }),
  'story.saveCounterexample': async (call, { params }) => {
    if (call.snapshot.readOnly) throw Error('READ_ONLY');
    return call.view(
      await saveBusinessCounterexample(call.root, call.stories(), params),
    );
  },
  'story.runCounterexamples': (call, { params }) =>
    call.view({
      results: runBusinessCounterexamples(call.root, call.stories(), params.id),
    }),
} satisfies Partial<SessionHandlers>;
