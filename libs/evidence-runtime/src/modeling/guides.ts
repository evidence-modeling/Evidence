import type {
  ModelingBase,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import type { z } from 'zod';
import { conceptGuides } from './guide-concepts.js';
import type {
  GuideDocument,
  GuidePath,
  GuideRequest,
} from './guide-content.js';
import { diagnosticGuides } from './guide-diagnostics.js';
import { patternGuides } from './guide-patterns.js';
import { playbookGuides } from './guide-playbook.js';
import { referenceGuides } from './guide-reference.js';

export const MODELING_GUIDE_VERSION = 'modeling-guides-1';

type Response = z.infer<typeof ModelingReadGuideResponseSchema>;

export const modelingGuides: Readonly<Record<GuidePath, GuideDocument>> = {
  index: {
    title: 'Evidence 建模指南',
    kind: 'index',
    text: '每次读一页。按当前业务目的或诊断选下面的路径，再按相关链接深入；示例是可独立运行的假定案例，不是当前项目的事实或授权。已知路径可以直接访问。',
    related: [
      { path: 'methods/first-draft', when: '把业务材料落成最小完整首稿' },
      { path: 'methods/local-edit', when: '只改一个已知对象或追溯一张原件' },
      { path: 'methods/evolution', when: '扩充已有领域、合同或履约链' },
      { path: 'methods/alternative', when: '比较另一种做法或保存独立第二例' },
      { path: 'methods/review', when: '处理指定实例的批注、假设或争议' },
      { path: 'methods/rehearsal', when: '正式回放或只读推演' },
      { path: 'concepts/context', when: '辨别业务域、义务、角色与凭证的边界' },
      { path: 'eml/language', when: '查 EML 语句、引用与内置签名' },
      { path: 'diagnostics/repair', when: '解释诊断、修稿、补事实或核对提交' },
    ],
  },
  ...conceptGuides,
  ...playbookGuides,
  ...referenceGuides,
  ...patternGuides,
  ...diagnosticGuides,
};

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
