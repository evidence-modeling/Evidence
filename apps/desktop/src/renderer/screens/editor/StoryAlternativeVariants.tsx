import type { StoryReadingLine } from '@evidence/model-core';
import { useMemo } from 'react';
import {
  alternativeCatalog,
  type AlternativeState,
} from './storyAlternativeModel';
import { StoryBranch } from './StoryBranch';

type BranchProps = {
  state: AlternativeState;
  line: StoryReadingLine;
  isCurrent: () => boolean;
};

export function StoryAlternativeVariants({
  state,
  line,
  flowId,
  isCurrent,
}: BranchProps & { flowId: string }) {
  const { document } = state;
  const catalog = useMemo(() => {
    try {
      return alternativeCatalog({ document }, flowId);
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }, [document, flowId]);
  if (catalog instanceof Error)
    return <p role="alert">无法读取故事：{catalog.message}</p>;
  const { base, others } = catalog;
  return (
    <StoryBranch
      state={state}
      line={line}
      base={base}
      others={others}
      isCurrent={isCurrent}
    />
  );
}
