import { useState } from 'react';
import type { ReadRouteBinding } from '@evidence/desktop-contracts/delivery';
import type { EditorClient } from '@evidence/model-session/view';
import { authoredStories, type QueryProgram } from '@evidence/model-core';
import type { Story, OperationStep } from '@evidence/schema';
import { Checkbox } from '@evidence/desktop-ui-kit';

function withReader(
  next: Story,
  ids: Set<string>,
  actorRef: string,
  allow: boolean,
) {
  next.origin = 'authored';
  const steps = next.scenes.flatMap((scene) => scene.steps);
  const checks = steps.filter(
    (s): s is OperationStep =>
      s.kind === 'operation' && s.operation.action === 'read' && ids.has(s.id),
  );
  if (!checks.length) throw Error('找不到对应的查阅步骤。');
  const denied = new Set(checks.flatMap((s) => s.deniedActorRefs ?? []));
  for (const step of checks) delete step.deniedActorRefs;
  if (allow) {
    denied.delete(actorRef);
    let sequence =
      1 +
      Math.max(
        steps.length,
        ...steps.map((s) => (s.kind === 'operation' ? (s.sequence ?? 0) : 0)),
      );
    while (steps.some((s) => s.id === `reader-${sequence}`)) sequence++;
    const scene = next.scenes.find((s) => s.steps.includes(checks[0]!))!;
    scene.steps.push({
      ...checks[0]!,
      id: `reader-${sequence}`,
      sequence,
      actorRef,
    });
  } else {
    denied.add(actorRef);
    for (const scene of next.scenes)
      scene.steps = scene.steps.filter(
        (s) =>
          s.kind !== 'operation' || !ids.has(s.id) || s.actorRef !== actorRef,
      );
  }
  const first = checks.find((s) => allow || s.actorRef !== actorRef);
  if (!first) throw new Error('至少保留一个查阅角色。');
  if (denied.size) first.deniedActorRefs = [...denied].sort();
  return next;
}

export function QueryRoles({
  session,
  query,
  routeId,
  bindings,
  disabled,
}: {
  session: EditorClient;
  query: QueryProgram;
  routeId: string;
  bindings: readonly ReadRouteBinding[];
  disabled: boolean;
}) {
  const [error, setError] = useState('');
  const model = session.getDocument();
  const matched = bindings.filter(
    (row) => row.routeId === routeId && row.storyId === query.id,
  );
  const checks = query.steps.filter((step) =>
    matched.some((row) => row.ref === query.id + '#' + step.id),
  );
  const route = matched[0];
  if (!checks.length || !route) return null;
  const ids = new Set(checks.map((s) => s.id));
  const allowed = new Set(checks.map((s) => s.actorRef));
  const denied = new Set(checks.flatMap((s) => s.deniedActorRefs ?? []));
  const roles = model.entities.filter(
    (e) =>
      e.category === 'role' &&
      e.kind === 'party' &&
      (allowed.has(e.id) ||
        denied.has(e.id) ||
        (route.allowedPartyRoleRefs.length
          ? route.allowedPartyRoleRefs.includes(e.id)
          : e.contextRef === route.contextRef)),
  );
  const toggle = async (actor: string, allow: boolean) => {
    if (disabled || model !== session.getDocument()) return;
    try {
      const source = authoredStories(model).find(
        (s) => s.id === (query.evidenceStoryRef ?? query.id),
      );
      if (!source) throw Error('请在原故事中调整查阅权限。');
      const updated = withReader(source, ids, actor, allow);
      await session.requestEdit({
        operator: 'upsert_stories',
        input: { storySources: { upsert: [updated] } },
      });
      setError('');
    } catch (cause) {
      setError(
        String(cause).includes('API_READ_ROLE_CONFLICT')
          ? '该角色还受其他故事或生命周期约束，请先核对接口溯源。'
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    }
  };
  return (
    <fieldset
      className="space-y-2 rounded border border-border p-3"
      disabled={disabled}
    >
      <legend className="px-1 font-medium">
        查阅权限 · {query.origin === 'ai_derived' ? 'AI 生成' : '手写'}
      </legend>
      {roles.map(({ id, label }) => {
        const checked = allowed.has(id);
        const referenced = checks.some(
          (s) =>
            s.actorRef === id &&
            query.steps.some(
              (other) =>
                (other.operation === 'list'
                  ? other.parentRef
                  : other.targetRef) === s.id,
            ),
        );
        const repeated = checks.filter((s) => s.actorRef === id).length > 1;
        return (
          <label key={id} className="flex items-center gap-2">
            <Checkbox
              checked={checked}
              disabled={
                disabled ||
                (checked && (allowed.size === 1 || referenced || repeated))
              }
              onCheckedChange={(v) => toggle(id, v === true)}
            />
            {label}
            {denied.has(id) && (
              <span className="text-muted-foreground">拒绝 · 403</span>
            )}
            {(referenced || repeated) && (
              <span className="text-muted-foreground">请先调整相关步骤</span>
            )}
          </label>
        );
      })}
      <p className="text-muted-foreground">
        至少保留一名读者。移除角色会生成 403 验收用例。
      </p>
      <p className="text-muted-foreground">
        修改会保存到原故事，其他步骤和绑定保持不变。
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
