import { posix } from 'node:path';
import { openApiEntry } from '@evidence/api';
import { describeStoryExpectation, storyRoleLabel } from '@evidence/model-core';
import { WORKSPACE_RELATIVE_PATHS } from '@evidence/model-io';
import {
  canonicalStepRef,
  compactCanonicalJson,
  groupDefinedBy,
  storyOperation,
} from '@evidence/schema';
import type { StoryReport, StoryOperationBinding } from './storyReferences.js';

const { storiesDir, releaseDir } = WORKSPACE_RELATIVE_PATHS;
const release = posix.relative(storiesDir, releaseDir);
const actions = {
  create: '创建',
  read: '查看',
  list: '浏览',
  issue: '签发',
  update: '修改',
  replace: '替换',
  delete: '删除',
};
function sentence(
  step: {
    sourceStepId?: string;
    actorLabel?: string;
    entityLabel?: string;
    activity?: string;
    operation?: keyof typeof actions;
  },
  ref: string,
) {
  if (!step.operation) return ref;
  const verb =
    step.activity === step.sourceStepId
      ? actions[step.operation]
      : step.activity;
  return `${step.actorLabel}${verb}《${step.entityLabel}》`;
}
const inline = (value: string) =>
  value
    .replace(/\r\n?|\n/gu, ' / ')
    // Strip terminal controls before applying our own interactive styling.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, '');
const markdownText = (value: string) =>
  inline(value)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/([\\`*_{}[\]()#+.!|~=-])/gu, '\\$1');

/** Text and Markdown follow the same source sections, not inferred graph acts. */
export function renderStoryReport(
  reports: readonly StoryReport[],
  {
    publication,
    markdown,
    compact,
    color,
  }: {
    /** Only the two published Markdown files have separate headings. */
    publication?: 'business' | 'system';
    markdown: boolean;
    compact?: boolean;
    color?: boolean;
  },
) {
  const text = markdown ? markdownText : inline;
  const code = (value: string) =>
    markdown ? `\`${inline(value).replaceAll('`', '&#96;')}\`` : inline(value);
  const heading = (level: number, value: string) =>
    markdown
      ? `${'#'.repeat(level)} ${value}`
      : color
        ? `\u001b[${level === 2 ? '36' : '1'}m${value}\u001b[0m`
        : value;
  const title =
    publication === 'system'
      ? '系统故事'
      : publication === 'business'
        ? '业务故事'
        : '故事';
  const lines = [heading(1, title), ''];
  if (!reports.length) lines.push(`当前模型中尚无${title}。`);
  const paragraph = (value: string) => {
    for (const part of value.trim().split(/\r?\n\s*\r?\n/u))
      lines.push(text(part), '');
  };
  function renderBindings(bindings: readonly StoryOperationBinding[]) {
    if (!bindings.some(({ use }) => use.origin === 'explicit'))
      lines.push('尚未绑定操作');
    for (const {
      method,
      path,
      operationId,
      pointer,
      relations,
      use,
    } of bindings) {
      const target = pointer.replaceAll('(', '%28').replaceAll(')', '%29');
      const link = markdown
        ? `[${code(operationId)}](${release}/${openApiEntry}${target})`
        : code(operationId);
      const detail = [
        use.origin === 'required_dependency'
          ? `必要读取：${use.dependency}`
          : '操作',
        code(`${method} ${path}`),
        link,
        ...relations.map(code),
        use.businessStoryId &&
          code(`${use.businessStoryId}/${use.sceneId}#${use.stepId}`),
        use.targetRef && `目标 ${code(use.targetRef)}`,
        use.expectedStatus && `预期 ${use.expectedStatus}`,
      ].filter(Boolean);
      lines.push(`- ${detail.join(' · ')}`);
    }
  }
  for (const story of reports) {
    const { replay, readiness } = story;
    const business = story.type === 'business_story';
    const category =
      business || !publication
        ? ''
        : story.type === 'domain_story'
          ? '领域故事 · '
          : '履约故事 · ';
    const simulation =
      replay?.provenance === 'simulation' ||
      ('provenance' in story && story.provenance === 'simulation');
    if (markdown) lines.push(`<a id="story-${story.id}"></a>`, '');
    lines.push(
      heading(
        2,
        `${category}${text(story.title)}${simulation ? ' · 含模拟样例' : ''}`,
      ),
      '',
      code(story.id),
      '',
    );
    if (!compact && story.description) paragraph(story.description);
    if (business && story.draft)
      lines.push('叙事草稿 · 暂无可回放的操作。', '');
    if (replay && !(business && story.draft)) {
      const states = {
        passed: '通过',
        failed: '未通过',
        incomplete: '条件不完整',
        narrative_only: '仅叙述',
      };
      lines.push(`离线回放：${states[replay.status]}（模拟，未请求服务）`);
      for (const gap of replay.gaps) {
        const ref =
          gap.sceneId && gap.stepId
            ? canonicalStepRef(gap.sceneId, gap.stepId)
            : undefined;
        lines.push(`- ${ref ? `${code(ref)} · ` : ''}${text(gap.message)}`);
      }
      if (readiness)
        lines.push(
          `验收已编译：${readiness.compiledPrefixLength}/${readiness.steps.length} 步`,
        );
      lines.push('');
    }
    if (!business) {
      lines.push(`上下文：${text(story.contextLabel)}`, '');
      if (story.type === 'fulfillment_story' && story.forkedFrom) {
        const { storyId, stepId } = story.forkedFrom;
        lines.push(`分支起点：${code(canonicalStepRef(storyId, stepId))}`, '');
      }
      for (const [i, step] of story.steps.entries()) {
        lines.push(
          heading(3, `${i + 1}. ${text(sentence(step, step.id))}`),
          '',
          `${code(canonicalStepRef(story.id, step.id))} · ${publication ? step.operation : storyOperation(step.operation).action}`,
        );
        renderBindings(step.bindings);
        lines.push('');
      }
    }
    const steps = replay?.steps ?? [];
    const occurrences = groupDefinedBy(steps, (step) => step.sceneId);
    // Materialized query prerequisites precede their source invocation. Keep them
    // with that invocation rather than appending them after the final act.
    if (business) {
      const sceneIds = new Set(story.scenes.map(({ id }) => id));
      if (story.assembly) {
        sceneIds.add(story.id);
        for (const id of story.assembly.prerequisites ?? []) sceneIds.add(id);
      }
      let pending: typeof steps = [];
      for (const [id, group] of occurrences) {
        if (!sceneIds.has(id)) {
          pending.push(...group);
          occurrences.delete(id);
        } else if (pending.length) {
          occurrences.set(id, pending.concat(group));
          pending = [];
        }
      }
      if (pending.length) occurrences.set(story.id, pending);
    }
    const results = new Map(
      replay?.results.map((item) => [
        canonicalStepRef(item.sceneId, item.stepId),
        item,
      ]),
    );
    let ordinal = 0;
    const renderSteps = (id: string) => {
      const group = occurrences.get(id);
      if (!group) return;
      occurrences.delete(id);
      for (const step of group) {
        const { receipt, ref } = step;
        const result = results.get(ref);
        const headline = receipt?.narrative.headline ?? sentence(step, ref);
        const origin =
          step.sourceRef && step.sourceRef !== ref
            ? ` ← ${code(step.sourceRef)}`
            : '';
        lines.push(
          heading(4, `${++ordinal}. ${text(headline)}`),
          '',
          code(ref) + origin,
        );
        if (receipt) {
          const { actor, recipient, workObject } = receipt.activity;
          const role = `${storyRoleLabel(actor)}${recipient ? ` → ${storyRoleLabel(recipient)}` : ''}`;
          lines.push(
            `${text(receipt.timing.displayDate)} · ${text(role)}${receipt.provenance === 'simulation' ? ' · 模拟样例' : ''}`,
            '',
          );
          for (const parent of receipt.prerequisites)
            lines.push(
              `- 承接第 ${parent.previousStepIndex} 步：${text(parent.businessSummary)}`,
            );
          if (receipt.prerequisites.length) lines.push('');
          if (!compact) paragraph(receipt.narrative.prose);
          const roles = workObject.playedRoles.map(
            ({ roleLabel }) => roleLabel,
          );
          const document = receipt.documentCard;
          lines.push(
            `单据：${text(document.title)}${roles.length ? `（扮演：${text(roles.join('、'))}）` : ''}`,
          );
          for (const fields of [
            document.submittedFields,
            document.systemFields,
          ])
            for (const { label, value, explanation } of fields)
              lines.push(
                `- ${text(label)}：${text(value)}${explanation ? `（${text(explanation)}）` : ''}`,
              );
          if (receipt.expectation)
            lines.push(
              '',
              `${receipt.expectation.isControlGap ? '协同闭环待补' : '协同待办'}：${text(describeStoryExpectation(receipt.expectation))}`,
            );
        } else if (result) {
          if (!compact && step.narration) paragraph(step.narration);
          if (result.provenance === 'simulation') lines.push('模拟样例');
          const value = result.result;
          if (value && 'kind' in value) lines.push(`拒绝：${value.status}`);
          else if (value) {
            const items = 'id' in value ? [value] : value;
            if (!items.length) lines.push('没有匹配的记录。');
            for (const item of items) {
              lines.push(`- ${text(item.id)}`);
              if (!item.data) continue;
              for (const field of Object.keys(item.data).sort()) {
                const raw = item.data[field];
                if (field === 'id' && raw === item.id) continue;
                lines.push(
                  `  - ${text(field)}：${text(typeof raw === 'string' ? raw : compactCanonicalJson(raw))}`,
                );
              }
            }
          }
        }
        if (business && step.bindings) renderBindings(step.bindings);
        lines.push('');
      }
    };
    if (business) {
      let sectionId: string | undefined;
      let act = 0;
      for (const scene of story.scenes) {
        if (sectionId !== scene.sectionId) {
          sectionId = scene.sectionId;
          lines.push(heading(3, `第 ${++act} 幕 · ${text(scene.title)}`), '');
        }
        if (scene.kind === 'narrative') paragraph(scene.text);
        else {
          renderSteps(scene.id);
          // Graph replay uses the assembly ID for the root and the template ID for prerequisites.
          if (story.assembly)
            renderSteps(scene.kind === 'domain' ? scene.storyRef : story.id);
        }
      }
    } else if (steps.length) lines.push(heading(3, '回放实例'), '');
    for (const id of occurrences.keys()) renderSteps(id);
  }
  return lines.join('\n').trimEnd();
}
