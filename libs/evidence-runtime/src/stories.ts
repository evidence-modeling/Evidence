import path from 'node:path';
import { writeWorkspaceFile, openWorkspace } from '@evidence/model-io';
import {
  compileWorkspaceStoryContext,
  projectStoryReports,
  renderStoryReport,
  simulationReadPolicy,
} from '@evidence/delivery-pipeline';
import { compactCanonicalJson, prettyCanonicalJson } from '@evidence/schema';
import { withWorkspaceLease } from './lease.js';
import { readCommandModel } from './queries.js';

export function renderStories(
  root: string,
  {
    format,
    targetFlow,
    system = false,
    exportStory,
    compact,
    color,
  }: {
    format: string;
    targetFlow?: string;
    system?: boolean;
    exportStory: boolean;
    compact: boolean;
    color: boolean;
  },
) {
  const render = async () => {
    const workspace = openWorkspace(root);
    const model = await readCommandModel(root);
    const execution = { authorizeEntitlement: simulationReadPolicy(root) };
    const { readiness, delivery } = compileWorkspaceStoryContext(
      workspace,
      model,
      execution,
    );
    const reports = projectStoryReports(
      model,
      delivery,
      readiness,
      {
        system,
        targetFlow,
      },
      execution,
    );
    const stories = system ? reports.systemStories : reports.businessStories;
    if (targetFlow !== undefined && !stories.length) return undefined;
    const content =
      format === 'json'
        ? (compact ? compactCanonicalJson : prettyCanonicalJson)(
            stories,
          ).trimEnd()
        : renderStoryReport(stories, {
            markdown: format === 'markdown',
            system,
            compact,
            color: color && !exportStory,
          });
    if (!exportStory) return { content };
    const extension =
      format === 'markdown' ? 'md' : format === 'text' ? 'txt' : 'json';
    const file = path.join(
      workspace.stories,
      `${system ? 'system' : 'story'}.${extension}`,
    );
    await writeWorkspaceFile(workspace.root, file, `${content}\n`);
    return { file, content };
  };
  return exportStory ? withWorkspaceLease([root], render) : render();
}
