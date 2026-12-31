import { Toaster as SonnerToaster } from 'sonner';

export { toast } from 'sonner';

export const Toaster = () => (
  <SonnerToaster
    position="bottom-right"
    offset={16}
    gap={8}
    closeButton
    duration={4000}
    className="evidence-toaster"
    toastOptions={{
      classNames: {
        toast:
          'rounded-md border border-border bg-surface text-foreground shadow-overlay text-[12px]',
        description: 'text-muted-foreground text-[11px]',
        actionButton:
          'rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground',
        cancelButton:
          'rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground',
        closeButton:
          'border-border bg-surface text-muted-foreground hover:text-foreground',
        error: 'border-destructive-border',
        success: 'border-success-border',
      },
    }}
  />
);
