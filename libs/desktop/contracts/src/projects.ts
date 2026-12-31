import type { DomainModelDocument } from '@evidence/schema';
import type { IntakeClue } from './discussions.js';
import type { DeliveryTopologySummary } from '@evidence/api';
import type {
  ProjectTemplateId,
  ProjectTemplateMeta,
} from '@evidence/model-core';

export interface EvidenceProjectSummary {
  rootPath: string;
  modelDirectory: string;
  name: string;
  modelId: string;
  entityCount: number;
  relationshipCount: number;
  ruleCount: number;
  lastOpenedAt: string;
  exists?: boolean;
  draft?: true;
}

export interface ProjectSourceIssue {
  path: string;
  message: string;
  code?: string;
}

export type IntakeAction = 'bring' | 'discuss' | 'draft';

export interface ProjectSourceHandoff {
  initialPrompt: string;
  intakeAction: IntakeAction;
}

export type InspectDiskResult =
  | {
      success: true;
      rootPath: string;
      document: DomainModelDocument;
      sourceDigest: string;
    }
  | { success: false; error: string };

export interface ReloadProjectInput {
  persistenceId: string;
  sourceDigest: string;
}

export type OpenProjectResult =
  | ({
      success: true;
      project: EvidenceProjectSummary;
      document: DomainModelDocument;
      issues: readonly ProjectSourceIssue[];
      sourceDigest?: string;
      snapshot?: import('@evidence/model-session').EditorSnapshot;
      persistenceId?: string;
    } & Partial<ProjectSourceHandoff>)
  | { success: false; error: string };

export type PersistenceResult =
  | { success: true }
  | { success: false; error: string };

export type PersistenceState =
  | { kind: 'queued' | 'writing' | 'persisted' }
  | { kind: 'conflict' | 'failed' | 'unknown'; error: string };

export type PersistenceStatus = PersistenceState & {
  seq: number;
  persistenceId: string;
  revision: number;
};

export type RecentProjectsResult =
  | { success: true; projects: readonly EvidenceProjectSummary[] }
  | { success: false; error: string };

export type OpenProjectDialogResult =
  | { success: true; rootPath: string }
  | { success: false; canceled: true }
  | { success: false; canceled?: false; error: string };

export type DeliveryPreview = DeliveryTopologySummary;

export type { ProjectTemplateId, ProjectTemplateMeta };

export interface CreateProjectInput {
  targetPath: string;
  createDirectory?: true;
  name: string;
  modelId?: string;
  templateId?: ProjectTemplateId;
}

export type CreateProjectResult =
  | {
      success: true;
      project: EvidenceProjectSummary;
      document: DomainModelDocument;
    }
  | { success: false; error: string };

export type CreateProjectDialogResult =
  | { success: true; targetPath: string }
  | { success: false; canceled: true }
  | { success: false; canceled?: false; error: string };

export type ProjectTemplatesResult =
  | { success: true; templates: readonly ProjectTemplateMeta[] }
  | { success: false; error: string };

export interface StartDraftInput extends ProjectSourceHandoff {
  name: string;
  source?: Pick<IntakeClue, 'origin' | 'material'>;
}

export interface SaveDraftInput {
  rootPath: string;
  persistenceId: string;
}

export type SaveDraftResult =
  | { success: true; rootPath: string; openError?: string }
  | { success: false; canceled: true; error?: never }
  | { success: false; canceled?: false; error: string };
