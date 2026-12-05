import { ExternalLink, Lock, PanelRight, Unlock } from 'lucide-react';
import { browser } from 'wxt/browser';
import { Logo } from '../../src/components/Logo';
import { openWorkspace } from '../../src/components/VaultGate';
import { Badge, Button, cx } from '../../src/components/ui';
import { MODULES } from '../../src/modules/registry';
import { getVault } from '../../src/security/vault';
import { useTheme } from '../../src/state/theme';
import { useVaultStatus } from '../../src/state/vault';
import { useSelection } from '../../src/state/selection';
import { getRepos } from '../../src/repositories/repos';
import { useEffect, useState } from 'react';

/** Toolbar popup (§2.3): a launcher, 360 × 480. */
export function Popup() {
  useTheme();
  const { status } = useVaultStatus();
  const go = (route: string) => void openWorkspace(route).then(() => window.close());

  async function openSidePanel() {
    const win = await browser.windows.getCurrent();
    if (win.id !== undefined) await browser.sidePanel.open({ windowId: win.id });
    window.close();
  }

  return (
    <div className="flex h-[480px] w-[360px] flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Logo />
        {status === 'unlocked' ? (
          <button type="button" onClick={() => void getVault().lock()} className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-control px-2 text-meta hover:bg-surface-2">
            <Unlock className="size-4 text-success" aria-hidden /> Unlocked · Lock
          </button>
        ) : (
          <Badge tone="neutral">
            <Lock className="mr-1 size-3" aria-hidden /> {status === 'uninitialized' ? 'No vault yet' : 'Locked'}
          </Badge>
        )}
      </header>

      <CurrentClient enabled={status === 'unlocked'} />

      <nav aria-label="Tools" className="grid grid-cols-3 gap-2">
        {MODULES.map((m) => {
          const Icon = m.icon;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => go(m.route)}
              className={cx('flex cursor-pointer flex-col items-center gap-1.5 rounded-card border border-line bg-surface p-3 text-meta hover:border-primary hover:bg-primary-soft')}
            >
              <Icon className="size-5 text-primary" aria-hidden />
              {m.name}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-2">
        <Button onClick={() => void openSidePanel()}>
          <PanelRight className="size-4" aria-hidden /> Open sidebar
        </Button>
        <Button variant="primary" onClick={() => go('/overview')}>
          <ExternalLink className="size-4" aria-hidden /> Open workspace
        </Button>
      </div>
    </div>
  );
}

function CurrentClient({ enabled }: { enabled: boolean }) {
  const [sel] = useSelection();
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !sel.clientId) return setLabel(null);
    getRepos()
      .getClient(sel.clientId)
      .then(
        (c) => setLabel(`${c.data.displayName} · ${c.externalId}`),
        () => setLabel(null),
      );
  }, [enabled, sel.clientId]);
  return (
    <p className="truncate text-meta text-muted">
      Current client: {label ? <span className="font-medium text-ink">{label}</span> : enabled ? 'none selected' : 'unlock to see'}
    </p>
  );
}
