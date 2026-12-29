import type { ModelingRequest } from '@evidence/protocol/modeling';

export type GuideRequest = Extract<
  ModelingRequest,
  { name: 'read_guide' }
>['arguments'];

export type GuidePath =
  | 'index'
  | `concepts/${'context' | 'roles' | 'evidence' | 'obligations' | 'rules' | 'simulation'}`
  | `methods/${'first-draft' | 'local-edit' | 'evolution' | 'alternative' | 'review' | 'rehearsal'}`
  | `eml/${'language' | 'scenes' | 'roles' | 'fulfillment' | 'money' | 'time' | 'assembly' | 'rules' | 'breach' | 'review' | 'edit'}`
  | `patterns/${'procurement' | 'sales' | 'service' | 'repair-return' | 'subscription'}`
  | `diagnostics/${'syntax' | 'references' | 'semantics' | 'evidence' | 'repair'}`;

export interface GuideExample {
  program: string;
  rejection?: { status: 'invalid' | 'needs_facts'; code: string };
}

export interface GuideDocument {
  title: string;
  kind: 'index' | 'guide' | 'example' | 'diagnostic';
  text: string;
  related: readonly { path: GuidePath; when: string }[];
  eml?: readonly GuideExample[];
}

export type GuideDocuments<Category extends string> = Record<
  Extract<GuidePath, `${Category}/${string}`>,
  GuideDocument
>;
