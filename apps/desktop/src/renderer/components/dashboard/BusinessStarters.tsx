import { useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, ListFilter } from 'lucide-react';
import { hasProjectExample } from '@evidence/desktop-contracts/ipc';
import type { ProjectTemplateId } from '@evidence/desktop-contracts/projects';
import { businessCatalog } from '@evidence/model-core';
import { Button, ToggleGroup, ToggleGroupItem } from '@evidence/desktop-ui-kit';
import { quickExamples, type Scenario } from './starterCatalog';

type StarterProps = {
  scenarios: readonly Scenario[];
  disabled: boolean;
  onSelect: (id: ProjectTemplateId) => void;
  onDraft: (brief: string) => void;
};

export function BusinessStarters(props: StarterProps) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section aria-label="业务示例" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {expanded ? (
          <h2 className="text-sm font-semibold">业务示例</h2>
        ) : (
          <>
            <span className="text-xs text-secondary-foreground">试试示例</span>
            {quickExamples.map(({ id, title, brief }) => (
              <Button
                key={id}
                type="button"
                size="xs"
                variant="outline"
                disabled={props.disabled}
                aria-label={`填入原文 · ${title}`}
                onClick={() => props.onDraft(brief)}
              >
                {title}
              </Button>
            ))}
          </>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-primary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <>
              收起示例 <ChevronUp aria-hidden="true" />
            </>
          ) : (
            <>
              更多示例 <ChevronDown aria-hidden="true" />
            </>
          )}
        </Button>
      </div>
      {expanded && <ScenarioList {...props} />}
    </section>
  );
}

function ScenarioList({
  scenarios,
  disabled,
  onSelect,
  onDraft,
}: StarterProps) {
  const [filters, setFilters] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const visible = filters.length
    ? scenarios.filter(({ patternIds }) =>
        filters.every((id) => patternIds.includes(id)),
      )
    : scenarios;

  const fillPatterns = () => {
    const brief = businessCatalog.patterns
      .filter(({ patternId }) => filters.includes(patternId))
      .map(({ title, spine }) => `${title}：${spine}。`)
      .join('\n');
    onDraft(brief);
  };

  const openExample = async (id: string) => {
    setError(undefined);
    try {
      await window.evidenceAPI.projects.openExample(id);
    } catch {
      setError('无法在浏览器中打开案例。请检查默认浏览器设置后重试。');
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-4 py-2">
      <details>
        <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-sm py-1 text-xs text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <ListFilter className="size-3.5" aria-hidden="true" />
          筛选{filters.length > 0 && `（${filters.length}）`}
        </summary>
        <p className="my-2 text-xs text-muted-foreground">履约模式（可多选）</p>
        <ToggleGroup
          type="multiple"
          aria-label="履约模式"
          value={filters}
          onValueChange={setFilters}
          className="w-full flex-wrap justify-start p-0"
        >
          {businessCatalog.patterns.map(({ patternId, title }) => (
            <ToggleGroupItem key={patternId} value={patternId}>
              {title}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </details>
      {filters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="mr-auto text-xs text-muted-foreground">
            {visible.length
              ? `${visible.length} 个相关示例`
              : '没有同时包含这些模式的示例。'}
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setFilters([])}
          >
            清除筛选
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={fillPatterns}
          >
            按所选模式填入原文
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {visible.map(({ id, title, description, template, brief }) => (
        <article
          key={id}
          aria-label={title}
          className="grid grid-cols-[minmax(0,1fr)_5rem_6rem_6rem] items-center gap-2 border-t border-border py-2"
        >
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium">{title}</h3>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {description}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-primary"
            disabled={disabled}
            aria-label={`填入原文 · ${title}`}
            onClick={() => onDraft(brief)}
          >
            填入原文
          </Button>
          {template && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => onSelect(template.id)}
              aria-label={`用模板新建 · ${template.name} · ${template.entityCount} 业务对象 · ${template.ruleCount} 规则`}
            >
              用模板新建
            </Button>
          )}
          {hasProjectExample(id) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="col-start-4 text-muted-foreground"
              aria-label={`查看案例 · ${title}（在浏览器中打开）`}
              disabled={disabled}
              onClick={() => void openExample(id)}
            >
              查看案例 <ArrowUpRight aria-hidden="true" />
            </Button>
          )}
        </article>
      ))}
    </div>
  );
}
