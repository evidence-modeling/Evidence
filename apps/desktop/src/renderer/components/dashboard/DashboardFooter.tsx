import { version } from '../../../../package.json';

export function DashboardFooter() {
  return (
    <footer className="flex min-h-dashboard-footer-height shrink-0 items-center px-4 text-[11px] text-muted-foreground">
      v{version}
    </footer>
  );
}
