import path from 'node:path';
import { writeWorkspaceFile, openWorkspace } from '@evidence/model-io';
import {
  compileWorkspaceStoryContext,
  projectStoryReports,
  renderStoryReport,
  simulationReadPolicy,
} from '@evidence/delivery-pipeline';
import { authoredStories } from '@evidence/model-core';
import {
  compactCanonicalJson,
  prettyCanonicalJson,
  storyOperation,
} from '@evidence/schema';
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
    const reports = projectStoryReports(
      model,
      delivery,
      readiness,
      { targetFlow, detailedReplay: true },
      execution,
    );
    const stories = [...reports.businessStories, ...reports.systemStories];
    if (targetFlow !== undefined && !stories.length) return undefined;
    const passed =
      stories.length > 0 && stories.every(({ replay }) => replay?.passed);
    let content: string;
    if (format === 'json') {
      const sources = new Map(
        authoredStories(model).map((story) => [story.id, story]),
      );
      const rows = stories.map((report) => {
        const { replay, readiness } = report;
        return {
          ...sources.get(report.id)!,
          draft: 'draft' in report && report.draft,
          readiness,
          replay: replay && {
            ...replay,
            steps: replay.steps.map(({ operation, ...step }) => ({
              ...step,
              ...(operation && { operation: storyOperation(operation) }),
            })),
          },
        };
      });
      content = (compact ? compactCanonicalJson : prettyCanonicalJson)(
        rows,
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
