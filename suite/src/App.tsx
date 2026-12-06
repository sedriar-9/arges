import { VaultGate } from './components/VaultGate';
import { AppShell } from './layouts/AppShell';
import { MODULES } from './modules/registry';
import { Backup } from './routes/Backup';
import { Clients } from './routes/Clients';
import { Tasks } from './routes/Tasks';
import { ClientDetail } from './routes/ClientDetail';
import { CaseDetail } from './routes/CaseDetail';
import { SheetFlow } from './routes/SheetFlow';
import { SmartCopy } from './routes/SmartCopy';
import { DocMatch } from './routes/DocMatch';
import { DocReady } from './routes/DocReady';
import { DeskFlow } from './routes/DeskFlow';
import { ReplyFlow } from './routes/ReplyFlow';
import { PortalWatch } from './routes/PortalWatch';
import { ProcessBook } from './routes/ProcessBook';
import { Relay } from './routes/Relay';
import { ModulePage } from './routes/ModulePage';
import { Overview, OverviewRail } from './routes/Overview';
import { RouterProvider, match, usePath } from './routes/router';
import { Settings } from './routes/Settings';
import { EmptyState, Button } from './components/ui';
import { useTheme } from './state/theme';

function Routes() {
  const path = usePath().split('?')[0]!;
  if (path === '/overview' || path === '/') return <AppShell rail={<OverviewRail />}><Overview /></AppShell>;
  if (path === '/clients') return <AppShell><Clients /></AppShell>;
  const client = match('/clients/:id', path);
  if (client) return <AppShell><ClientDetail key={client.id} id={client.id!} /></AppShell>;
  const kase = match('/cases/:id', path);
  if (kase) return <AppShell><CaseDetail key={kase.id} id={kase.id!} /></AppShell>;
  if (path === '/sheetflow') return <AppShell><SheetFlow /></AppShell>;
  if (path === '/documents') return <AppShell><DocReady /></AppShell>;
  if (path === '/docmatch') return <AppShell><DocMatch /></AppShell>;
  if (path === '/deskflow') return <AppShell><DeskFlow /></AppShell>;
  if (path === '/processbook') return <AppShell><ProcessBook /></AppShell>;
  if (path === '/portalwatch') return <AppShell><PortalWatch /></AppShell>;
  if (path === '/relay') return <AppShell><Relay /></AppShell>;
  if (path === '/replyflow') return <AppShell><ReplyFlow /></AppShell>;
  if (path === '/smartcopy') return <AppShell><SmartCopy /></AppShell>;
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
