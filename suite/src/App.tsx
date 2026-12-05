import { VaultGate } from './components/VaultGate';
import { AppShell } from './layouts/AppShell';
import { MODULES } from './modules/registry';
import { Backup } from './routes/Backup';
import { Clients, Tasks } from './routes/Clients';
import { ModulePage } from './routes/ModulePage';
import { Overview, OverviewRail } from './routes/Overview';
import { RouterProvider, usePath } from './routes/router';
import { Settings } from './routes/Settings';
import { EmptyState, Button } from './components/ui';
import { useTheme } from './state/theme';

function Routes() {
  const path = usePath().split('?')[0]!;
  if (path === '/overview' || path === '/') return <AppShell rail={<OverviewRail />}><Overview /></AppShell>;
  if (path === '/clients' || path.startsWith('/clients/') || path.startsWith('/cases/')) return <AppShell><Clients /></AppShell>;
  if (path === '/tasks') return <AppShell><Tasks /></AppShell>;
  if (path === '/settings') return <AppShell><Settings /></AppShell>;
  if (path === '/backup') return <AppShell><Backup /></AppShell>;
  const m = MODULES.find((x) => path === x.route || path.startsWith(`${x.route}/`));
  if (m) return <AppShell><ModulePage module={m} /></AppShell>;
  return (
    <AppShell>
      <EmptyState title="Page not found" action={<Button onClick={() => (window.location.hash = '/overview')}>Go to overview</Button>} />
    </AppShell>
  );
}

export function App() {
  useTheme();
  return (
    <RouterProvider>
      <VaultGate>
        <Routes />
      </VaultGate>
    </RouterProvider>
  );
}
