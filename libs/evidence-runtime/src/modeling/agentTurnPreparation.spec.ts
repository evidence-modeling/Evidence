import { expect, it } from 'vitest';
import {
  type ModelingState,
  type ModelingTaskInput,
  prepareModelingTaskTurn,
} from './agentTurnPreparation.js';
import { MODELING_GUIDE_VERSION } from './guides.js';

const state: ModelingState = {
  status: 'ok',
  base: { revision: 3, digest: 'a'.repeat(64) },
  data: {
    model: { kind: 'model', id: 'sales-model' },
    mode: 'W',
    selection: { kind: 'story', id: 'sales-story' },
    target: null,
    goal: null,
    pending: [],
    guideVersion: MODELING_GUIDE_VERSION,
  },
};

const first: ModelingTaskInput = {
  turnId: 'first',
  text: '讨论交付条件',
  decisions: [{ quote: '签收后才算交付。', status: 'pending' }],
};

it('replaces an earlier pending decision only when the host submits its confirmation', () => {
  const { record } = prepareModelingTaskTurn(state, first);
  const followup = { turnId: 'second', text: '没问题', followPrevious: true };
  const unconfirmed = prepareModelingTaskTurn(state, followup, record);
  expect(unconfirmed.record.decisions).toEqual(first.decisions);

  const confirmed = [
    { quote: '签收后才算交付。', status: 'confirmed' },
  ] as const;
  const trusted = prepareModelingTaskTurn(
    state,
    { ...followup, decisions: confirmed },
    unconfirmed.record,
  );
  expect(trusted.record.decisions).toEqual(confirmed);
});

it('does not carry a past decision into a different snapshot with the same revision', () => {
  const { record } = prepareModelingTaskTurn(state, {
    ...first,
    decisions: [{ quote: '签收后才算交付。', status: 'confirmed' }],
  });
  const changed = { ...state, base: { ...state.base, digest: 'b'.repeat(64) } };
  const next = prepareModelingTaskTurn(
    changed,
    { turnId: 'second', text: '现在的交付条件是什么？', followPrevious: true },
    record,
  );
  expect(next.record.decisions).toEqual([]);
});
