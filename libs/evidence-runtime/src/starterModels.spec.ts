import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { storySources } from '@evidence/model-core';
import { parseRequest } from '@evidence/protocol';
import type { StorySet } from '@evidence/schema';
import { expect, it, vi } from 'vitest';
import { createRuntimeHost } from './host.js';
import { readWorkspaceSnapshot } from './workspaces.js';

const templates = resolve(
  import.meta.dirname,
  '../../../apps/desktop/starter-models',
);

it('persists business scenes, domain operations and fulfillment queries when creating a project', async () => {
  const templateId = 'renovation-project';
  const source: StorySet = JSON.parse(
    readFileSync(join(templates, `${templateId}.json`), 'utf8'),
  );
  const root = mkdtempSync(join(tmpdir(), 'starter-model-'));
  const host = createRuntimeHost(vi.fn(), { templates });
  try {
    await host.handle(
      parseRequest('workspace.create', {
        root,
        name: '装修项目',
        modelId: 'home',
        templateId,
      }),
    );
    const { document } = await readWorkspaceSnapshot(root);
    expect(document.manifest).toMatchObject({ name: '装修项目', id: 'home' });
    const saved = storySources(document);
    for (const key of [
      'businessStories',
      'domainStories',
      'fulfillmentStories',
    ] as const) {
      for (const stories of [saved[key], source[key]])
        stories.sort((a, b) => a.id.localeCompare(b.id));
      expect(saved[key]).toEqual(source[key]);
    }
  } finally {
    await host.shutdown(true);
    rmSync(root, { recursive: true, force: true });
  }
});
