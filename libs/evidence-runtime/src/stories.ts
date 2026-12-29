import path from 'node:path';

import { projectModelStories } from '@evidence/model-core';
import { writeWorkspaceFile, openWorkspace } from '@evidence/model-io';
import {
  compileWorkspaceStoryContext,
  projectStoryReports,
  renderStoryReports,
  renderStoryText,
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
    const { readiness, delivery } = compileWorkspaceStoryContext(
      workspace,
      model,
    );
    const { projections } = projectModelStories(model, {
      readiness,
      targetFlowId: targetFlow,
      strict: true,
      allFlows: true,
    });
    if (targetFlow !== undefined && projections.length === 0) {
      return undefined;
    }

    const journeyId =
      targetFlow && projections[0]?.journey ? targetFlow : undefined;
    const markdownFile = journeyId ? 'journeys.md' : 'story.md';
    const reports =
      format === 'markdown'
        ? renderStoryReports(
            projectStoryReports(model, delivery, projections),
            {
              compact,
              journeyId,
            },
          )
        : undefined;
    const content =
      format === 'json'
        ? compact
          ? compactCanonicalJson(projections)
          : prettyCanonicalJson(projections)
        : format === 'text'
          ? renderStoryText(projections, {
              compact,
              color: color && !exportStory,
            })
          : reports![markdownFile];
    if (exportStory) {
      const extension =
        format === 'markdown' ? 'md' : format === 'text' ? 'txt' : 'json';
      const fullExportPath = path.join(
        workspace.stories,
        reports ? markdownFile : `story.${extension}`,
      );
      await writeWorkspaceFile(
        workspace.root,
        fullExportPath,
        `${content.trimEnd()}\n`,
      );
      if (reports && !targetFlow)
        await writeWorkspaceFile(
          workspace.root,
          path.join(workspace.stories, 'journeys.md'),
          reports['journeys.md'],
        );
      return { file: fullExportPath, content };
    }
    return { content: content.trimEnd() };
  };
  return exportStory ? withWorkspaceLease([root], render) : render();
}
