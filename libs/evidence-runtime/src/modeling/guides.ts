import type {
  ModelingBase,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import type { z } from 'zod';
import { conceptGuides } from './guide-concepts.js';
import {
  guideIndex,
  type GuideDocument,
  type GuidePath,
  type GuideRequest,
} from './guide-content.js';
import { diagnosticGuides } from './guide-diagnostics.js';
import { patternGuides } from './guide-patterns.js';
import { playbookGuides } from './guide-playbook.js';
import { referenceGuides } from './guide-reference.js';

export const MODELING_GUIDE_VERSION = 'modeling-guides-3';

type Response = z.infer<typeof ModelingReadGuideResponseSchema>;

export const modelingGuides: Readonly<Record<GuidePath, GuideDocument>> = {
  index: {
    title: 'Evidence 建模指南 · Business Modeling Skill',
    kind: 'index',
    text: `从业务事实、权责和依据出发，形成一份可审核、可演练的模型。先分析，再用故事表达；让业务人员核对结果，不要求他们选择技术分类。商业常识只能补模拟方案，不能替代原件、已确认口径、宿主授权或实际校验。
首稿从 methods/first-draft 开始。按任务查 methods，按概念边界查 concepts，按业务信号查 patterns，写程序查 eml，修正错误查 diagnostics。用 read_guide({path:"…"}) 直接读所需页。匹配和示例仅供参考，示例的主体、金额、期限和业务链不是当前项目事实。`,
    related: guideIndex,
  },
  ...conceptGuides,
  ...playbookGuides,
  ...referenceGuides,
  ...patternGuides,
  ...diagnosticGuides,
};

// Embed the same guidance available to read_guide without passing example data
// or recording a tool consultation the assistant never made.
export function guideInstructions(...paths: GuidePath[]): string {
  return paths
    .map((path) => {
      const { title, text } = modelingGuides[path];
      return `【${title} · ${path}】\n${text}`;
    })
    .join('\n');
}

// Paths select own bundled keys, never inherited properties or filesystem paths.
function isGuidePath(path: string): path is GuidePath {
  return Object.hasOwn(modelingGuides, path);
}

export function guideTitle(path: string): string | undefined {
  return isGuidePath(path) ? modelingGuides[path].title : undefined;
}

export function readGuide(args: GuideRequest, base: ModelingBase): Response {
  const path = args.path ?? 'index';
  if (!isGuidePath(path)) {
    return {
      status: 'invalid_arguments',
      reason: 'guide.not_found',
      next: { path: 'index' },
    };
  }
  const { title, kind, text, related, eml } = modelingGuides[path];
  let examples: string[] | undefined;
  if (eml) {
    for (const { program, rejection } of eml) {
      if (!rejection) (examples ??= []).push(program);
    }
  }
  return {
    status: 'ok',
    base,
    data: {
      version: MODELING_GUIDE_VERSION,
      path,
      title,
      kind,
      text,
      ...(examples && { examples }),
      related: related.map(({ path: relatedPath, when }) => ({
        path: relatedPath,
        title: modelingGuides[relatedPath].title,
        when,
      })),
    },
  };
}

type DiagnosticPath = Extract<GuidePath, `diagnostics/${string}`>;

const diagnosticFamilies: Readonly<Partial<Record<string, DiagnosticPath>>> = {
  syntax: 'diagnostics/syntax',
  builtin: 'diagnostics/syntax',
  name: 'diagnostics/references',
  reference: 'diagnostics/references',
  identity: 'diagnostics/references',
  flow: 'diagnostics/references',
  evidence: 'diagnostics/evidence',
  confirmation: 'diagnostics/evidence',
  channel: 'diagnostics/evidence',
  representation: 'diagnostics/evidence',
  type: 'diagnostics/semantics',
  context: 'diagnostics/semantics',
  role: 'diagnostics/semantics',
  resource: 'diagnostics/semantics',
  domainStory: 'diagnostics/semantics',
  readStory: 'diagnostics/semantics',
  rule: 'diagnostics/semantics',
  money: 'diagnostics/semantics',
  deadline: 'diagnostics/semantics',
  story: 'diagnostics/semantics',
  journey: 'diagnostics/semantics',
  capability: 'diagnostics/semantics',
  attribute: 'diagnostics/semantics',
  relationship: 'diagnostics/semantics',
  patch: 'diagnostics/repair',
  transaction: 'diagnostics/repair',
};

export function diagnosticGuide(code: string): string | undefined {
  if (
    code.endsWith('.notFound') ||
    code === 'story.stepNotFound' ||
    code === 'field.unknown'
  ) {
    return 'diagnostics/references';
  }
  if (
    code === 'rehearsal.missing_as_of' ||
    code === 'rehearsal.missing' ||
    code === 'rehearsal.missing-observation'
  ) {
    return 'diagnostics/repair';
  }
  if (
    code === 'entity.channelEntry.subject' ||
    code === 'entity.channelRound.unreachable'
  )
    return 'diagnostics/evidence';
  if (
    code.startsWith('entity.roleRefs.') ||
    code.startsWith('entity.responsibleRole.') ||
    code === 'entity.roleContext.kind'
  )
    return 'diagnostics/semantics';
  const dot = code.indexOf('.');
  if (dot < 0) return undefined;
  const family = code.slice(0, dot);
  return Object.hasOwn(diagnosticFamilies, family)
    ? diagnosticFamilies[family]
    : undefined;
}
