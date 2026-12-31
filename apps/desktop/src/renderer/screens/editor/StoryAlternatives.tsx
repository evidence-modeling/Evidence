import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { collectBlockedStorySteps } from '@evidence/model-core';
import {
  Button,
  Checkbox,
  SelectField,
  SelectItem,
} from '@evidence/desktop-ui-kit';
import {
  modeledStoryOutcomes,
  storyForks,
  readStory,
  SaveBusinessCounterexample,
  storyQueryPolicy,
  storyQueryScope,
} from '@evidence/desktop-feature-story';
import type { WhatIfTriggerEvaluation } from '@evidence/desktop-contracts/story';
import type { AlternativeState } from './storyAlternativeModel';
import type { EditorModeling } from './useEditorModeling';
import type { SourceLine, SourceStories } from './useSourceStories';
import {
  alternativeScope,
  type AlternativeScope,
} from './storyAlternativeModel';
import { StoryAlternativeVariants } from './StoryAlternativeVariants';
import { ScenarioTrial } from './ScenarioTrial';
import { scenarioSummary } from './scenarioResults';

type Props = {
  state: AlternativeState;
  sources: SourceStories;
  line: SourceLine;
  modeling: EditorModeling;
  onClose: () => void;
  onCompare?: () => void;
};
type Trial = {
  scope: AlternativeScope;
  state: AlternativeState;
  isCurrent: () => boolean;
};
const actions = ['凭证缺失', '超时与违约', '比较故事变体', '补充分支'] as const;
type Action = (typeof actions)[number];

function TrialError({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <p role="alert" className="text-destructive">
      推演未完成：{error.message}
      <Button size="xs" type="button" variant="ghost" onClick={retry}>
        重试
      </Button>
    </p>
  );
}

function Omission({ state, scope, isCurrent }: Trial) {
  const { rootPath, persistenceRevision: revision, persistenceId } = state;
  const {
    choices,
    labels,
    plan: { storyId: flowId, title: flowTitle },
  } = scope;
  const [selected, setSelected] = useState<string[]>([]);
  const [omit, setOmit] = useState<string[]>();
  const api = window.evidenceAPI.story;
  const query = useQuery({
    ...storyQueryPolicy,
    queryKey: [
      ...storyQueryScope(persistenceId, rootPath, revision),
      'omit',
      flowId,
      omit,
    ],
    queryFn: omit
      ? ({ signal }) =>
          readStory(signal, () =>
            api.verify({ rootPath, revision, flowId, omit }),
          )
      : skipToken,
  });
  if (!choices.length) return <p>截至此处没有可移除的凭证。</p>;
  const result = query.data;
  const gaps = result?.gaps.filter(({ code }) => code !== 'missing_evidence');
  const executed =
    result && gaps && omit && result.gaps.length - gaps.length === omit.length;
  return (
    <>
      <fieldset className="grid max-h-48 min-w-0 overflow-y-auto">
        <legend className="text-muted-foreground">
          选择暂时移除的凭证，最多 32 项
        </legend>
        {choices.map(({ ref, label, position }) => {
          const checked = selected.includes(ref);
          return (
            <label key={ref} className="flex min-h-control items-center gap-2">
              <Checkbox
                checked={checked}
                disabled={!checked && selected.length >= 32}
                onCheckedChange={() => {
                  setOmit(undefined);
                  setSelected(
                    checked
                      ? selected.filter((item) => item !== ref)
                      : [...selected, ref],
                  );
                }}
              />
              {position} · {label}
            </label>
          );
        })}
      </fieldset>
      <Button
        type="button"
        size="xs"
        className="justify-self-start"
        disabled={!selected.length || query.isFetching}
        onClick={() => {
          if (isCurrent()) setOmit(selected);
        }}
      >
        推演凭证缺失
      </Button>
      {query.isFetching && <p role="status">正在推演…</p>}
      {query.isError && (
        <TrialError error={query.error} retry={() => void query.refetch()} />
      )}
      {result && gaps && omit && !query.isError && !query.isFetching && (
        <>
          <div role="status">
            <p className="text-muted-foreground">模型模拟，未请求服务</p>
            <p className="font-medium">
              {executed ? '已移除所选凭证' : '未能移除全部凭证'} ·{' '}
              {scenarioSummary({
                ...result,
                verificationStatus: result.status,
              })}{' '}
              · 已执行 {result.results.length}/{result.steps.length} 步
            </p>
            {executed && !gaps.length && (
              <p>除移除的凭证外，未发现其他缺口。</p>
            )}
            {gaps.map(({ sceneId, stepId, message }, index) => {
              const ref = stepId?.includes('#')
                ? stepId
                : `${sceneId}#${stepId}`;
              return (
                <p key={index}>
                  {labels.get(ref) && `${labels.get(ref)} · `}
                  {message}
                </p>
              );
            })}
          </div>
          {executed && (
            <SaveBusinessCounterexample
              key={JSON.stringify(omit)}
              api={api}
              rootPath={rootPath}
              revision={revision}
              flowId={flowId}
              flowTitle={flowTitle}
              entityLabel={omit.map((ref) => labels.get(ref)).join('、')}
              stepRef={omit[0]!}
              isCurrent={isCurrent}
              omission={{
                refs: omit,
                expected: {
                  kind: 'omission',
                  gaps: gaps.map(({ message: _, ...gap }) => gap),
                },
              }}
            />
          )}
        </>
      )}
    </>
  );
}

function Outcome({
  result,
  state,
  request,
  open,
  scope,
}: {
  result: WhatIfTriggerEvaluation;
  state: AlternativeState;
  scope: AlternativeScope;
  request: AlternativeScope['requests'][number];
  open: SourceStories['open'];
}) {
  const { flow, step, sceneId } = request;
  const blocked = result.breached
    ? collectBlockedStorySteps(flow, step, result)
    : [];
  const outcomes = modeledStoryOutcomes(state.graph, state.flows, step);
  const branches = storyForks(state.flows, flow).get(step.sequence) ?? [];
  const failures = result.attempts?.filter((item) => !item.ok) ?? [];
  const verdict =
    result.trigger.mode === 'structural'
      ? '仅推演凭证依赖，未判定违约。'
      : failures.some((item) => !item.rejectionRuleId)
        ? '推演执行失败'
        : failures.length
          ? '规则拒收'
          : result.breached
            ? '判定违约'
            : result.unevaluatedRules?.length
              ? '判定未完成'
              : '未判定违约';
  return (
    <div role="status" className="grid gap-1 border-t border-border pt-2">
      <strong>{verdict}</strong>
      {result.structuralBreach && (
        <p>超过履约期限 · {result.structuralBreach.deadline}</p>
      )}
      {failures.map((item, index) => (
        <p key={index}>
          {item.entityLabel} ·{' '}
          {item.rejectionRuleId
            ? `规则 ${item.rejectionRuleId} 拒收`
            : (item.ruleError ?? item.message)}
        </p>
      ))}
      {result.ruleOutcomes.map(({ ruleId, label, result }) => (
        <p key={ruleId}>
          {label} · {result ? '成立' : '不成立'}
        </p>
      ))}
      {result.unevaluatedRules?.map(({ ruleId, label, reason }) => (
        <p key={ruleId}>
          {label} · 未判定：{reason}
        </p>
      ))}
      {blocked.length > 0 && (
        <>
          <p className="font-medium">后续故事中断</p>
          <ul aria-label="中断步骤">
            {blocked.map(({ ref, sequence, entityLabel, stepId }) => (
              <li key={ref}>
                {scope.labels.get(sceneId ? `${sceneId}#${stepId}` : ref) ??
                  `第 ${sequence} 步 · ${entityLabel}`}
              </li>
            ))}
          </ul>
        </>
      )}
      {outcomes.map(({ entity, condition, disposition }) => (
        <p key={entity.id}>
          {condition && `${condition} · `}
          {disposition}
        </p>
      ))}
      {branches.map(({ flow: { flowId, flowTitle, forkedFrom }, step }) => (
        <div key={flowId} className="grid min-w-0 gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-auto justify-self-start whitespace-normal wrap-anywhere"
            onClick={() => open(flowId, undefined, step.ref)}
          >
            查看分支「{flowTitle}」
          </Button>
          <p className="text-muted-foreground empty:hidden">
            {[
              forkedFrom?.reason,
              forkedFrom?.triggerRuleRef &&
                (state.graph.getRule(forkedFrom.triggerRuleRef)?.label ??
                  forkedFrom.triggerRuleRef),
              forkedFrom?.asOf,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ))}
      {result.missingRemedy && <p>{result.missingRemedy}</p>}
    </div>
  );
}

function Breach({
  state,
  scope,
  isCurrent,
  open,
}: Trial & { open: SourceStories['open'] }) {
  const { rootPath, persistenceRevision: revision, persistenceId } = state;
  const api = window.evidenceAPI.story;
  const id = useId();
  const [index, setIndex] = useState(scope.selected);
  const [triggerId, setTrigger] = useState<string>();
  const request = scope.requests[index];
  const flowId = scope.plan.storyId;
  const stepRef = request?.ref;
  const key = storyQueryScope(persistenceId, rootPath, revision);
  const step = useQuery({
    ...storyQueryPolicy,
    queryKey: [...key, 'step', flowId, stepRef],
    queryFn:
      flowId && stepRef
        ? ({ signal }) =>
            readStory(signal, () =>
              api.step({ rootPath, revision, flowId, stepRef }),
            )
        : skipToken,
  });
  const trigger = step.data?.triggers.find((item) => item.id === triggerId);
  const trial = useQuery({
    ...storyQueryPolicy,
    queryKey: [...key, 'simulate', flowId, stepRef, triggerId],
    queryFn:
      trigger && flowId && stepRef
        ? ({ signal }) =>
            readStory(signal, () =>
              api.simulate({
                rootPath,
                revision,
                flowId,
                stepRef,
                triggerId: trigger.id,
              }),
            )
        : skipToken,
  });
  if (!scope.requests.length)
    return (
      <p>当前故事没有可单独推演的履约申请。未定义的情况可以补充为分支。</p>
    );
  const result = trial.data?.evaluation;
  return (
    <>
      <label htmlFor={id} className="font-medium">
        履约申请
      </label>
      <SelectField
        id={id}
        value={request ? String(index) : ''}
        className="min-w-0"
        onValueChange={(value) => {
          setIndex(Number(value));
          setTrigger(undefined);
        }}
      >
        {scope.requests.map((item, i) => (
          <SelectItem key={item.ref} value={String(i)}>
            {item.position} · {item.label}
          </SelectItem>
        ))}
      </SelectField>
      {request?.sceneId && (
        <p className="text-muted-foreground">
          仅推演本次引用的「{request.flow.flowTitle}」，不含其他分幕。
        </p>
      )}
      {step.isFetching && <p role="status">正在读取约定…</p>}
      {step.isError && (
        <TrialError error={step.error} retry={() => void step.refetch()} />
      )}
      {step.data?.triggers.length === 0 && (
        <p>这项申请没有可计算的超时或违约条件。</p>
      )}
      {step.data?.triggers.map((item) => (
        <Button
          key={item.id}
          type="button"
          variant="outline"
          size="xs"
          className="h-auto min-w-0 flex-wrap justify-start gap-x-2 py-1 text-start whitespace-normal wrap-anywhere aria-pressed:bg-accent"
          aria-pressed={item.id === triggerId}
          onClick={() => {
            if (isCurrent()) setTrigger(item.id);
          }}
        >
          <strong>{item.label}</strong>
          <span className="text-secondary-foreground">
            {item.triggerSummary}
          </span>
        </Button>
      ))}
      {trial.isFetching && <p role="status">正在推演…</p>}
      {trial.isError && (
        <TrialError error={trial.error} retry={() => void trial.refetch()} />
      )}
      {request &&
        trigger &&
        result &&
        !trial.isFetching &&
        !trial.isError &&
        result.trigger.id === trigger.id && (
          <>
            <Outcome
              result={result}
              state={state}
              request={request}
              scope={scope}
              open={open}
            />
            {!trigger.mode && (
              <SaveBusinessCounterexample
                key={JSON.stringify([index, trigger.id])}
                api={api}
                rootPath={rootPath}
                revision={revision}
                flowId={flowId}
                flowTitle={scope.plan.title}
                stepRef={request.ref}
                entityLabel={request.label}
                trigger={result.trigger}
                evaluation={result}
                isCurrent={isCurrent}
              />
            )}
          </>
        )}
    </>
  );
}

function Panel({ state, sources, line, onClose, onCompare, modeling }: Props) {
  const { document, graph, flows } = state;
  const { lines, current } = sources;
  const scope = useMemo(
    () =>
      alternativeScope(
        { document, graph, flows },
        { lines, current },
        line.key,
      ),
    [document, graph, flows, lines, current, line.key],
  );
  const [action, setAction] = useState<Action>(
    scope?.choices.length
      ? '凭证缺失'
      : scope?.requests.length
        ? '超时与违约'
        : '补充分支',
  );
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  const available =
    state.runtimeConnected &&
    !state.reloadError &&
    !modeling.modelActionsBlocked &&
    state.persistence.kind === 'persisted' &&
    !state.session.isDocumentLocked();
  const isCurrent = () =>
    !!panel.current &&
    available &&
    state.session.revision() === state.persistenceRevision &&
    state.session.getDocument() === document &&
    !state.session.isDocumentLocked();
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label="还有其他情况"
      className="@container/trial grid w-full min-w-0 gap-2 border-t border-border py-2 text-control leading-5 tabular-nums wrap-anywhere focus-visible:outline-primary"
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1">
        {actions
          .filter((label) => label !== '比较故事变体' || onCompare)
          .map((label) => (
            <Button
              key={label}
              type="button"
              size="xs"
              variant="ghost"
              aria-pressed={
                label === '比较故事变体' && onCompare
                  ? undefined
                  : action === label
              }
              className="aria-pressed:bg-accent aria-pressed:text-primary"
              onClick={
                label === '比较故事变体' && onCompare
                  ? onCompare
                  : () => setAction(label)
              }
            >
              {label}
            </Button>
          ))}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ms-auto"
          aria-label="关闭其他情况"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      {available &&
        scope &&
        state.flows
          .filter(({ flowId }) => flowId === scope.plan.storyId)
          .map((flow) => (
            <ScenarioTrial
              key={`${state.persistenceId}:${state.persistenceRevision}:${flow.flowId}`}
              state={state}
              flow={flow}
            />
          ))}
      {!scope ? (
        <p role="alert">未找到当前故事或步骤，请重新选择。</p>
      ) : !available ? (
        <p role="status">
          当前版本暂不可用，请在模型同步后重试。{state.reloadError}
        </p>
      ) : action === '凭证缺失' ? (
        <Omission scope={scope} state={state} isCurrent={isCurrent} />
      ) : action === '超时与违约' ? (
        <Breach
          scope={scope}
          state={state}
          isCurrent={isCurrent}
          open={sources.open}
        />
      ) : action === '补充分支' ? (
        <StoryAlternativeVariants
          state={state}
          flowId={scope.plan.storyId}
          line={line}
          isCurrent={isCurrent}
        />
      ) : null}
    </section>
  );
}

export function StoryAlternatives(props: Props) {
  const { state, sources, line } = props;
  return (
    <Panel
      key={JSON.stringify([
        state.persistenceId,
        state.rootPath,
        state.persistenceRevision,
        sources.current?.id,
        line.key,
        sources.field?.name,
      ])}
      {...props}
    />
  );
}
