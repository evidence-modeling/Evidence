import type { DomainModelDocument } from '@evidence/schema';
import {
  analyzeTraceability,
  buildFmCheckReport,
  digestOf,
  type FmCheckReport,
  type TraceabilityDocument,
} from '@evidence/model-core';
import { readStableModelRoot } from '@evidence/model-io';

export interface ModelSources {
  model: DomainModelDocument;
  sourceIssues: readonly string[];
  digest: string;
  rereadDigest: () => Promise<string>;
}

export const loadModelSources = async (
  modelRoot: string,
): Promise<ModelSources> => {
  const loaded = await readStableModelRoot(modelRoot);
  return {
    model: loaded.document,
    sourceIssues: loaded.issues.map(
      (issue) => `${issue.path}: ${issue.message}`,
    ),
    digest: loaded.digest,
    rereadDigest: loaded.rereadDigest,
  };
};

export const modelSourcesFromDocument = (
  model: DomainModelDocument,
): ModelSources => {
  const digest = digestOf(model);
  return {
    model,
    sourceIssues: [],
    digest,
    rereadDigest: async () => digest,
  };
};

export interface NativeFmCheckOptions {
  scopeRefs?: readonly string[];
  detectInputChange?: boolean;
}

export interface NativeFmCheckOutcome {
  report: FmCheckReport;
  traceability: TraceabilityDocument;
}

export const runNativeFmCheck = async (
  sources: ModelSources,
  options: NativeFmCheckOptions = {},
): Promise<NativeFmCheckOutcome> => {
  const traceability = analyzeTraceability(sources.model).document;
  const currentDigest =
    options.detectInputChange === false
      ? undefined
      : await sources.rereadDigest();
  const outcome = buildFmCheckReport({
    model: sources.model,
    sourceIssues: sources.sourceIssues,
    modelDigest: sources.digest,
    ...(currentDigest === undefined
      ? {}
      : { currentDigest: () => currentDigest }),
    ...(options.scopeRefs === undefined
      ? {}
      : { scopeRefs: options.scopeRefs }),
  });

  return {
    report: outcome.report,
    traceability,
  };
};
