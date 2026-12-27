import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { it, expect } from 'vitest';
import { startOfflineModel } from './fixtures/offlineModel.js';

const cli = resolve(import.meta.dirname, '../dist/cli.js');
const execute = promisify(execFile);
const env = {
  ...process.env,
  EVIDENCE_MCP_BEARER_TOKEN: undefined,
  EVIDENCE_MCP_HTTP_URL: undefined,
  FORCE_COLOR: undefined,
};
const run = (args: string[], input = '') =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 12000,
    env,
  });
it('requires explicit MCP mode and never falls back to a writer', () => {
  expect(run(['mcp', '--stdio']).status).toBe(1);
  expect(run(['mcp', '--stdio', '--bridge']).status).toBe(1);
}, 45000);
it('lists real MCP tools and closes stdio before a CLI turn opens the same project', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'p6 standalone-'));
  const model = await startOfflineModel(root);
  try {
    const ws = ['--workspace', root];
    expect(run(['init', ...ws, '--no-github', '--name', 'Test']).status).toBe(
      0,
    );
    const mcp = run(
      ['mcp', '--stdio', ...ws],
      [
        {
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {
              experimental: { 'evidence/modeling': { version: 2 } },
            },
            clientInfo: { name: 'test', version: '1' },
          },
        },
        { id: 2, method: 'tools/list', params: {} },
        {
          id: 3,
          method: 'tools/call',
          params: {
            name: 'update_model_manifest',
            arguments: { name: 'Forbidden' },
          },
        },
      ]
        .map((req) => JSON.stringify({ jsonrpc: '2.0', ...req }))
        .join('\n') + '\n',
    );
    expect(mcp.status, mcp.stderr).toBe(0);
    const replies = mcp.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(
      replies
        .find(({ id }) => id === 2)
        .result.tools.map(({ name }: { name: string }) => name),
    ).toEqual(['get_state', 'read_guide', 'inspect', 'rehearse']);
    expect(replies.find(({ id }) => id === 3)).toMatchObject({
      error: { data: { code: 'unknown_tool' } },
    });
    const result = await execute(
      process.execPath,
      [cli, 'agent', 'exec', '--prompt', '检查要补充的材料', '--json', ...ws],
      { env: { ...env, ...model.env }, timeout: 12000 },
    );
    expect(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toContainEqual(
      expect.objectContaining({
        kind: 'task.finished',
        status: 'completed',
        answer: '本机离线测试',
        saved: false,
      }),
    );
    const { stdout } = await execute(
      process.execPath,
      [cli, 'workbench', 'ask', '--prompt', '检查要补充的材料', ...ws],
      { env: { ...env, ...model.env }, timeout: 12000 },
    );
    expect(stdout).toMatch(
      /进行中 · 核对工作区状态[\s\S]*已完成 · 核对工作区状态：Test · 版本 0 · 仅讨论/,
    );
    expect(stdout).toContain('复核模型版本与权限：Test · 版本 0');
    expect(stdout.match(/本机离线测试/g)).toHaveLength(1);
    expect(stdout).not.toContain('"citations"');
    expect(JSON.parse(run(['inspect', '--json', ...ws]).stdout)).toMatchObject({
      modelName: 'Test',
    });
  } finally {
    await model.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);
