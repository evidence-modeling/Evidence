import { randomUUID } from 'node:crypto';
import { readRegularFile } from '@evidence/model-io';
import { resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';
import {
  createWorkbenchPromptFactory,
  openEditor,
  openModelingWorkbench,
  type ModelingWorkbench,
} from '@evidence/runtime';
import {
  modelingConfig,
  type ResolveModelingConfig,
} from './modelingConfig.js';
import {
  ModelingWorkbenchActionSchema,
  type ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import { getWorkspace } from '../model.js';
import {
  stringOption,
  type CommandContext,
  type CommandOptions,
} from '../context.js';

type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
const reasons: Record<Blocked['reason'], string> = {
  facts: '需要业务事实',
  invalid: '工作稿无效',
  approval: '等待本次修改批准',
  stale: '版本已变化；请重新核对',
  unknown: '写入结果未知；请查证原操作',
  denied: '操作未获授权或已被拒绝',
  failed: '任务未完成',
};
function verificationLabel({
  verificationStatus,
  passed,
}: {
  verificationStatus?: 'passed' | 'failed' | 'incomplete' | 'narrative_only';
  passed: boolean;
}) {
  if (!verificationStatus) return passed ? '通过' : '存在缺口';
  return {
    passed: '通过',
    failed: '验证失败',
    incomplete: '验证未完成',
    narrative_only: '仅叙述',
  }[verificationStatus];
}

export function describeWorkbenchEvent(
  event: ModelingWorkbenchEvent,
): string[] {
  switch (event.kind) {
    case 'task.started':
      return [
        `${event.mode === 'R' ? '仅讨论 / 只读' : '编辑模型'} · v${event.base.revision}${event.title ? ` · ${event.title}` : ''}`,
      ];
    case 'task.activity': {
      const state =
        event.outcome === 'needs_approval'
          ? '等待批准'
          : event.outcome === 'needs_facts'
            ? '等待补充事实'
            : event.outcome === 'cancelled'
              ? '已停止'
              : { started: '进行中', completed: '已完成', failed: '失败' }[
                  event.status
                ];
      return [
        `${state} · ${event.label}${event.detail && event.detail !== state ? `：${event.detail}` : ''}`,
        ...(event.items ?? []).map(
          (item) =>
            `  ${item.category === 'write' && event.outcome !== 'committed' ? '拟' : ''}${item.label}${item.detail ? ` · ${item.detail}` : ''}`,
        ),
      ];
    }
    case 'assistant.draft':
    case 'task.redacted':
      // Neither a transient draft nor redacted history is a printable answer.
      return [];
    case 'source.resolved':
      return event.sources.map(
        ({ title, field, value }) =>
          `来源 ${title} · ${field}: ${JSON.stringify(value)}`,
      );
    case 'draft.checked':
      return [
        '预检差异 · 未保存',
        ...event.diff.map(
          (item) =>
            `${item.field}: ${'before' in item ? JSON.stringify(item.before) : '（新增）'} → ${'after' in item ? JSON.stringify(item.after) : '（移除）'}`,
        ),
        ...event.impact.map(({ summary }) => `影响：${summary}`),
        ...(event.rehearsals ?? []).map(
          (run) =>
            `候选演练 · ${run.title} · ${run.compiledCount}/${run.totalCount} · ${verificationLabel(run)}`,
        ),
        ...event.gaps.map(({ message }) => `缺口：${message}`),
      ];
    case 'task.blocked': {
      const reason =
        event.code === 'context_overflow'
          ? '模型上下文空间不足；请缩小问题范围后重试'
          : event.code === 'output_truncated'
            ? '模型输出未完成；请缩小任务范围后重试'
            : reasons[event.reason];
      return [
        ...(event.proposal?.facts ?? [reason]),
        ...(event.questions ?? []),
        ...(event.candidates ?? []),
        ...(event.diagnostics?.map(
          ({ message, line, column }) => `${line}:${column} ${message}`,
        ) ?? []),
        ...(event.operationRef ? [`原操作：${event.operationRef.id}`] : []),
      ];
    }
    case 'model.committed':
      return [`已保存 v${event.base.revision} · 原操作 ${event.operationId}`];
    case 'rehearsal.finished':
      return [
        `${event.mode === 'what_if' ? '假设推演（不写入）' : '正式回放'} · ${event.compiledCount}/${event.totalCount} · ${verificationLabel(event)}`,
        ...event.gaps.map(({ message }) => message),
      ];
    case 'task.finished':
      return [
        `${{ completed: '本轮已结束', blocked: '本轮暂停', cancelled: '本轮已取消', failed: '本轮失败' }[event.status]} · ${event.saved ? '已保存' : '无新保存'} · ${event.verified ? '正式回放通过' : '未通过正式回放验证'}`,
        ...(event.answer ? [event.answer] : []),
        ...(event.unresolved?.filter(
          (question, index, all) =>
            question !== event.answer && all.indexOf(question) === index,
        ) ?? []),
      ];
  }
}

export async function workbenchCommand(
  actionName: string,
  options: CommandOptions,
  ctx: CommandContext,
  resolveModel?: ResolveModelingConfig,
  interactive?: Interface,
) {
  const flow = stringOption(options.flow);
  const step = stringOption(options.step);
  const input = stringOption(options.input);
  const omit = stringOption(options.omit);
  const text = stringOption(options.prompt);
  const verify = stringOption(options.operation);
  const action = ModelingWorkbenchActionSchema.optional().parse(
    actionName === 'apply' || actionName === 'preview'
      ? {
          kind: 'eml',
          intent: actionName,
          program: input
            ? readRegularFile(resolve(ctx.cwd, input))?.toString('utf8')
            : undefined,
        }
      : actionName === 'replay'
        ? { kind: 'replay' }
        : actionName === 'what-if'
          ? { kind: 'what_if', omit: omit ? [omit] : [] }
          : actionName === 'ask'
            ? { kind: 'prompt', text }
            : undefined,
  );
  if (
    !action &&
    (actionName !== 'verify' || !verify || !/^[\da-f-]{36}$/i.test(verify))
  )
    throw Error(
      'Expected preview, apply, replay, what-if, ask, or verify --operation <uuid>',
    );
  if ((action?.kind === 'replay' || action?.kind === 'what_if') && !flow)
    throw Error('Specify --flow');
  if (step && !flow) throw Error('Specify --flow with --step');
  const mode =
    action?.kind === 'eml' ||
    (action?.kind === 'prompt' && options.edit === true)
      ? 'W'
      : 'R';
  const taskId = randomUUID();
  const root = getWorkspace(ctx, options).root;
  const prompt =
    action?.kind === 'prompt'
      ? createWorkbenchPromptFactory(resolveModel ?? modelingConfig())
      : undefined;
  const editor = await openEditor(root, { readOnly: mode === 'R' });
  const binaryOutput = options.json === true;
  const terminal =
    mode === 'W' && process.stdin.isTTY && !binaryOutput
      ? (interactive ??
        createInterface({ input: process.stdin, output: process.stderr }))
      : undefined;
  const cancellation = new AbortController();
  let task: ModelingWorkbench | undefined;
  let card: Blocked['proposal'];
  let unsuccessful = false;
  let rehearsalFailed = false;
  const abort = () => {
    cancellation.abort();
    task?.cancel();
  };
  process.on('SIGINT', abort);
  (interactive ?? terminal)?.on('SIGINT', abort);
  try {
    task = await openModelingWorkbench(editor, {
      taskId,
      selection: flow ? { flowId: flow, stepRef: step } : undefined,
      prompt,
      authorize: () => ({
        subject: 'desktop-modeler',
        client: taskId,
        task: taskId,
        mode,
        contexts: 'all',
        expires: Number.MAX_SAFE_INTEGER,
        createContexts: mode === 'W',
        ...(terminal && { approver: taskId }),
      }),
      notify(event) {
        if (event.kind === 'task.blocked') card = event.proposal;
        if (event.kind === 'task.finished')
          unsuccessful = event.status !== 'completed';
        if (event.kind === 'rehearsal.finished')
          rehearsalFailed = !event.passed;
        if (event.kind === 'assistant.draft') return;
        if (binaryOutput) ctx.stdout(JSON.stringify(event));
        else for (const line of describeWorkbenchEvent(event)) ctx.stdout(line);
      },
    });
    cancellation.signal.throwIfAborted();
    if (!action && verify) {
      const result = await task.port.call('inspect', {
        view: 'operation',
        ref: { kind: 'operation', id: verify },
      });
      ctx.stdout(JSON.stringify(result));
      return 0;
    }
    if (!action) throw Error('ACTION_REQUIRED');
    await task.run(randomUUID(), action);
    while (card && terminal && !cancellation.signal.aborted) {
      const reviewed: NonNullable<Blocked['proposal']> = card;
      card = undefined;
      try {
        const answer = await terminal.question(
          reviewed.facts
            ? '确认上述经办授权事实（不保存修改）？[y/N] '
            : '批准以上具体修改？[y/N] ',
          {
            signal: cancellation.signal,
          },
        );
        await task.decide({
          proposalRef: reviewed.proposalRef,
          digest: reviewed.digest,
          approved: answer === 'y',
        });
      } catch (error) {
        if (!cancellation.signal.aborted) throw error;
      }
    }
    return cancellation.signal.aborted
      ? 130
      : unsuccessful || rehearsalFailed
        ? 1
        : 0;
  } finally {
    process.off('SIGINT', abort);
    (interactive ?? terminal)?.off('SIGINT', abort);
    if (!interactive) terminal?.close();
    try {
      await task?.close();
    } finally {
      await editor.close();
    }
  }
}
