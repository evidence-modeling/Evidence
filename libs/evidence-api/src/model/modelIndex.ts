import path from 'node:path';

import type { DomainModelDocument } from '@evidence/schema';
import {
  createDomainGraph,
  digestOf,
  evaluateFmCheckContract,
  type DomainGraph,
} from '@evidence/model-core';
import { readStableModelRoot } from '@evidence/model-io';

import {
  errorDiagnostic,
  gapDiagnostic,
  normalizeDiagnostics,
  type Diagnostic,
} from '../diagnostics.js';

export type ModelSnapshot = Readonly<Record<string, string>>;

export interface ModelIndex {
  document: DomainModelDocument;
  graph: DomainGraph;
  check: unknown;
  modelDigest: string;
  diagnostics: readonly Diagnostic[];
  files: ModelSnapshot;
}

export interface LoadModelResult {
  index: ModelIndex | null;
  diagnostics: readonly Diagnostic[];
}

export interface LoadModelDocumentOptions {
  checkReport?: unknown;
  diagnostics?: readonly Diagnostic[];
  files?: ModelSnapshot;
  modelDigest?: string;
}

export const loadModelFromDocument = (
  document: DomainModelDocument,
  options: LoadModelDocumentOptions = {},
): LoadModelResult => {
  document = structuredClone(document);
  const modelDigest = options.modelDigest ?? digestOf(document);
  const diagnostics: Diagnostic[] = [...(options.diagnostics ?? [])];
  const check =
    options.checkReport == null
      ? null
      : evaluateFmCheckContract(options.checkReport, {
          expectedDigest: modelDigest,
          requireComplete: true,
        });
  if (check?.errors.length) {
    diagnostics.push(
      gapDiagnostic(
        'FM_CHECK_INVALID',
        'fm.check.invalid',
        'design',
        'FM 检查未通过或未证明范围完整性',
      ),
    );
  }
  if (check?.stale) {
    diagnostics.push(
      gapDiagnostic(
        'FM_CHECK_STALE',
        'fm.check.stale',
        'design',
        'FM 已变化，投影使用当前模型；旧检查结果不证明当前模型已通过校验',
      ),
    );
  }
  const sorted = normalizeDiagnostics(diagnostics);
  return {
    index: {
      document,
      graph: createDomainGraph(document),
      check: options.checkReport ?? null,
      modelDigest,
      diagnostics: sorted,
      files: options.files ?? {},
    },
    diagnostics: sorted,
  };
};

export const loadModel = async (
  modelDirectory: string,
  checkReport?: unknown,
): Promise<LoadModelResult> => {
  const root = path.resolve(modelDirectory);
  try {
    const loaded = await readStableModelRoot(root, { verifyUnchanged: true });
    if (loaded.changedDuringRead) {
      return {
        index: null,
        diagnostics: [
          errorDiagnostic('SOURCE_CHANGED', 'FM 输入在读取期间发生变化'),
        ],
      };
    }
    if (loaded.issues.length > 0) {
      return {
        index: null,
        diagnostics: loaded.issues.map((issue) =>
          errorDiagnostic('FM_INVALID', issue.message, undefined, issue.path),
        ),
      };
    }
    return loadModelFromDocument(loaded.document, {
      checkReport,
      files: loaded.fileDigests,
      modelDigest: loaded.digest,
    });
  } catch (error) {
    return {
      index: null,
      diagnostics: [
        errorDiagnostic(
          'FM_INVALID',
          `无法读取当前 FM: ${error instanceof Error ? error.message : String(error)}`,
          undefined,
          root,
        ),
      ],
    };
  }
};
