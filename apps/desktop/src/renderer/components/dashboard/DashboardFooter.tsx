import { Square, SquareCheck } from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import type { AppPreferences } from '@evidence/desktop-contracts/settings';
import { version } from '../../../../package.json';

export function DashboardFooter({
  preferences,
  disabled,
  onChange,
}: {
  preferences?: AppPreferences;
  disabled: boolean;
  onChange: (patch: Partial<AppPreferences>) => void;
}) {
  const CloseIcon = preferences?.closeDashboardOnOpen ? SquareCheck : Square;
  const ReopenIcon = preferences?.reopenLastProject ? SquareCheck : Square;
  return (
    <footer className="flex min-h-dashboard-footer-height shrink-0 flex-wrap items-center gap-x-3 border-t border-border bg-surface px-4 text-[11px] text-muted-foreground">
      <span className="mr-auto">v{version}</span>
      {preferences && (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-pressed={preferences.closeDashboardOnOpen}
            onClick={() =>
              onChange({
                closeDashboardOnOpen: !preferences.closeDashboardOnOpen,
              })
            }
          >
            <CloseIcon
              aria-hidden="true"
              className="size-3.5 text-primary"
              data-icon="inline-start"
            />
            打开工作台后关闭首页
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-pressed={preferences.reopenLastProject}
            onClick={() =>
              onChange({ reopenLastProject: !preferences.reopenLastProject })
            }
          >
            <ReopenIcon
              aria-hidden="true"
              className="size-3.5 text-primary"
              data-icon="inline-start"
            />
            启动时恢复上次项目
          </Button>
        </div>
      )}
    </footer>
  );
}
