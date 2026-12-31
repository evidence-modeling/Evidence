import {
  readWorkspaceSnapshot,
  renderStories,
  simulateSourceStory,
} from '@evidence/runtime';
import {
  stringOption,
  type CommandContext,
  type CommandOptions,
} from '../context.js';
import { getWorkspace } from '../model.js';

export async function storyCommand(
  options: CommandOptions,
  context: CommandContext,
  action?: string,
  id?: string,
): Promise<number> {
  if (id !== undefined && options.flow !== undefined)
    throw Error('Specify a story ID or --flow, not both');
  const targetFlow = stringOption(id ?? options.flow);
  if (action === 'simulate') {
    if (!targetFlow) throw Error('A story ID is required for simulate');
    const step = stringOption(options.step);
    if (!step) throw Error('--step <ref> is required');
    if (options.export || options.compact)
      throw Error('--export and --compact are for story reports only');
    const { root, document, sourceDigest } = await readWorkspaceSnapshot(
      getWorkspace(context, options).root,
    );
    const result = simulateSourceStory(
      root,
      document,
      targetFlow,
      step,
      stringOption(options.trigger),
    );
    context.stdout(JSON.stringify({ sourceDigest, ...result }));
    return 0;
  }
  if (options.step !== undefined || options.trigger !== undefined)
    throw Error('--step and --trigger require story simulate');
  if (action && !['list', 'show', 'verify'].includes(action))
    throw new Error(`Unknown story action ${action}`);
  if (action === 'show' && !targetFlow)
    throw Error('A story ID is required for show');
  if (action === 'list' && targetFlow)
    throw Error('Use story show to select a story');
  const requested = stringOption(options.format) ?? 'markdown';
  if (!['text', 'markdown', 'json'].includes(requested))
    throw new Error('--format must be text, markdown or json');
  const workspace = getWorkspace(context, options);
  const exportStory = options.export === true;
  const compact = options.compact === true;
  const result = await renderStories(workspace.root, {
    format: options.json ? 'json' : requested,
    targetFlow,
    exportStory,
    compact,
    color: context.color,
  });
  if (!result) throw Error(`未找到 ID 为 '${targetFlow}' 的故事。`);
  context.stdout(
    result.file
      ? options.json
        ? JSON.stringify({ file: result.file, passed: result.passed })
        : `故事已成功导出至: ${result.file}`
      : result.content,
  );
  return action === 'verify' && !result.passed ? 1 : 0;
}
