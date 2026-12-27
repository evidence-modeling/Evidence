import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startPiModel } from '../../../../test-fixtures/piModel.mjs';

export async function startOfflineModel(root: string) {
  const held = Promise.withResolvers<void>();
  const model = await startPiModel(
    resolve(root, '.pi-fixture'),
    ({ prompt, tools, toolResults }) => {
      const { state, question } = JSON.parse(prompt);
      assert.equal(state.mode, 'R');
      assert.deepEqual(tools.toSorted(), [
        'get_state',
        'inspect',
        'read_guide',
        'rehearse',
      ]);
      if (!toolResults.length)
        return { tool: { name: 'get_state', arguments: {} } };
      const { status, data } = JSON.parse(toolResults[0]!);
      assert.equal(status, 'ok');
      assert.equal(data.mode, 'R');
      if (question === '等待取消') {
        held.resolve();
        return { text: '{', hold: true };
      }
      return {
        text: JSON.stringify({
          answer: '本机离线测试',
          citations: [],
          unresolved: ['未提供业务事实。'],
        }),
      };
    },
  );
  return { ...model, held: held.promise };
}
