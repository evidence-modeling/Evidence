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
): Promise<number> {
  const targetFlow = stringOption(options.flow);
  const system = options.system === true;
  if (action === 'simulate') {
    if (!targetFlow) throw Error('--flow <id> is required');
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
      system,
    );
    context.stdout(JSON.stringify({ sourceDigest, ...result }));
    return 0;
  }
  if (
    options.step !== undefined ||
    options.trigger !== undefined ||
    options.json
  )
    throw Error('--step, --trigger and --json require story simulate');
  if (action) throw new Error(`Unknown story action ${action}`);
  const format = stringOption(options.format) ?? 'markdown';
  if (!['text', 'markdown', 'json'].includes(format))
    throw new Error('--format must be text, markdown or json');
  const workspace = getWorkspace(context, options);
  const exportStory = options.export === true;
  const compact = options.compact === true;
  const result = await renderStories(workspace.root, {
    format,
    targetFlow,
    system,
    exportStory,
    compact,
    color: context.color,
  });
  if (!result) {
    context.stderr(
      `未找到 ID 为 '${targetFlow}' 的${system ? '系统' : '业务'}故事。`,
    );
    return 1;
  }
  context.stdout(
    result.file
      ? `${system ? '系统' : '业务'}故事已成功导出至: ${result.file}`
      : result.content,
  );
  return 0;
}
