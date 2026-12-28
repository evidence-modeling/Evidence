import type { ModelingRequest } from '@evidence/protocol/modeling';

export type GuideRequest = Extract<
  ModelingRequest,
  { name: 'read_guide' }
>['arguments'];
export type GuideTopic = GuideRequest['topics'][number];

export interface GuideExample {
  program: string;
  rejection?: { status: 'invalid' | 'needs_facts'; code: string };
}

export interface GuideExamples {
  eml?: readonly GuideExample[];
  actions?: readonly string[];
}

export interface GuideEntry extends GuideExamples {
  title: string;
  use: string;
}

export interface GuideSection extends GuideEntry {
  functions?: string;
  counterexample: string;
  entries?: readonly GuideEntry[];
}
