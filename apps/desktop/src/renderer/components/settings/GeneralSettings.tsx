import { Badge } from '@evidence/desktop-ui-kit';
import type {
  AppPreferences,
  AppPreferencesSnapshot,
} from '@evidence/desktop-contracts/settings';
import {
  SettingsChoices,
  SettingsInput,
  SettingsSection,
  SettingsToggle,
} from './SettingsFields';

const startupModes = [
  {
    value: 'business',
    label: '业务视角',
    description: '先阅读业务故事，按需查看依据。',
  },
  {
    value: 'engineering',
    label: '工程视角',
    description: '在同一故事中核对字段、约束和 API。',
  },
] as const;

export function GeneralSettings({
  value,
  updateOverride,
  onChange,
}: {
  value: AppPreferences;
  updateOverride: AppPreferencesSnapshot['autoUpdateDisabledByEnvironment'];
  onChange: (value: AppPreferences) => void;
}) {
  return (
    <>
      <SettingsSection
        title="工作台与通用"
        description="仅保存在本机。下次打开工作台时使用所选视角。"
        file="preferences.json"
      />
      <SettingsChoices
        title="启动视角"
        choices={startupModes}
        value={value.canvasLens}
        onChange={(canvasLens) => onChange({ ...value, canvasLens })}
      />
      <SettingsInput
        name="defaultProjectsDir"
        label="默认项目目录"
        value={value.defaultProjectsDir}
        description="填写绝对路径。新建时会在此目录下建议一个不重名的子文件夹。"
        onChange={(defaultProjectsDir) =>
          onChange({ ...value, defaultProjectsDir })
        }
      />
      <div className="divide-y divide-border rounded-lg border border-border">
        <SettingsToggle
          name="reopenLastProject"
          label="启动时恢复上次项目"
          description="找不到可用项目时仍会打开首页。"
          checked={value.reopenLastProject}
          onChange={(reopenLastProject) =>
            onChange({ ...value, reopenLastProject })
          }
        />
        <SettingsToggle
          name="closeDashboardOnOpen"
          label="打开工作台后关闭首页"
          description="可以从应用菜单的「文件 → 打开首页」重新打开。"
          checked={value.closeDashboardOnOpen}
          onChange={(closeDashboardOnOpen) =>
            onChange({ ...value, closeDashboardOnOpen })
          }
        />
        <SettingsToggle
          name="autoUpdate"
          label="自动检查并下载桌面端更新"
          checked={value.autoUpdate}
          onChange={(autoUpdate) => onChange({ ...value, autoUpdate })}
          description={
            updateOverride ? (
              <>
                已通过 <code>EVIDENCE_DISABLE_AUTO_UPDATE</code> 强制关闭更新。
              </>
            ) : (
              '重启桌面端后生效。'
            )
          }
        />
        <div className="flex items-center justify-between gap-2 px-4 py-3 text-sm">
          <span className="font-medium">外观主题</span>
          <Badge variant="secondary">浅色</Badge>
        </div>
      </div>
    </>
  );
}
