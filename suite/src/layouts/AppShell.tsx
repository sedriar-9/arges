import { CheckSquare, Crosshair, Database, HelpCircle, LayoutDashboard, Lock, Menu, Settings, Users, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Logo } from '../components/Logo';
import { cx } from '../components/ui';
import { MODULES } from '../modules/registry';
import { Link, navigate, usePath } from '../routes/router';
import { ClientPicker } from '../components/ClientPicker';
import { useSelection } from '../state/selection';
import { getRepos } from '../repositories/repos';
import { getVault } from '../security/vault';

const WORKSPACE = [
  { name: 'Overview', route: '/overview', icon: LayoutDashboard },
  { name: 'Clients', route: '/clients', icon: Users },
  { name: 'Tasks', route: '/tasks', icon: CheckSquare },
];
const FOOTER = [
  { name: 'Local storage & backup', route: '/backup', icon: Database },
  { name: 'Settings', route: '/settings', icon: Settings },
];

function NavItem({ to, icon: Icon, label, active, collapsible }: { to: string; icon: React.ComponentType<{ className?: string }>; label: string; active: boolean; collapsible: boolean }) {
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      title={label}
      className={cx(
        'flex min-h-10 items-center gap-3 rounded-control px-3 text-body',
        collapsible && 'md:justify-center lg:justify-start',
        active ? 'bg-primary-soft font-semibold text-primary' : 'text-ink hover:bg-surface-2',
      )}
    >
      <Icon className="size-[18px] shrink-0" aria-hidden />
      <span className={cx(collapsible && 'md:sr-only lg:not-sr-only')}>{label}</span>
    </Link>
  );
}

function NavSection({ title, collapsible }: { title: string; collapsible: boolean }) {
  return <p className={cx('px-3 pt-4 pb-1 text-meta font-semibold tracking-wider text-muted uppercase', collapsible && 'md:sr-only lg:not-sr-only')}>{title}</p>;
}

function Nav({ path, collapsible }: { path: string; collapsible: boolean }) {
  const isActive = (r: string) => path === r || path.startsWith(`${r}/`) || (r === '/clients' && path.startsWith('/cases/'));
  return (
    <nav aria-label="Main" className="flex h-full flex-col gap-0.5 overflow-y-auto p-3">
      <NavSection title="Workspace" collapsible={collapsible} />
      {WORKSPACE.map((i) => (
        <NavItem key={i.route} to={i.route} icon={i.icon} label={i.name} active={isActive(i.route)} collapsible={collapsible} />
      ))}
      <NavSection title="Tools" collapsible={collapsible} />
      {MODULES.map((m) => (
        <NavItem key={m.id} to={m.route} icon={m.icon} label={m.name} active={isActive(m.route)} collapsible={collapsible} />
      ))}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        {FOOTER.map((i) => (
          <NavItem key={i.route} to={i.route} icon={i.icon} label={i.name} active={isActive(i.route)} collapsible={collapsible} />
        ))}
      </div>
    </nav>
  );
}

/**
 * Full-page layout (§2.1): sticky 64px header; 232px sidebar that collapses to
 * 64px below 1100px and becomes a drawer below 768px; optional 288px right
 * rail shown from 1200px.
 */
export function AppShell({ children, rail }: { children: ReactNode; rail?: ReactNode }) {
  const path = usePath();
  const [drawer, setDrawer] = useState(false);
  useEffect(() => setDrawer(false), [path]);

  return (
    <div className="flex h-screen flex-col">
      {/* The workspace routes with the URL hash, so the skip link moves focus itself instead of changing the hash. */}
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-control focus:bg-surface focus:p-2"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <button type="button" className="rounded-control p-2 hover:bg-surface-2 md:hidden" aria-label="Open navigation" onClick={() => setDrawer(true)}>
          <Menu className="size-5" aria-hidden />
        </button>
        <Logo />
        <div className="mx-auto hidden w-full max-w-[480px] md:block">
          <ClientPicker value={null} onChange={(id) => id && navigate(`/clients/${id}`)} label="Search clients" hideLabel placeholder="Search clients by name, ID, email, phone…" />
        </div>
        <CurrentClientChip />
        <div className="ml-auto flex items-center gap-1">
          <a href="https://github.com/sedriar-9/arges/tree/main/suite/docs" target="_blank" rel="noreferrer" className="flex min-h-10 items-center gap-2 rounded-control px-3 hover:bg-surface-2">
            <HelpCircle className="size-[18px]" aria-hidden />
            <span className="hidden lg:inline">Help</span>
          </a>
          <button type="button" onClick={() => void getVault().lock()} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-control px-3 hover:bg-surface-2">
            <Lock className="size-[18px]" aria-hidden />
            <span className="hidden lg:inline">Lock</span>
          </button>
          <Link to="/settings" className="flex min-h-10 items-center rounded-control px-3 hover:bg-surface-2" aria-label="Settings">
            <Settings className="size-[18px]" aria-hidden />
          </Link>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden shrink-0 border-r border-line bg-surface md:block md:w-16 lg:w-[232px]">
          <Nav path={path} collapsible />
        </aside>

        {drawer && (
          <div className="fixed inset-0 z-30 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
            <aside className="absolute inset-y-0 left-0 flex w-[280px] flex-col bg-surface shadow-xl">
              <div className="flex h-16 items-center justify-between border-b border-line px-4">
                <Logo />
                <button type="button" className="rounded-control p-2 hover:bg-surface-2" aria-label="Close navigation" onClick={() => setDrawer(false)}>
                  <X className="size-5" aria-hidden />
                </button>
              </div>
              <Nav path={path} collapsible={false} />
            </aside>
          </div>
        )}

        <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-y-auto p-4 outline-none md:p-6 lg:p-8">
          <div className="mx-auto max-w-[1200px] min-w-0">{children}</div>
        </main>

        {rail && <aside className="hidden w-[288px] shrink-0 overflow-y-auto border-l border-line bg-surface p-4 xl:block">{rail}</aside>}
      </div>
    </div>
  );
}

/** Shows which client is selected, so sensitive actions are never ambiguous (§3). */
function CurrentClientChip() {
  const [sel, setSel] = useSelection();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!sel.clientId) return setName(null);
    getRepos()
      .getClient(sel.clientId)
      .then(
        (c) => setName(`${c.data.displayName} · ${c.externalId}`),
        () => void setSel(null),
      );
  }, [sel.clientId, setSel]);
  if (!sel.clientId || !name) return null;
  return (
    <div className="hidden items-center gap-1 rounded-full border border-primary/40 bg-primary-soft py-1 pr-1 pl-3 text-meta lg:flex">
      <Crosshair className="size-3.5 text-primary" aria-hidden />
      <span className="sr-only">Current client:</span>
      <Link to={`/clients/${sel.clientId}`} className="max-w-56 truncate font-medium text-primary hover:underline">
        {name}
      </Link>
      <button type="button" onClick={() => void setSel(null)} aria-label="Clear current client" className="cursor-pointer rounded-full p-1 text-muted hover:text-ink">
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
