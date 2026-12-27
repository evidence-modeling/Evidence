import { ChevronDown, History } from 'lucide-react';
import { useId, useRef, type ComponentProps, type ReactNode } from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '@evidence/desktop-ui-kit';
import { CanvasConversationDock } from '@evidence/desktop-feature-canvas';
import type {
  AgentComposer,
  ScopedComposerDrafts,
} from '@evidence/desktop-feature-agent';
import {
  StoryConversationMenu,
  type ConversationMenuRow,
} from './StoryConversationMenu';
import type { ComposerModelingAction } from './useEditorComposerFocus';
import type { EditorModeling } from './useEditorModeling';
import { storyQuestionDraftScope } from './useStoryConversation';
import { draftRequest } from './guidedIntent';

type DockComposer = Parameters<
  ComponentProps<typeof AgentComposer>['renderDock']
>[2];

export function EditorComposerDock({
  id,
  content,
  composer: { drafts, clearDrafts, modeling: commands, activity },
  storyConversation,
  scope,
  readOnlyStory,
  hasMessages,
  closeCanvasAi,
  clearConversation,
  label,
  glossaryActive,
  discussing,
  whatIf,
  busy,
  focused,
  onToggleFocus,
}: {
  id: string;
  content: ReactNode;
  composer: DockComposer;
  storyConversation: {
    context?: string;
    choices: readonly ConversationMenuRow[];
    currentScope?: string;
    fieldNotice?: string;
    recent: (drafts: ScopedComposerDrafts) => readonly ConversationMenuRow[];
    selectRecent: (scope: string) => void;
    selectChoice: (scope: string) => void;
  };
  scope?: string;
  readOnlyStory: boolean;
  hasMessages: boolean;
  closeCanvasAi: EditorModeling['closeCanvasAi'];
  clearConversation: () => void;
  label: string;
  glossaryActive: boolean;
  discussing: boolean;
  whatIf: boolean;
  busy: boolean;
  focused: boolean;
  onToggleFocus: () => void;
}) {
  const contextId = useId();
  const dockRef = useRef<HTMLElement>(null);
  let hasDrafts = false;
  for (const { text } of drafts.values()) {
    if (text.trim()) {
      hasDrafts = true;
      break;
    }
  }
  return (
    <CanvasConversationDock
      inline
      ref={dockRef}
      id={id}
      session={{
        hasMessages,
        hasDrafts,
        onClose: closeCanvasAi,
        onClear: () => {
          clearDrafts();
          clearConversation();
        },
        content,
      }}
      focusLabel={
        !glossaryActive && storyConversation.context ? undefined : label
      }
      headerActions={
        !glossaryActive && (
          <StoryConversationMenu
            label="最近对话"
            trigger={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                title="最近对话"
                aria-label="最近对话"
              >
                <History aria-hidden />
              </Button>
            }
            rows={storyConversation.recent(drafts)}
            currentScope={
              readOnlyStory && scope
                ? storyQuestionDraftScope(scope)
                : storyConversation.currentScope
            }
            onSelect={storyConversation.selectRecent}
          />
        )
      }
      context={
        !glossaryActive &&
        !discussing &&
        (storyConversation.context || commands) && (
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1">
            {storyConversation.context && (
              <StoryConversationMenu
                label="选择讨论对象"
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="选择讨论对象"
                    aria-describedby={contextId}
                    title={storyConversation.context}
                    className="min-w-0 flex-[1_1_10rem] justify-between"
                  >
                    <span id={contextId} className="min-w-0 truncate">
                      {storyConversation.context}
                    </span>
                    <ChevronDown aria-hidden className="shrink-0" />
                  </Button>
                }
                rows={storyConversation.choices}
                status={storyConversation.fieldNotice}
                currentScope={storyConversation.currentScope}
                onSelect={storyConversation.selectChoice}
              />
            )}
            {commands}
          </div>
        )
      }
      whatIf={whatIf}
      busy={busy}
      activity={activity}
      focused={focused}
      onToggleFocus={onToggleFocus}
    />
  );
}

export const modelingModeLabels = {
  automatic: '自动建模',
  rapid: '快速起草',
  guided: '引导式建模',
} as const;
const modelingModes = ['automatic', 'rapid', 'guided'] as const;

export function EditorComposerModelingMenu({
  hasDraft,
  prefill,
  actions,
  mode,
  showModes,
  disabled,
  onChooseAction,
  onChooseMode,
}: {
  hasDraft: boolean;
  prefill: (text: string) => void;
  actions: readonly ComposerModelingAction[];
  mode: EditorModeling['mode'];
  showModes: boolean;
  disabled: boolean;
  onChooseAction: (action: ComposerModelingAction) => void;
  onChooseMode: (mode: EditorModeling['mode']) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="xs" variant="outline" disabled={disabled}>
          建模操作
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="建模操作" align="start">
        {hasDraft && <DropdownMenuLabel>保留当前草稿并执行</DropdownMenuLabel>}
        <DropdownMenuGroup>
          {actions.map((action) => (
            <DropdownMenuItem
              key={action.title}
              onSelect={() => onChooseAction(action)}
            >
              {action.title}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {showModes && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>{modelingModeLabels[mode]}</DropdownMenuLabel>
            {mode !== 'rapid' && (
              <DropdownMenuItem
                disabled={hasDraft}
                onSelect={() => prefill(draftRequest)}
              >
                让 AI 起草…
              </DropdownMenuItem>
            )}
            {modelingModes.map((value) =>
              value === mode ? null : (
                <DropdownMenuItem
                  key={value}
                  onSelect={() => onChooseMode(value)}
                >
                  {`切换到${modelingModeLabels[value]}`}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuGroup>
        )}
        {hasDraft && <DropdownMenuItem>取消</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
