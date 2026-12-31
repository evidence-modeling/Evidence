import { useId, useMemo, useState } from 'react';
import { SelectField, SelectItem } from '@evidence/desktop-ui-kit';
import {
  alternativeCatalog,
  type AlternativeState,
} from './storyAlternativeModel';
import type { SourceLine } from './useSourceStories';
import { StoryBranch } from './StoryBranch';
import { StoryVariantComparison } from './StoryVariantComparison';

type BranchProps = {
  state: AlternativeState;
  line: SourceLine;
  isCurrent: () => boolean;
};

export function StoryAlternativeVariants({
  state,
  line,
  flowId,
  create,
  isCurrent,
}: BranchProps & { flowId: string; create: boolean }) {
  const { document, flows } = state;
  const catalog = useMemo(() => {
    try {
      return alternativeCatalog({ document, flows }, flowId);
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }, [document, flows, flowId]);
  const id = useId();
  const [selected, setSelected] = useState<string>();
  if (catalog instanceof Error)
    return <p role="alert">无法读取故事：{catalog.message}</p>;
  const { base, others, variants } = catalog;
  if (create)
    return (
      <StoryBranch
        state={state}
        line={line}
        base={base}
        others={others}
        isCurrent={isCurrent}
      />
    );
  if (!others.length) return <p>暂无其他故事。可以补充分支后再比较。</p>;
  const variant = others.find((story) => story.id === selected) ?? variants[0];
  return (
    <>
      <label htmlFor={id}>与「{base.title}」比较</label>
      <SelectField
        id={id}
        placeholder="选择对照故事"
        value={variant?.id ?? ''}
        onValueChange={setSelected}
      >
        {others.map((story) => (
          <SelectItem key={story.id} value={story.id}>
            {story.title}
            {variants.includes(story) && ' · 相关变体'}
          </SelectItem>
        ))}
      </SelectField>
      {!variants.length && !variant && (
        <p>暂无关联变体，也可以选择其他故事比较。</p>
      )}
      {variant && (
        <StoryVariantComparison
          key={variant.id}
          state={state}
          base={base}
          variant={variant}
        />
      )}
    </>
  );
}
