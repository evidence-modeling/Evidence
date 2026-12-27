import { createInterface } from 'node:readline/promises';
import {
  MCP_BEARER_TOKEN_ENV,
  MCP_HTTP_URL_ENV,
  runModelingBridgeStdio,
  runModelingStdio,
} from '@evidence/mcp/modeling';
import { openStandaloneMcp } from '@evidence/runtime';
import { workbenchCommand } from './workbench.js';
import { modelingConfig } from './modelingConfig.js';
import { getWorkspace } from '../model.js';
import {
  stringOption,
  type CommandOptions,
  type CommandContext,
} from '../context.js';

export async function serveTools(options: CommandOptions, ctx: CommandContext) {
  if (options.stdio !== true) throw Error('Expected --stdio');
  if (options.bridge) {
    const endpoint = process.env[MCP_HTTP_URL_ENV],
      token = process.env[MCP_BEARER_TOKEN_ENV];
    if (
      !endpoint ||
      !token ||
      options.workspace !== undefined ||
      options.edit ||
      options.flow
    )
      throw Error('Expected only bridge credentials');
    await runModelingBridgeStdio({ endpoint, token });
    return 0;
  }
  if (!stringOption(options.workspace))
    throw Error('Specify --workspace or --bridge');
  const mcp = await openStandaloneMcp(getWorkspace(ctx, options).root, {
    mode: options.edit === true ? 'W' : 'R',
    selection: stringOption(options.flow),
  });
  try {
    await runModelingStdio(mcp.port);
  } finally {
    await mcp.close();
  }
  return 0;
}
export async function agentCommand(
  action: string | undefined,
  options: CommandOptions,
  ctx: CommandContext,
) {
  if (action !== undefined && action !== 'exec')
    throw Error('Expected agent exec');
  const prompt = stringOption(options.prompt);
  if (action === 'exec' && !prompt) throw Error('Expected --prompt');
  if (!prompt && !process.stdin.isTTY)
    throw Error('Use agent exec --prompt in non-interactive mode');
  const resolve = modelingConfig();
  if (prompt) return workbenchCommand('ask', options, ctx, resolve);
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const controller = new AbortController();
  const abort = () => controller.abort();
  terminal.on('SIGINT', abort);
  try {
    while (!controller.signal.aborted) {
      let next: string;
      try {
        next = await terminal.question('> ', { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        break;
      }
      if (!next.trim()) break;
      await workbenchCommand(
        'ask',
        { ...options, prompt: next },
        ctx,
        resolve,
        terminal,
      );
    }
    return controller.signal.aborted ? 130 : 0;
  } finally {
    terminal.close();
  }
}
