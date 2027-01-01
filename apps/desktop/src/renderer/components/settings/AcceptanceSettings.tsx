import { useFormState, useWatch } from 'react-hook-form';
import { Alert, AlertDescription, AlertTitle } from '@evidence/desktop-ui-kit';
import type {
  WorkspaceSettingsConfig,
  WorkspaceSettingsSnapshot,
} from '@evidence/desktop-contracts/settings';
import {
  FormSettingsInput,
  FormSettingsSelect,
  FormSettingsToggle,
  SettingsFieldPair,
  SettingsGroup,
  SettingsSection,
} from './SettingsFields';
import {
  conditionalGetRequiresEtag,
  strictOwnershipRequiresAuth,
} from './workspaceSettingsForm';

type Acceptance = WorkspaceSettingsConfig['acceptance'];

type Props = {
  saved: Acceptance;
  ranges: WorkspaceSettingsSnapshot['acceptanceLimits'];
};

export function AcceptanceSettings({ saved, ranges }: Props) {
  const value = useWatch<WorkspaceSettingsConfig, 'acceptance'>({
    name: 'acceptance',
  });
  const delivery = useWatch<WorkspaceSettingsConfig, 'delivery'>({
    name: 'delivery',
  });
  const { errors } = useFormState<WorkspaceSettingsConfig>();
  if (!value || !delivery) return null;

  const { ownership, clockHeader, verifyConditionalGet } = value;
  const hasEtag = delivery.cache.etag !== 'none';
  const hasAuth = delivery.auth.scheme !== 'none';
  return (
    <>
      <SettingsSection
        title="验收与门禁默认策略"
        description={
          <>
            适用于 <code>evidence test</code>。
          </>
        }
        file=".evidence/config.json"
      />
      {(ownership.mode !== saved.ownership.mode ||
        ownership.rejectionStatus !== saved.ownership.rejectionStatus ||
        clockHeader !== saved.clockHeader ||
        verifyConditionalGet !== saved.verifyConditionalGet) && (
        <Alert variant="warning">
          <AlertTitle>验收契约变更（Breaking Change）</AlertTitle>
          <AlertDescription>
            保存后会重新生成验收套件。目标服务须支持所选的身份、缓存与时钟协议。
          </AlertDescription>
        </Alert>
      )}
      <SettingsGroup title="执行目标与时钟">
        <FormSettingsInput
          label="默认目标地址"
          name="acceptance.targetHost"
          description={
            <>
              HTTP(S) 地址，如 <code>http://localhost:8080</code>
              ，不含路径或凭据。生成的 Bruno 环境也使用此地址。命令行可用{' '}
              <code>--target</code> 覆盖。
            </>
          }
        />
        <FormSettingsInput
          label="测试时钟请求头（留空禁用）"
          name="acceptance.clockHeader"
          description="向受信测试环境发送步骤的业务时间。禁用后使用服务自身时钟，跳过截止期过期用例。"
          parse={(text) => text || null}
        />
      </SettingsGroup>
      <SettingsGroup title="异步轮询与并发">
        <SettingsFieldPair>
          <FormSettingsInput
            name="acceptance.timeoutMs"
            label="单次 HTTP 请求超时（ms）"
            description="也适用于每次轮询，不限制场景总时长。"
            range={ranges.timeoutMs}
          />
          <FormSettingsInput
            name="acceptance.concurrency"
            label="最大并发场景流数"
            description="按验收阶段计算。共享环境资源有限时可调低。"
            range={ranges.concurrency}
          />
        </SettingsFieldPair>
        <SettingsFieldPair>
          <FormSettingsInput
            name="acceptance.asyncPoll.maxAttempts"
            label="异步轮询最大尝试次数"
            description="收到 202 后开始查询。达到上限仍无预期结果则验收失败。"
            range={ranges.asyncPoll.maxAttempts}
          />
          <FormSettingsInput
            name="acceptance.asyncPoll.intervalMs"
            label="异步轮询间隔（ms）"
            description="调大间隔可降低查询频率，但可能更晚发现结果。"
            range={ranges.asyncPoll.intervalMs}
          />
        </SettingsFieldPair>
        <FormSettingsInput
          name="acceptance.singletonRaceConcurrency"
          compact
          label="单例并发请求数（1 表示不测试）"
          description="并发写入同一单例槽位时，应仅有一次成功，其余返回 409。"
          range={ranges.singletonRaceConcurrency}
        />
      </SettingsGroup>
      <SettingsGroup title="实例归属与条件 GET">
        <FormSettingsSelect
          label="实例归属校验"
          name="acceptance.ownership.mode"
          description={
            <>
              严格模式检查同角色的其他主体不能访问该实例。运行时通过{' '}
              <code>--auth-profiles</code> 或{' '}
              <code>EVIDENCE_ACCEPTANCE_AUTH_PROFILES</code>{' '}
              提供两个不同主体；关闭只会取消该项验收。
              {!hasAuth && !errors.acceptance?.ownership?.mode && (
                <> {strictOwnershipRequiresAuth}</>
              )}
            </>
          }
          choices={[
            ['off', '关闭'],
            ['strict', '严格', !hasAuth && ownership.mode !== 'strict'],
          ]}
        />
        {ownership.mode === 'strict' && (
          <FormSettingsSelect
            label="跨主体拒绝状态码"
            name="acceptance.ownership.rejectionStatus"
            description="403 表示无权访问；404 不向调用方透露实例是否存在。"
            choices={[
              [403, '403 Forbidden'],
              [404, '404 Not Found'],
            ]}
          />
        )}
        <FormSettingsToggle
          name="acceptance.verifyConditionalGet"
          label="验证条件 GET（304）"
          disabled={!hasEtag && !value.verifyConditionalGet}
          description={
            <>
              首次 GET 读取 ETag，再携带 <code>If-None-Match</code>{' '}
              请求，检查未修改时返回 304 且没有响应体。
              {!hasEtag && !errors.acceptance?.verifyConditionalGet && (
                <> {conditionalGetRequiresEtag}</>
              )}
            </>
          }
        />
      </SettingsGroup>
      <SettingsGroup title="门禁放行策略">
        <FormSettingsToggle
          name="acceptance.allowDrift"
          label="允许响应 Schema 漂移"
          description="仅影响 CLI 验收。漂移默认只警告，状态码、业务断言和执行错误仍按原规则判定。工作台联调仍严格检查响应。"
        />
        <FormSettingsToggle
          name="acceptance.allowPending"
          label="允许 Pending DoD 结果"
          description="仅在 DoD 门禁允许部分未通过的结果标为待完成；执行错误和严格模式下的 Schema 漂移仍会阻断。"
        />
      </SettingsGroup>
    </>
  );
}
