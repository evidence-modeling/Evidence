import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, DisclosureContent } from '@evidence/desktop-ui-kit';
import { chevronClass, rowClass } from './flowNavigatorRailStyles';
import type { FlowNavigatorDisclosure } from './FlowNavigatorStoryTree';

export function FlowNavigatorGroup({
  title,
  count,
  disclosure,
  reveal,
  children,
}: {
  title: string;
  count: number;
  disclosure?: FlowNavigatorDisclosure;
  reveal?: string | number;
  children: ReactNode;
}) {
  const id = useId();
  const [state, setState] = useState({
    disclosure,
    reveal,
    open: disclosure?.expanded ?? reveal !== undefined,
    visited: false,
  });
  // A new global command wins over manual toggles. Moving away or hiding the
  // lens must not undo the user's choice; only a new destination reveals it.
  if (state.disclosure !== disclosure || state.reveal !== reveal) {
    setState({
      disclosure,
      reveal,
      visited: state.visited || state.open,
      open:
        state.disclosure !== disclosure
          ? !!disclosure?.expanded
          : reveal !== undefined || state.open,
    });
  }
  if (!count) return null;
  return (
    <section aria-label={title}>
      <h3>
        <button
          type="button"
          className={cn(
            rowClass,
            'flex min-h-9 items-center gap-2 font-semibold',
          )}
          aria-label={`${title} ${count}`}
          aria-controls={id}
          aria-expanded={state.open}
          onClick={() =>
            setState({ ...state, open: !state.open, visited: true })
          }
        >
          <ChevronRight
            className={cn(chevronClass, state.open && 'rotate-90')}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="text-[11px] font-normal text-muted-foreground tabular-nums">
            {count}
          </span>
        </button>
      </h3>
      <DisclosureContent id={id} open={state.open}>
        {(state.open || state.visited) && children}
      </DisclosureContent>
    </section>
  );
}
