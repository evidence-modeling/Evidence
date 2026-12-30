import { useRef, useState } from 'react';
import { equalJsonData, type Assumption } from '@evidence/schema';
import { Badge, Button, WorkbenchDialog } from '@evidence/desktop-ui-kit';
import type { EditorSessionState } from '../../state/useEditorSession';

/** A project-level decision need not have a step in the story reader. */
export function DeliveryAssumptionDialog({
  item,
  revision,
  trigger,
  location,
  state,
  onClose,
  onRecheck,
}: {
  item: Assumption;
  revision: number;
  trigger: HTMLElement | null;
  location?: string;
  state: EditorSessionState;
  onClose: () => void;
  onRecheck: () => void;
}) {
  const { session } = state;
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const current = state.document.assumptions?.find(({ id }) => id === item.id);
  const confirmed =
    current?.status === 'user_confirmed' &&
    current.currentChoice === item.currentChoice;
  const stale =
    state.persistenceRevision !== revision || !equalJsonData(item, current);
  const unavailable =
    !state.runtimeConnected ||
    state.persistence.kind === 'conflict' ||
    session.isDocumentLocked();
  const confirm = async () => {
    if (pending.current || unavailable) return;
    if (
      session.revision() !== revision ||
      !equalJsonData(
        item,
        session.getDocument().assumptions?.find(({ id }) => id === item.id),
      )
    ) {
      setError('业务口径已变化，请返回交付重新核对。');
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const saved = await session.requestEdit(
        {
          operator: 'resolve_assumptions',
          input: { resolutions: [{ id: item.id, action: 'confirm' }] },
        },
        { expectedRevision: revision },
      );
      if (!saved) setError('未能确认保存，请返回交付核对业务口径。');
    } catch (reason) {
      setError(
        `未能确认保存。${reason instanceof Error ? reason.message : String(reason)}`,
      );
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const close = () => {
    if (confirmed && !unavailable) onRecheck();
    onClose();
  };
  return (
    <WorkbenchDialog
      size="md"
      title="查看并确认业务口径"
      description={[location, '尚未关联步骤'].filter(Boolean).join(' · ')}
      busy={saving}
      onClose={close}
      onExited={() => {
        const fallback = document.querySelector<HTMLElement>(
          '[data-workbench-delivery][data-state="open"] [data-delivery-check-trigger]',
        );
        (trigger?.isConnected && !trigger.matches(':disabled')
          ? trigger
          : fallback
        )?.focus({ preventScroll: true });
      }}
    >
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto text-sm wrap-anywhere">
        <h3 className="font-semibold">{item.summary}</h3>
        <p>业务口径 · {item.currentChoice}</p>
        {confirmed ? (
          <div role="status" className="flex flex-col gap-2">
            <Badge variant="success">已确认</Badge>
            <p>需要重新检查整个项目。</p>
          </div>
        ) : (
          <>
            <p className="text-muted-foreground">{item.rationale}</p>
            {item.alternatives.map(({ id, label, businessEffect }) => (
              <p key={id}>
                {label === item.currentChoice
                  ? '业务口径的影响'
                  : `备选口径 · ${label}`}
                ：{businessEffect}
              </p>
            ))}
            {(error || stale) && (
              <p role="alert" className="text-destructive">
                {error ?? '业务口径已变化，请返回交付重新核对。'}
              </p>
            )}
          </>
        )}
        {unavailable && !saving && (
          <p role="alert">当前模型不可用，请返回交付核对项目状态。</p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {!confirmed && (
          <Button
            loading={saving}
            disabled={unavailable || stale}
            onClick={() => void confirm()}
          >
            确认业务口径
          </Button>
        )}
        <Button
          data-dialog-autofocus=""
          variant={confirmed ? 'default' : 'outline'}
          disabled={saving}
          onClick={close}
        >
          {confirmed && !unavailable ? '返回交付并重新检查' : '返回交付'}
        </Button>
      </div>
    </WorkbenchDialog>
  );
}
