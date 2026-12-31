import type { LucideIcon } from 'lucide-react';
import { shortcutLabel } from '@evidence/desktop-ui-kit';
import {
  commandDefinitions,
  type CommandId,
  type CommandItem,
} from '../../state/commandRegistry';

type StoryToolId = {
  [Id in CommandId]: (typeof commandDefinitions)[Id] extends { icon: unknown }
    ? Id
    : never;
}[CommandId];
interface StoryToolAction {
  id: string;
  label: string;
  icon: LucideIcon;
  hint?: string;
  shortcut?: string;
  unavailable?: string;
  run: () => void;
}
type StoryToolGroups = readonly {
  id: string;
  label: string;
  actions: readonly StoryToolAction[];
}[];

const debugReasons = {
  ready: undefined,
  conflict: '请先处理本地文件冲突。',
  syncing: '交付契约正在同步。',
  error: '交付契约读取失败，请重新检查。',
  unbound: '当前步骤没有可联调的契约。',
} as const;

export function buildStoryToolGroups({
  source,
  hasStep,
  pendingReviewCount,
  commentCount,
  hasReviewableFields,
  activeFieldLabel,
  deliveryProgress,
  chainState,
  commands,
}: {
  source?: 'authored' | 'structural';
  hasStep: boolean;
  pendingReviewCount: number;
  commentCount: number;
  hasReviewableFields: boolean;
  activeFieldLabel?: string;
  deliveryProgress?: string;
  chainState: keyof typeof debugReasons;
  commands: readonly CommandItem[];
}): StoryToolGroups {
  const tool = (
    id: StoryToolId,
    {
      hint,
      reason,
      unavailable,
    }: {
      hint?: string;
      reason?: string;
      unavailable?: string;
    } = {},
  ): StoryToolAction => {
    const definition = commandDefinitions[id];
    const command = commands.find((item) => item.id === id);
    const disabled =
      unavailable ??
      (command && !command.disabled ? undefined : (reason ?? '当前不可用。'));
    const primaryKey = command?.keys?.[0];
    return {
      label: command?.menuLabel ?? definition.title,
      icon: definition.icon,
      id,
      shortcut: primaryKey && shortcutLabel(primaryKey),
      hint: disabled ? undefined : hint,
      unavailable: disabled,
      run: () => {
        if (!disabled) void command?.perform();
      },
    };
  };

  return [
    {
      id: 'review',
      label: '核对',
      actions: [
        ...(hasStep && source === 'authored'
          ? [tool('story.review-step', { hint: '当前步骤' })]
          : []),
        tool('story.review-history', {
          hint: `${pendingReviewCount} 项待确认`,
        }),
        tool('story.comments', {
          hint: `${commentCount} 条`,
          reason: '当前故事没有可审阅的意见清单。',
        }),
        tool('story.review-fields', {
          hint: hasReviewableFields
            ? (activeFieldLabel ?? '选择字段')
            : undefined,
          unavailable: !hasStep
            ? '请先选择一个步骤。'
            : !hasReviewableFields
              ? '当前步骤没有可审阅的字段。'
              : undefined,
          reason: '当前步骤暂时无法审阅字段。',
        }),
      ],
    },
    {
      id: 'understand',
      label: '理解故事',
      actions: [
        tool('view.compare', {
          hint: '按凭证对齐',
          unavailable: source === 'authored' ? undefined : '仅作者故事可对照。',
          reason: '当前故事暂时无法对照。',
        }),
        tool('view.lifecycle', { reason: '当前故事没有可追溯的领域关联。' }),
        tool('story.what-if', {
          hint: '推演影响',
          reason: '当前步骤无法推演违约或超时。',
        }),
      ],
    },
    {
      id: 'delivery',
      label: '交付',
      actions: [
        tool('story.diagnostics', {
          hint: deliveryProgress && '示例数据齐备 ' + deliveryProgress,
        }),
        tool('chain.debug', {
          hint: '工程视角',
          unavailable: debugReasons[chainState],
        }),
        tool('delivery.contract'),
      ],
    },
    {
      id: 'search',
      label: '查找',
      actions: [tool('view.concept-glossary'), tool('view.palette')],
    },
  ];
}
