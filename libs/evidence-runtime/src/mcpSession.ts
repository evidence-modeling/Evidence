import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  AgentTurnFocus,
  LiveDeliveryInput,
  McpWriteSettlement,
  PatchTransaction,
} from '@evidence/protocol/agent';
import { createReadStoryProjection } from '@evidence/api';
import type { SensorsEngine } from '@evidence/sensors';
import type { SensorReport } from '@evidence/model-core';
import {
  createReadStorySynthesizer,
  type MaintainReads,
  type ModelSelection,
} from '@evidence/model-session';
import {
  createInProcessMcpSession,
  type EvidenceMcpAppRequest,
  type EvidenceMcpAppResult,
  type McpBridgeContext,
  type McpPatchInput,
  type McpPatchResult,
} from '@evidence/mcp';
import {
  configForModelDirectory,
  openWorkspace,
  readModelDirectory,
  workspacePaths,
} from '@evidence/model-io';
import type { WorkspaceEditor } from './editor.js';
import { parseLiveDeliveryInput } from './liveInput.js';
import {
  prepareMcpTurn,
  type McpTurnContext,
} from './mcpSessionTurnPreparation.js';
import {
  awaitMcpWriteApproval,
  checkMcpWriteAccess,
  prepareMcpWrite,
  type ApproveMcpWrite,
  type McpWriteRejection,
} from './mcpSessionWritePolicy.js';
import { markMcpReviewApplied } from './mcpSessionReviewPolicy.js';
import { readDelivery } from './readDelivery.js';
import { storyReadinessFor } from './storyService.js';

export type ActiveMcpTurn = McpTurnContext & {
  id: string;
  controller: AbortController;
  readonly sessionToken?: string;
  readonly running: boolean;
};

export function createRuntimeMcpSession({
  rootPath,
  implementationSnapshot,
  sensors,
  publishReport,
  getTurn,
  approve,
  writePolicy = approve ? 'approve-each-write' : 'session-authorized',
  onCommit,
}: {
  rootPath: string;
  implementationSnapshot?: WorkspaceEditor['implementationSnapshot'];
  sensors?: Pick<SensorsEngine, 'runFullSensors'>;
  publishReport: (report: SensorReport) => void;
  getTurn: () => ActiveMcpTurn | null;
  approve?: ApproveMcpWrite;
  writePolicy?: 'approve-each-write' | 'session-authorized';
  onCommit: (transaction: PatchTransaction) => void;
}) {
  const workspace = workspacePaths(rootPath);
  const getDeliveryPolicy = () =>
    configForModelDirectory(workspace.model).delivery;
  const maintainReads: MaintainReads = createReadStorySynthesizer(
    createReadStoryProjection(getDeliveryPolicy),
  );
  const session = createInProcessMcpSession({
    getDeliveryPolicy,
    maintainReads,
    rootPath,
    modelRoot: workspace.model,
    implementationSnapshot,
    sensors,
    publishReport,
    storyReadiness: (document) => storyReadinessFor(rootPath, document),
    loadSavedDelivery: () => readDelivery(openWorkspace(rootPath).model),
    stageGateUsesSavedSources: true,
    loadDocument: async () =>
      (await readModelDirectory(openWorkspace(rootPath).model)).document,
  });
  let publishedSelection: ModelSelection = { kind: 'none' };
  const requiresWriteApproval = (turn: ActiveMcpTurn) =>
    !!turn.review || writePolicy === 'approve-each-write';

  const commit = (
    request: McpPatchInput,
    expectedRevision: number,
    {
      sessionToken,
      operationId,
    }: McpBridgeContext & { operationId?: string } = {},
    validateOnly = false,
  ) => {
    const turn = getTurn();
    const review = turn?.review;
    const reject = ({
      error,
      requiredAction,
      code = 'review.required',
      keepReview = false,
    }: McpWriteRejection) => {
      if (review && !validateOnly && !keepReview) review.rejected = true;
      return {
        result: session.rejected(
          error,
          code,
          requiredAction ? { code, requiredAction } : undefined,
        ).result,
        transaction: undefined,
      };
    };
    const live = session.snapshot();
    const denied = checkMcpWriteAccess(
      turn,
      sessionToken,
      expectedRevision,
      live?.revision,
    );
    if (denied) return reject(denied);
    try {
      const prepared = prepareMcpWrite(request, live?.document, turn);
      if ('error' in prepared) return reject(prepared);
      const { result, transaction } = session.commitPatch(
        prepared.request,
        expectedRevision,
        turn ? 'agent' : 'mcp',
        validateOnly,
        prepared.validateChanges,
      );
      if (validateOnly) return { result, transaction: undefined };
      if (!result.success && review) review.rejected = true;
      if (!transaction) return { result, transaction: undefined };
      if (review)
        markMcpReviewApplied(
          review,
          request.command,
          session.snapshot()?.document,
        );
      const committed: PatchTransaction = {
        ...transaction,
        id: operationId ?? randomUUID(),
        turnId: turn?.id ?? randomUUID(),
        baseRevision: expectedRevision,
        revision: result.revision,
        ...(turn?.focusNodeId != null && { focusNodeId: turn.focusNodeId }),
      };
      try {
        onCommit(committed);
      } catch {
        // Notification failure cannot roll back an already committed revision.
      }
      return { result, transaction: committed };
    } catch (error) {
      return reject({
        error: error instanceof Error ? error.message : '模型补丁提交失败。',
        requiredAction: 'operator.unknownFailure',
      });
    }
  };
  return {
    modelRoot: workspace.model,
    runSensors: session.runSensors,
    maintainReads,
    beginReview: session.beginBatch,
    snapshot: session.snapshot,
    stageOperator: (
      request: McpPatchInput,
      revision: number,
      operationId?: string,
    ) => commit(request, revision, { operationId }),
    latestReport: session.latestReport,
    dispose: session.dispose,
    replace(input: LiveDeliveryInput) {
      input = parseLiveDeliveryInput(input);
      if (path.resolve(input.rootPath) !== rootPath)
        throw new Error('模型不属于当前项目。');
      const previous = session.snapshot();
      if (previous && input.revision <= previous.revision) return false;
      if (getTurn()) throw new Error('AI 正在编辑模型，请等待本轮结束。');
      session.replace(input);
      return true;
    },
    setCanvasSelection(selection: ModelSelection) {
      publishedSelection = selection;
    },
    prepareTurn(focus?: AgentTurnFocus, expectedRevision?: number) {
      return prepareMcpTurn(
        rootPath,
        session.snapshot(),
        publishedSelection,
        focus,
        expectedRevision,
      );
    },
    commitMcpPatch(
      patch: McpPatchInput,
      expectedRevision: number,
      context?: McpBridgeContext,
    ): McpWriteSettlement {
      const turn = getTurn();
      if (
        context?.sessionToken !== undefined &&
        turn?.running &&
        turn.sessionToken === context.sessionToken &&
        !turn.readOnly &&
        requiresWriteApproval(turn)
      ) {
        if (turn.review) turn.review.rejected = true;
        return {
          success: false,
          error: '写入未获授权。',
          code: 'review.required',
        };
      }
      const { result, transaction } = commit(patch, expectedRevision, context);
      if (!result.success)
        return {
          success: false as const,
          error: result.error,
          code: result.code,
          ...(result.target && { target: result.target }),
        };
      const { appliedCommands, createdIds, createdEntities, operatorResult } =
        result;
      return {
        success: true as const,
        appliedCommands,
        createdIds,
        createdEntities,
        operatorResult,
        transaction,
      };
    },
    async requestSessionPatch(
      patch: McpPatchInput,
      sessionToken: string,
      requestSignal?: AbortSignal,
      operationId?: string,
    ): Promise<McpPatchResult> {
      const context = { sessionToken, operationId };
      const turn = getTurn();
      const revision = session.snapshot()?.revision ?? 0;
      if (
        !turn?.running ||
        turn.sessionToken !== sessionToken ||
        turn.readOnly ||
        turn.controller.signal.aborted
      )
        return commit(patch, revision, context).result;
      if (requestSignal?.aborted) {
        if (turn.review) turn.review.rejected = true;
        return session.rejected('写入请求已取消。', 'request.cancelled').result;
      }
      if (turn.writeScope && revision !== turn.writeScope.revision)
        return commit(patch, revision, context).result;
      if (turn.review?.rejected)
        return session.rejected(
          '本轮审阅已失效，请重新核对。',
          'review.required',
        ).result;
      if (!requiresWriteApproval(turn))
        return commit(patch, revision, context).result;
      if (!approve) {
        if (turn.review) turn.review.rejected = true;
        return session.rejected('写入未获授权。', 'review.required').result;
      }
      const action = structuredClone(patch);
      const signal = requestSignal
        ? AbortSignal.any([turn.controller.signal, requestSignal])
        : turn.controller.signal;
      const allow = await awaitMcpWriteApproval(
        approve,
        turn,
        revision,
        action,
        signal,
      );
      if (!allow || signal.aborted) {
        if (turn.review) turn.review.rejected = true;
        return signal.aborted
          ? session.rejected('写入请求已取消。', 'request.cancelled').result
          : session.rejected('写入未获授权。', 'review.required').result;
      }
      if (getTurn() !== turn)
        return session.rejected('本轮已结束。', 'request.cancelled').result;
      return commit(action, revision, context).result;
    },
    async handleMcpRead(
      request: EvidenceMcpAppRequest,
      context: McpBridgeContext,
    ): Promise<EvidenceMcpAppResult | undefined> {
      const active = getTurn();
      const turn =
        context.sessionToken !== undefined &&
        active?.sessionToken === context.sessionToken
          ? active
          : null;
      const signal = turn?.controller.signal;
      signal?.throwIfAborted();
      switch (request.method) {
        case 'get_app_state':
          return session.client.getAppState({
            selection: turn?.canvas.selection ?? publishedSelection,
            whatIf: turn?.whatIf,
            storyReviewFocus: turn?.storyReviewFocus,
            reviewRequest: turn?.review?.request,
          });
        case 'get_domain_model':
          return session.client.getDomainModel(request);
        case 'get_model_history':
          return session.client.getModelHistory(request);
        case 'preflight_model_operator': {
          const revision = session.snapshot()?.revision ?? 0;
          const { result } = commit(request.request, revision, context, true);
          return {
            value:
              result.success && turn && requiresWriteApproval(turn)
                ? session.rejected(
                    '写入前须取得用户授权。',
                    'review.required',
                    {
                      code: 'review.required',
                      requiredAction: '请用户审核并授权本次变更。',
                    },
                  ).result
                : result,
          };
        }
        case 'run_sensors':
        case 'get_api_diff':
        case 'get_implementation_context':
          return session.client.readModelDiagnostics(request, signal);
        case 'run_stage_gate':
          return session.client.runStageGate(request);
        case 'get_api_topology':
          return session.client.getApiTopology();
        case 'get_api_network_next_hops':
          return session.client.getApiNetworkNextHops(request);
        case 'preview_openapi_contract':
          return session.client.previewOpenApiContract();
        default:
          return undefined;
      }
    },
  };
}
