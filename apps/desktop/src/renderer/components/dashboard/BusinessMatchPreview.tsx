import { useDeferredValue, useMemo } from 'react';
import { matchBusinessPatterns } from '@evidence/model-core';

export function BusinessMatchPreview({ content }: { content: string }) {
  const brief = useDeferredValue(content);
  const { matches, patterns, questions } = useMemo(
    () => matchBusinessPatterns(brief),
    [brief],
  );
  if (!matches.length && !patterns.length && !questions.length) return null;
  const candidates = [...matches, ...patterns];
  const checks = new Set([
    ...matches.map(({ assumption }) => `${assumption}？`),
    ...patterns.flatMap((pattern) => pattern.questions),
    ...questions,
  ]);
  return (
    <section
      aria-label="本地匹配建议"
      aria-busy={brief !== content}
      className="text-xs text-secondary-foreground aria-busy:opacity-50"
    >
      <details>
        <summary className="cursor-pointer rounded-sm py-1 text-primary focus-visible:outline-2 focus-visible:outline-ring">
          {candidates.length > 0 && (
            <>
              本地建议：
              {candidates
                .slice(0, 3)
                .map(({ title }) => title)
                .join('、')}
              {candidates.length > 3 && ` 等 ${candidates.length} 项`} ·
              匹配依据
            </>
          )}
          {candidates.length > 0 && checks.size > 0 && '与'}
          {checks.size > 0 && `待确认问题（${checks.size}）`}
        </summary>
        <div className="mt-2 flex flex-col gap-1.5 leading-relaxed">
          {candidates.map((candidate) => (
            <p
              key={
                'patternId' in candidate
                  ? candidate.patternId
                  : candidate.archetypeId
              }
            >
              <strong>{candidate.title}</strong> · 命中「
              {candidate.evidence.join('」「')}」。{candidate.reason}
            </p>
          ))}
          {checks.size > 0 && (
            <ul className="list-disc pl-4">
              {Array.from(checks, (question) => (
                <li key={question}>{question}</li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </section>
  );
}
