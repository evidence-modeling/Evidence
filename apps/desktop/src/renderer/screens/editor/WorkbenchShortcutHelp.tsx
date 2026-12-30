import {
  KbdChord,
  shortcutLabel,
  WorkbenchDialog,
} from '@evidence/desktop-ui-kit';
import type { CommandItem } from '../../state/commandRegistry';

export function WorkbenchShortcutHelp({
  commands,
  onClose,
}: {
  commands: readonly CommandItem[];
  onClose: () => void;
}) {
  return (
    <WorkbenchDialog
      title="工作台快捷键"
      description="macOS 使用 Command，Windows 和 Linux 使用 Ctrl。输入时，方向键和撤销只作用于输入框。"
      size="md"
      busy={false}
      onClose={onClose}
    >
      <dl className="min-h-0 overflow-y-auto">
        {commands.map(
          ({ id, title, help, keys }) =>
            keys &&
            !id.startsWith('dashboard.') && (
              <div
                key={id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5"
              >
                <dt className="text-xs">{help ?? title}</dt>
                <dd className="flex flex-wrap gap-2">
                  {keys.map((key) => {
                    const chord = shortcutLabel(key);
                    return <KbdChord key={chord} chord={chord} />;
                  })}
                </dd>
              </div>
            ),
        )}
      </dl>
    </WorkbenchDialog>
  );
}
