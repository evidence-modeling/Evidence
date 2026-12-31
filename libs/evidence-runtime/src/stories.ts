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
    exportStory,
    compact,
    color,
  }: {
    format: string;
    targetFlow?: string;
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
    const { stories } = projectStoryReports(
      model,
      delivery,
      readiness,
      { targetFlow },
      execution,
    );
    if (targetFlow !== undefined && !stories.length) return undefined;
    const passed =
      stories.length > 0 && stories.every(({ replay }) => replay.passed);
    let content: string;
    if (format === 'json') {
      content = (compact ? compactCanonicalJson : prettyCanonicalJson)(
        stories,
      ).trimEnd();
    } else {
      content = renderStoryReport(stories, {
        markdown: format === 'markdown',
        compact,
        color: color && !exportStory,
      });
    }
    if (!exportStory) return { content, passed };
    const extension =
      format === 'markdown' ? 'md' : format === 'text' ? 'txt' : 'json';
    const file = path.join(workspace.stories, `story.${extension}`);
    await writeWorkspaceFile(workspace.root, file, `${content}\n`);
    return { file, content, passed };
  };
  return exportStory ? withWorkspaceLease([root], render) : render();
}
