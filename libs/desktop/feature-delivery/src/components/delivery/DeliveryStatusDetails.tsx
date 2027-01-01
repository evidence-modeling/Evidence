import { deliveryNegativeStats } from '../../model/routeNegativeCases';
import { DeliveryCopyButton } from './DeliveryCopyButton';
import type {
  AcceptanceSyncStatus,
  DeliverySyncStatus,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import { Badge, Button } from '@evidence/desktop-ui-kit';

function DraftSyncDetails({
  sync,
}: {
  sync: DeliverySyncStatus | null | undefined;
}) {
  if (!sync) return null;
  if (sync.kind === 'running') return <p>契约生成中</p>;
  if ('error' in sync) {
    return (
      <details className="wrap-anywhere">
        <summary className="cursor-pointer text-destructive">
          契约生成 · {sync.kind === 'failed' ? '失败' : '受阻'}
        </summary>
        {sync.error}
      </details>
    );
  }
  return (
    <div className="wrap-anywhere text-secondary-foreground">
      <p>
        OpenAPI 草稿已写入 <code>{sync.directory}</code>
      </p>
      {sync.issues.length > 0 && (
        <ul className="mt-1 text-warning">
          {sync.issues.map((issue, index) => (
            <li key={index}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AcceptanceSyncDetails({
  acceptance,
}: {
  acceptance: AcceptanceSyncStatus | null | undefined;
}) {
  if (!acceptance) return null;
  if ('error' in acceptance) {
    return (
      <details className="wrap-anywhere">
        <summary className="cursor-pointer text-destructive">
          验收用例生成 · {acceptance.kind === 'failed' ? '失败' : '受阻'}
        </summary>
        {acceptance.error}
      </details>
    );
  }
  return (
    <p>
      验收用例生成 ·{' '}
      {acceptance.kind === 'synced'
        ? `${acceptance.flows} 个流程已同步`
        : acceptance.kind === 'empty'
          ? '无验收场景'
          : '生成中'}
    </p>
  );
}

export function DeliveryStatusDetails({
  analysis,
  stale,
  sync,
  acceptance,
  onFocusEntity,
}: {
  analysis: LiveDeliveryPreview | null;
  stale: boolean;
  sync: DeliverySyncStatus | null | undefined;
  acceptance: AcceptanceSyncStatus | null | undefined;
  onFocusEntity:
    | ((entityRef: string, lens?: 'engineering') => void)
    | undefined;
}) {
  if (stale || !analysis) {
    return (
      <div className="grid gap-2 text-xs">
        <p>当前版本的接口检查结果不可用。</p>
        <DraftSyncDetails sync={sync} />
        <AcceptanceSyncDetails acceptance={acceptance} />
      </div>
    );
  }
  const blocked = analysis.issues.filter(
    ({ severity }) => severity === 'block',
  ).length;
  const warnings = analysis.issues.filter(
    ({ severity }) => severity === 'warn',
  ).length;
  const network = analysis.preview.network;
  const routes =
    network?.nodes.filter(({ kind, pruned }) => kind === 'route' && !pruned) ??
    [];
  const unreachable = routes.filter(({ reachable }) => !reachable);
  const broken =
    network?.prunedEdges.filter(({ brokenByOverlay }) => brokenByOverlay) ?? [];
  const active = new Set(routes.map(({ id }) => id));
  const brokenRef =
    broken.find(
      ({ sourceEntityRef, sourceId }) =>
        sourceEntityRef && active.has(sourceId),
    )?.sourceEntityRef ??
    broken.find(
      ({ targetEntityRef, targetId }) =>
        targetEntityRef && active.has(targetId),
    )?.targetEntityRef ??
    broken[0]?.sourceEntityRef;
  const unreachableRef = unreachable.find(
    ({ entityRef }) => entityRef,
  )?.entityRef;
  const { ruleCounterexamples, derived } = deliveryNegativeStats(analysis);
  const fuzz = analysis.preview.fuzzReadiness;
  const diffLabel = !analysis.diff
    ? '基线比较不可用'
    : analysis.diff.hasBreakingChanges
      ? `${analysis.apiSummary.breakingChangeCount} 项破坏性变更`
      : '无破坏性变更';
  return (
    <div className="flex max-h-[60vh] flex-col gap-2 overflow-auto text-xs tabular-nums">
      <dl className="flex min-h-6 flex-wrap items-center gap-1.5">
        <dt>API 草稿校验</dt>
        <dd className="flex flex-wrap gap-1">
          {blocked > 0 && <Badge variant="destructive">{blocked} 项阻断</Badge>}
          {warnings > 0 && <Badge variant="warning">{warnings} 项警告</Badge>}
          {!blocked && !warnings && (
            <Badge variant="success">无 API 阻断</Badge>
          )}
        </dd>
      </dl>
      {routes.length || broken.length ? (
        <div
          role="group"
          aria-label="接口网连通性"
          className="flex min-h-6 flex-wrap items-center gap-1.5"
        >
          {routes.length > 0 && (
            <span>
              可达 {routes.length - unreachable.length}/{routes.length}
            </span>
          )}
          {[
            { label: '断链', count: broken.length, ref: brokenRef },
            { label: '不可达', count: unreachable.length, ref: unreachableRef },
          ].map(({ label, count, ref }) =>
            !count ? null : ref && onFocusEntity ? (
              <Button
                key={label}
                type="button"
                variant="outline"
                size="xs"
                aria-label={`${label} ${count}，在主画布定位`}
                onClick={() => onFocusEntity(ref, 'engineering')}
              >
                {label} {count} <span aria-hidden="true">↗</span>
              </Button>
            ) : (
              <Badge key={label} variant="warning">
                {label} {count}
              </Badge>
            ),
          )}
        </div>
      ) : null}
      <Badge
        variant={analysis.diff?.hasBreakingChanges ? 'destructive' : 'outline'}
      >
        契约变更风险 · {diffLabel}
      </Badge>
      <DraftSyncDetails sync={sync} />
      <AcceptanceSyncDetails acceptance={acceptance} />
      {ruleCounterexamples || derived || fuzz ? (
        <div
          role="group"
          aria-label="接口异常校验状态"
          className="flex min-h-6 flex-wrap items-center gap-1.5"
        >
          {ruleCounterexamples > 0 && (
            <Badge variant="outline">规则反例 · {ruleCounterexamples}</Badge>
          )}
          {derived > 0 && (
            <Badge variant="outline">自动派生校验 · {derived}</Badge>
          )}
          {fuzz && !fuzz.ready && (
            <p className="text-muted-foreground">
              模糊测试未就绪。
              {!fuzz.errorSchemaDeclared && '缺少 ProblemDetails 声明。'}
              {!fuzz.badRequestDeclared &&
                '需要至少一个 POST 接口，且每个 POST 都须声明 400 响应。'}
            </p>
          )}
          {fuzz?.ready ? (
            <>
              <Badge variant="success">模糊测试就绪</Badge>
              <code className="rounded bg-muted px-1.5 py-0.5 wrap-anywhere">
                {fuzz.recommendedCommand}
              </code>
              <DeliveryCopyButton
                size="xs"
                label="复制模糊测试命令"
                success="已复制模糊测试命令"
                getText={() => fuzz.recommendedCommand}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
