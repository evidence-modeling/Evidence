import type { FmCheckReport } from '../validation/fmCheck.js';

export type SensorSeverity = 'block' | 'warn' | 'info';

export type SensorSource =
  | 'audit_api'
  | 'check_fm'
  | 'audit_key_data'
  | 'audit_negative_coverage'
  | 'audit_story_complexity'
  | 'stage_gate';

export interface SensorIssue {
  issueId: string;
  severity: SensorSeverity;
  source: SensorSource;
  code: string;
  title?: string;
  message: string;
  targetNodeId?: string;
  apiOperation?: { method: string; path: string };
  contextRef?: string;
  suggestion?: string;
  negativeCoverage?: { ruleRef?: string; capabilityOperation?: string };
}

export interface KeyDataDecision {
  path: string;
  contextRef?: string;
  meaning?: string;
  valueType?: string;
}

export interface KeyDataSummary {
  totalItems: number;
  resolvedCount: number;
  decisionOwedCount: number;
  unresolvedItems: readonly KeyDataDecision[];
}

export interface StageGateSummary {
  target: 'api';
  passed: boolean;
  scopeRefs: readonly string[];
  errors: readonly string[];
}

export interface ApiCoverageSummary {
  totalRoutes: number;
  coverageRatio: number;
  uncoveredEntities: readonly string[];
  breakingChangeCount: number;
  hasBaseline: boolean;
  modelDigest: string;
}

export interface SensorReport {
  documentRevision?: number;
  storyRehearsals?: readonly {
    storyId: string;
    compiledPrefixLength: number;
    totalSteps: number;
  }[];
  apiSummary?: ApiCoverageSummary;
  canPreviewApi?: boolean;
  timestamp: string;
  passed: boolean;
  blockCount: number;
  warnCount: number;
  infoCount: number;
  issues: readonly SensorIssue[];
  keyDataSummary: KeyDataSummary;
  isStageGateReady: boolean;
  stageGate?: StageGateSummary;
  unavailableSensors: readonly SensorSource[];
}

const issue = (
  source: SensorSource,
  severity: SensorSeverity,
  code: string,
  message: string,
  extra: Pick<SensorIssue, 'targetNodeId' | 'contextRef' | 'suggestion'> = {},
  identity = message,
): SensorIssue => ({
  issueId: `${source}:${code}:${identity}`,
  severity,
  source,
  code,
  message,
  ...extra,
});

export type FmCheckIssuesInput = Partial<
  Pick<
    FmCheckReport,
    | 'modelDigest'
    | 'valid'
    | 'consistent'
    | 'complete'
    | 'inputChanged'
    | 'errors'
    | 'gaps'
    | 'scopeRefs'
    | 'advisories'
  >
>;

export interface KeyDataAuditReport {
  valid?: boolean;
  modelId?: unknown;
  keyDataCount?: number;
  counts?: Readonly<Record<string, number>>;
  needsDecision?: readonly KeyDataDecision[];
  derived?: readonly {
    path: string;
    ruleRef?: string;
    sources: readonly string[];
  }[];
  errors?: readonly string[];
  note?: string;
}

export interface StageGateReport {
  passed?: boolean;
  target?: 'api';
  scopeRefs?: readonly string[];
  errors?: readonly string[];
}

const MAX_KEY_DATA = 40;

export const fmCheckIssues = (report: FmCheckIssuesInput): SensorIssue[] => {
  const issues: SensorIssue[] = [];

  for (const message of report.errors ?? []) {
    issues.push(
      issue('check_fm', 'block', 'FM_INCONSISTENT', message, {
        suggestion: '修正引用、合同边界或履约配对后重新运行一致性检查。',
      }),
    );
  }

  for (const message of report.gaps ?? []) {
    issues.push(
      issue('check_fm', 'warn', 'FM_SCOPE_GAP', message, {
        suggestion:
          '补齐责任闭环后再交给下游。HTTP 验收使用故事导出的原生验收计划。',
      }),
    );
  }

  if (report.inputChanged === true) {
    issues.push(
      issue(
        'check_fm',
        'warn',
        'FM_INPUT_CHANGED',
        '检查期间模型输入发生变化，结论已过期。',
        {
          suggestion: '重新运行一致性检查。',
        },
      ),
    );
  }

  for (const { code, entityId, message, suggestion } of report.advisories ??
    []) {
    issues.push(
      issue(
        'check_fm',
        'warn',
        code,
        message,
        {
          targetNodeId: entityId,
          ...(suggestion === undefined
            ? {}
            : {
                suggestion:
                  code === 'ROLE_DOMAIN_NAME_NOT_ANTHROPOMORPHIC'
                    ? `改名为「${suggestion}」后重新检查。`
                    : suggestion,
              }),
        },
        code === 'CONTRACT_CONTEXT_ISOLATED' ? entityId : message,
      ),
    );
  }

  return issues;
};

export const keyDataSummaryOf = (
  report: KeyDataAuditReport,
): { summary: KeyDataSummary; issues: SensorIssue[] } => {
  const unresolved = report.needsDecision ?? [];
  const totalItems = report.keyDataCount ?? 0;
  const summary: KeyDataSummary = {
    totalItems,
    resolvedCount: Math.max(0, totalItems - unresolved.length),
    decisionOwedCount: unresolved.length,
    unresolvedItems: unresolved.slice(0, MAX_KEY_DATA),
  };

  const issues =
    unresolved.length === 0
      ? [
          issue(
            'audit_key_data',
            'info',
            'KEY_DATA_RESOLVED',
            `${totalItems} 项关键数据都有提供方结论。`,
          ),
        ]
      : unresolved.slice(0, MAX_KEY_DATA).map((item) =>
          issue(
            'audit_key_data',
            'warn',
            'KEY_DATA_DECISION_OWED',
            `${item.path} 尚未给出提供方结论${item.meaning === undefined ? '' : `：${item.meaning}`}`,
            {
              targetNodeId: item.path,
              ...(item.contextRef === undefined
                ? {}
                : { contextRef: item.contextRef }),
              suggestion:
                '按“输入凭证／合同参数 → 规则 → 结果”补齐提供方，或补派生规则。',
            },
          ),
        );

  return { summary, issues };
};

export const stageGateSummaryOf = (
  report: StageGateReport,
): StageGateSummary => ({
  target: report.target ?? 'api',
  passed: report.passed === true,
  scopeRefs: report.scopeRefs ?? [],
  errors: report.errors ?? [],
});

const countBy = (
  issues: readonly SensorIssue[],
  severity: SensorSeverity,
): number => issues.filter((item) => item.severity === severity).length;

export const finalizeSensorReport = ({
  issues,
  keyDataSummary,
  stageGate,
  apiSummary,
  unavailableSensors = [],
  now = () => new Date(),
}: {
  issues: readonly SensorIssue[];
  apiSummary?: ApiCoverageSummary;
  keyDataSummary: KeyDataSummary;
  stageGate?: StageGateSummary;
  unavailableSensors?: readonly SensorSource[];
  now?: () => Date;
}): SensorReport => {
  const unique = [
    ...new Map(issues.map((item) => [item.issueId, item])).values(),
  ];
  const blockCount = countBy(unique, 'block');

  return {
    timestamp: now().toISOString(),
    passed: blockCount === 0,
    canPreviewApi: blockCount === 0,
    ...(apiSummary === undefined ? {} : { apiSummary }),
    blockCount,
    warnCount: countBy(unique, 'warn'),
    infoCount: countBy(unique, 'info'),
    issues: unique,
    keyDataSummary,
    isStageGateReady:
      stageGate?.passed === true &&
      keyDataSummary.decisionOwedCount === 0 &&
      blockCount === 0 &&
      (apiSummary === undefined ||
        (apiSummary.uncoveredEntities.length === 0 &&
          apiSummary.breakingChangeCount === 0)),
    ...(stageGate === undefined ? {} : { stageGate }),
    unavailableSensors,
  };
};

const emptyKeyData: KeyDataSummary = {
  totalItems: 0,
  resolvedCount: 0,
  decisionOwedCount: 0,
  unresolvedItems: [],
};

export const buildSensorReport = ({
  fmCheck,
  keyData,
  stageGate,
  unavailableSensors = [],
  now = () => new Date(),
}: {
  fmCheck?: FmCheckIssuesInput;
  keyData?: KeyDataAuditReport;
  stageGate?: StageGateSummary;
  unavailableSensors?: readonly SensorSource[];
  now?: () => Date;
}): SensorReport => {
  const ledger = keyData === undefined ? undefined : keyDataSummaryOf(keyData);
  const issues: SensorIssue[] = [
    ...(fmCheck === undefined ? [] : fmCheckIssues(fmCheck)),
    ...(ledger === undefined ? [] : ledger.issues),
    ...unavailableSensors.map((source) =>
      issue(
        source,
        'block',
        'SENSOR_UNAVAILABLE',
        `无法执行 ${source}，结论不可用。`,
        {
          suggestion: '确认模型目录可读，然后重新运行检查。',
        },
      ),
    ),
  ];

  return finalizeSensorReport({
    issues,
    keyDataSummary: ledger?.summary ?? emptyKeyData,
    ...(stageGate === undefined ? {} : { stageGate }),
    unavailableSensors,
    now,
  });
};
