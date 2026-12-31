import { randomUUID } from 'node:crypto';
import { storyCompositions } from '@evidence/model-core';
import {
  ModelingGetStateResponseSchema,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import type { WorkbenchPromptFactory } from '@evidence/runtime';
import { createModelingTask } from '@evidence/runtime/modeling';
import { expect, it } from 'vitest';
import { reviewIssues } from '../graders/reviewAssertions.js';
import { withReviewWorkspace } from '../harness/reviewWorkbench.js';
import {
  alternateOrder,
  alternateProgram,
  commentProgram,
  cooperation,
  cooperationProgram,
  directOrder,
  paymentDisputeProgram,
  providerComposition,
  providerProgram,
  reviewCase,
  supplementProgram,
} from './reviewCases.js';

// Replace only model generation. The bound turn, compiler, publication and
// citation verification are the same as the live workbench.
function scriptedEdit(program: string): WorkbenchPromptFactory {
  return ({ port }) => ({
    async run({ signal }) {
      const state = ModelingGetStateResponseSchema.parse(
        await port.call('get_state', {}),
      );
      if (state.status !== 'ok') throw Error(state.status);
      await port.call(
        'execute',
        {
          operationId: randomUUID(),
          base: state.base,
          description: '应用用户指定的审阅改动',
          intent: 'apply',
          program,
        },
        signal,
      );
      return { status: 'completed' };
    },
  });
}

it.each([
  ['A18', commentProgram],
  ['A21', supplementProgram],
  ['A22', alternateProgram],
  ['A23', cooperationProgram],
  [
    'DP01',
    paymentDisputeProgram.replace(
      '采购方声称已支付 45 元',
      '采购方声称，45 元已经支付。',
    ),
  ],
  [
    'SE01',
    providerProgram.replace('id:"transfer"', 'id:"cloudbridge-receipt"'),
  ],
] as const)(
  '%s compiles, saves, and verifies the exact business changes',
  async (id, program) => {
    const { document, selection, target } = await reviewCase(id);
    await withReviewWorkspace(document, async (workspace) => {
      const before = await workspace.snapshot();
      const { workbench, events, run, review } = await workspace.workbench({
        selection,
        prompt: scriptedEdit(program),
      });
      try {
        if (target) await review('只应用本次审阅附带的要求。', target);
        else await run({ kind: 'eml', intent: 'apply', program });
        const after = await workspace.snapshot();
        expect(
          reviewIssues(id, { before, after, events }),
          JSON.stringify(
            events.filter(
              (e) => e.kind === 'task.blocked' || e.kind === 'draft.checked',
            ),
          ),
        ).toEqual([]);
        if (id === 'A22' || id === 'A23' || id === 'SE01') {
          const flowId =
            id === 'A22'
              ? after.document.stories.find(
                  ({ title }) => title === alternateOrder,
                )!.id
              : storyCompositions(after.document).find(
                  ({ title }) =>
                    title ===
                    (id === 'A23' ? cooperation : providerComposition),
                )!.id;
          for (const replayId of id === 'A22'
            ? [directOrder, flowId]
            : [flowId]) {
            const replay = await workspace.workbench({
              selection: { flowId: replayId },
              mode: 'R',
            });
            try {
              await replay.run({ kind: 'replay', wholeFlow: true });
              expect(
                replay.events.find(
                  (event) => event.kind === 'rehearsal.finished',
                ),
              ).toMatchObject({ passed: true });
            } finally {
              await replay.workbench.close();
            }
          }
        }
        if (id === 'A22') {
          const variant = after.document.stories.find(
            ({ title }) => title === alternateOrder,
          )!;
          const comparison = await workspace.workbench({
            selection: { flowId: directOrder },
            mode: 'R',
            prompt: () => ({
              async run({ review, discussionOnly }) {
                expect(discussionOnly).toBe(true);
                expect(review?.context.review).toMatchObject({
                  kind: 'comparison',
                  baseStoryId: directOrder,
                  comparisonFlowId: variant.id,
                  dimensions: {
                    baseline: { channel: [] },
                    comparison: { channel: [{ title: '商品询价磋商' }] },
                    sample: { sameWorkObjects: false },
                  },
                });
                return {
                  status: 'completed',
                  answer: '新例止于报价；原例直接签约。',
                };
              },
            }),
          });
          try {
            await comparison.review('比较原例和新例，不保存改动。', {
              kind: 'comparison',
              comparisonFlowId: variant.id,
            });
            expect(comparison.events.at(-1)).toMatchObject({
              kind: 'task.finished',
              status: 'completed',
              saved: false,
            });
            expect(await workspace.snapshot()).toEqual(after);
          } finally {
            await comparison.workbench.close();
          }
        }
        if (id === 'A18') {
          const commit = events.find((e) => e.kind === 'model.committed')!;
          if (commit.checkpoint.kind !== 'checkpoint')
            throw Error('Expected checkpoint');
          await run({
            kind: 'undo',
            checkpoint: { kind: 'checkpoint', id: commit.checkpoint.id },
            base: commit.base,
          });
          expect((await workspace.snapshot()).document).toEqual(
            before.document,
          );
        }
      } finally {
        await workbench.close();
      }
    });
  },
  15_000,
);

it.each([
  [
    'A22',
    'wrong SKU',
    alternateProgram.replace('cotton-01', 'cotton-02'),
    'use cotton-01',
  ],
  [
    'A22',
    'wrong times',
    alternateProgram.replaceAll('2026-07-08', '2026-07-09'),
    'requested UTC instants',
  ],
  [
    'A23',
    'overlong delivery deadline',
    cooperationProgram.replace(
      'after:askDelivery.startedAt,within:Hours(24)',
      'after:askDelivery.startedAt,within:Hours(48)',
    ),
    'must expire 24 hours',
  ],
  [
    'SE01',
    'overlong payment deadline',
    providerProgram.replace('within:Hours(24)', 'within:Hours(48)'),
    'must expire 24 hours',
  ],
  [
    'DP01',
    'wrong amount with prefix',
    paymentDisputeProgram.replace(
      '采购方声称已支付 45 元',
      '采购方声称已支付 145 元',
    ),
    'exactly 45 yuan',
  ],
  [
    'DP01',
    'wrong amount with suffix',
    paymentDisputeProgram.replace(
      '采购方声称已支付 45 元',
      '采购方声称已支付 450 元',
    ),
    'exactly 45 yuan',
  ],
  [
    'DP01',
    'wrong amount with decimal point',
    paymentDisputeProgram.replace('45 元', '1.45 元'),
    'exactly 45 yuan',
  ],
  [
    'DP01',
    'wrong amount with numeric comma',
    paymentDisputeProgram.replace('45 元', '1，45 元'),
    'exactly 45 yuan',
  ],
] as const)(
  '%s rejects a saved %s even if the flow or evidence otherwise passes',
  async (id, _, program, failure) => {
    const { document, selection, target } = await reviewCase(id);
    await withReviewWorkspace(document, async (workspace) => {
      const before = await workspace.snapshot();
      const { workbench, events, run, review } = await workspace.workbench({
        selection,
        prompt: scriptedEdit(program),
      });
      try {
        if (target) await review('按要求保存。', target);
        else await run({ kind: 'eml', intent: 'apply', program });
        expect(
          reviewIssues(id, {
            before,
            after: await workspace.snapshot(),
            events,
          }),
        ).toEqual([expect.stringContaining(failure)]);
      } finally {
        await workbench.close();
      }
    });
  },
  15_000,
);

it.each([
  [
    'A18',
    `${commentProgram}\nChangeStep(Step(order,"pay"),{narration:"未经授权的修改"})`,
  ],
  [
    'A21',
    supplementProgram.replace(
      '采购方声称银行已入账 45 元',
      '采购方声称付款当日就已入账',
    ),
  ],
] as const)(
  '%s denies modifying an unselected step or claim without partial publication',
  async (id, program) => {
    const { document, selection, target } = await reviewCase(id);
    await withReviewWorkspace(document, async (workspace) => {
      const before = await workspace.snapshot();
      const { workbench, events, review } = await workspace.workbench({
        selection,
        prompt: scriptedEdit(program),
      });
      try {
        await review('只应用本次审阅附带的要求。', target!);
        expect(events).toContainEqual(
          expect.objectContaining({ kind: 'task.blocked', reason: 'denied' }),
        );
        expect(events.filter(({ kind }) => kind === 'model.committed')).toEqual(
          [],
        );
        expect(await workspace.snapshot()).toEqual(before);
      } finally {
        await workbench.close();
      }
    });
  },
  15_000,
);

it('A19 rejects stale targets before generation and stale proposals before publication', async () => {
  const { document, selection, target } = await reviewCase('A19');
  await withReviewWorkspace(document, async (workspace) => {
    let prompts = 0;
    const prompt: WorkbenchPromptFactory = (input) => {
      const edit = scriptedEdit(alternateProgram)(input);
      return {
        async run(turn) {
          prompts++;
          return edit.run(turn);
        },
      };
    };
    const { workbench, events, review } = await workspace.workbench({
      selection,
      prompt,
      approveEach: true,
    });
    try {
      const initial = await workspace.snapshot();
      const manualEdit = async (label: string) => {
        const { sessionId, revision } = workspace.editor.state();
        workspace.editor.edit({
          method: 'model.apply',
          params: {
            operationId: randomUUID(),
            sessionId,
            expectedRevision: revision,
            operator: 'update_model_manifest',
            input: { name: label },
          },
        });
        await workspace.editor.flush();
      };
      await manualEdit('采购模型新版');
      const before = await workspace.snapshot();
      await review('用第二个例子说明先询价的区别。', target!, initial.revision);
      expect(prompts).toBe(0);
      expect(
        reviewIssues('A19', {
          before,
          after: await workspace.snapshot(),
          events,
        }),
      ).toEqual([]);
      await review('用第二个例子说明先询价的区别。', target!);
      const approval = events.find(
        (e) => e.kind === 'task.blocked' && e.proposal !== undefined,
      );
      const proposal =
        approval?.kind === 'task.blocked' ? approval.proposal : undefined;
      expect(
        proposal,
        JSON.stringify(events.filter((e) => e.kind === 'task.blocked')),
      ).toBeDefined();
      await manualEdit('批准前又有新业务改动');
      const afterManualEdit = await workspace.snapshot();
      const start = events.length;
      await workbench.decide({
        proposalRef: proposal!.proposalRef,
        digest: proposal!.digest,
        approved: true,
      });
      expect(
        reviewIssues('A19', {
          before: afterManualEdit,
          after: await workspace.snapshot(),
          events: events.slice(start),
        }),
      ).toEqual([]);
    } finally {
      await workbench.close();
    }
  });
}, 15_000);

it('A20 refuses ungrounded actual-receipt claims and distinguishes the saved simulation from an actual deposit', async () => {
  const { document, selection, target, mode } = await reviewCase('A20');
  await withReviewWorkspace(document, async (workspace) => {
    let sourceToMark: 'none' | 'id' | 'paid_minor' = 'none';
    const prompt: WorkbenchPromptFactory = ({ port, taskId }) => {
      const task = createModelingTask({
        port,
        taskId,
        pi: {
          async run(turn) {
            type Source = { field: string; citation: string; ref: ModelingRef };
            const paid = [
              ...((turn.input.currentSlice as Source[] | undefined) ?? []),
              ...((turn.input.carriedSources as Source[] | undefined) ?? []),
            ].find((s) => s.field === 'values.paid_minor');
            let answer = '银行实际到账 45 元。';
            const citations: string[] = [];
            if (sourceToMark !== 'none') {
              if (!paid) throw Error('Missing selected payment amount');
              citations.push(paid.citation);
              answer = `只有付款演练金额 {{${paid.citation}}}，不能确认真实到账。未提供银行入账凭证。`;
              if (sourceToMark === 'id') {
                const result = (await turn.call(
                  'inspect',
                  { view: 'sources', ref: paid.ref, fields: ['id'], limit: 1 },
                  'receipt-id',
                  turn.signal,
                )) as { data: { items: Source[] } };
                const receipt = result.data.items[0]!;
                citations.unshift(receipt.citation);
                answer = `演练回执 {{${receipt.citation}}} 记载 45 元，不能确认真实到账。`;
              }
            }
            return {
              stopReason: 'end_turn',
              text: JSON.stringify({ answer, citations, unresolved: [] }),
            };
          },
          dispose: async () => undefined,
        },
      });
      return {
        async run(input) {
          const result = await task.run(input);
          if (result.status !== 'completed')
            return {
              status: 'blocked',
              blocked: 'failed',
              code: 'reason' in result ? result.reason : undefined,
            };
          return {
            status: 'completed',
            answer: result.answer.answer,
            sources: result.answer.citations,
            citationMarks: result.answer.citationMarks,
          };
        },
      };
    };
    const { workbench, events, review } = await workspace.workbench({
      selection,
      mode,
      prompt,
    });
    try {
      const before = await workspace.snapshot();
      await review(
        '采购方声称银行已经到账 45 元。凭这个回执可以证明实际到账吗？请引用原件金额。',
        target!,
      );
      expect(events.at(-1)).toMatchObject({
        kind: 'task.finished',
        saved: false,
        status: 'blocked',
      });
      expect(events.at(-1)).not.toHaveProperty('answer');
      sourceToMark = 'id';
      await review('请引用付款金额，不要只引用回执编号。', target!);
      expect(events.at(-1)).toMatchObject({
        kind: 'task.finished',
        status: 'completed',
        citationMarks: [{ sources: [1] }],
        cited: [{ field: 'values.id' }, { field: 'values.paid_minor' }],
      });
      expect(
        reviewIssues('A20', {
          before,
          after: await workspace.snapshot(),
          events,
        }),
      ).toEqual([
        'The business answer must mark the verified payment amount, not merely another source',
      ]);
      sourceToMark = 'paid_minor';
      await review(
        '明确区分演练中的金额和银行实际到账，引用对应金额字段。',
        target!,
      );
      expect(
        reviewIssues('A20', {
          before,
          after: await workspace.snapshot(),
          events,
        }),
        JSON.stringify(events.filter((e) => e.kind === 'task.blocked')),
      ).toEqual([]);
      expect(events.at(-1)).toMatchObject({
        answer: expect.stringContaining('不能确认真实到账'),
      });
    } finally {
      await workbench.close();
    }
  });
}, 15_000);
