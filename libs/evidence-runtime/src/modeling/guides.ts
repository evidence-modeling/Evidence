import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type {
  ModelingBase,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import type {
  GuideExamples,
  GuideRequest,
  GuideSection,
  GuideTopic,
} from './guide-content.js';
import { patternGuide } from './guide-patterns.js';
import { playbookGuides } from './guide-playbook.js';
import { referenceGuides } from './guide-reference.js';

export const MODELING_GUIDE_VERSION = 'EML-2';
type Response = z.infer<typeof ModelingReadGuideResponseSchema>;

export const modelingGuides: Record<GuideTopic, GuideSection> = {
  ...referenceGuides,
  ...playbookGuides,
  patterns: patternGuide,
};

function executableExamples({ eml = [] }: GuideExamples) {
  return eml
    .filter(({ rejection }) => !rejection)
    .map(({ program }) => program);
}

function renderSection(section: GuideSection) {
  const entries = section.entries ?? [];
  return {
    title: section.title,
    text: [
      `${MODELING_GUIDE_VERSION} · ${section.use}`,
      ...(section.functions ? [`可用接口：${section.functions}`] : []),
      ...entries.map(({ title, use }) => `${title}：${use}`),
      `反例：${section.counterexample}`,
    ].join('\n'),
    examples: [
      ...executableExamples(section),
      ...(section.actions ?? []),
      ...entries.flatMap((entry) => [
        ...(entry.actions ?? []).map((action) => `${entry.title}：${action}`),
        ...executableExamples(entry),
      ]),
    ],
  };
}

const pageSize = 2;
const sections = new Map(
  Object.entries(modelingGuides).map(([topic, section]) => [
    topic,
    renderSection(section),
  ]),
);

export class GuidePages {
  private readonly pages = new Map<
    string,
    { binding: string; offset: number }
  >();

  read(args: GuideRequest, base: ModelingBase, authority: string): Response {
    const topics = [...new Set(args.topics)];
    const binding = JSON.stringify([authority, base, topics]);
    const page = args.cursor
      ? this.pages.get(args.cursor)
      : { binding, offset: 0 };
    if (page?.binding !== binding)
      return { status: 'stale', base, reason: 'cursor.expired' };
    const next = page.offset + pageSize;
    let nextCursor: string | undefined;
    if (next < topics.length) {
      const oldest = this.pages.keys().next();
      if (this.pages.size === 128 && !oldest.done)
        this.pages.delete(oldest.value);
      nextCursor = randomUUID();
      this.pages.set(nextCursor, { binding, offset: next });
    }
    return {
      status: 'ok',
      base,
      data: {
        version: MODELING_GUIDE_VERSION,
        sections: topics.slice(page.offset, next).map((topic) => {
          const section = sections.get(topic);
          if (!section) throw Error(`Unknown shipped modeling guide: ${topic}`);
          return { topic, ...section };
        }),
        nextCursor,
      },
    };
  }
}
