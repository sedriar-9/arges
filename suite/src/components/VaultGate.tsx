import { Lock, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { browser, type Browser } from 'wxt/browser';
import { getVault, checkPassphrase, VaultError, MIN_PASSPHRASE_LENGTH } from '../security/vault';
import { useActivityTouch, useVaultStatus } from '../state/vault';
import { Logo } from './Logo';
import { Button, Card, Notice, Spinner, TextField } from './ui';

/**
 * Renders children only while the vault is unlocked; otherwise shows the
 * create-vault or unlock screen. `compact` is for the popup and side panel.
 */
export function VaultGate({ children, compact }: { children: ReactNode; compact?: boolean }) {
  const { status, refresh } = useVaultStatus();
  useActivityTouch(status === 'unlocked');
  if (status === 'loading') return <Spinner />;
  if (status === 'unlocked') return <>{children}</>;
  const Screen = status === 'uninitialized' ? CreateVault : Unlock;
  return (
    <div className={compact ? 'p-4' : 'flex min-h-screen items-center justify-center p-6'}>
      <Card className={compact ? 'p-4' : 'w-full max-w-[440px] p-8'}>
        <Screen onDone={refresh} compact={compact} />
      </Card>
    </div>
  );
}

function CreateVault({ onDone, compact }: { onDone: () => void; compact?: boolean }) {
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const weak = pass ? checkPassphrase(pass) : null;
  const mismatch = confirm && confirm !== pass ? 'The passphrases do not match.' : null;

  if (compact) {
    return (
      <div className="flex flex-col gap-3">
        <Logo />
        <p>Set up your encrypted vault in the workspace to get started.</p>
        <Button variant="primary" onClick={() => void openWorkspace('/overview')}>
          Open workspace
        </Button>
      </div>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (weak || mismatch || !ack) return;
    setBusy(true);
    setError(null);
    try {
      await getVault().create(pass);
      onDone();
    } catch (err) {
      setError(err instanceof VaultError ? err.message : 'The vault could not be created.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <Logo />
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Create your vault</h1>
        <p className="text-muted">Client records are encrypted on this computer with a passphrase only you know.</p>
      </div>
      <TextField
        label="Passphrase"
        type="password"
        autoComplete="new-password"
        value={pass}
        onChange={(e) => setPass(e.target.value)}
        hint={`At least ${MIN_PASSPHRASE_LENGTH} characters. A short sentence is easy to remember.`}
        error={weak}
        required
        autoFocus
      />
      <TextField
        label="Confirm passphrase"
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={mismatch}
        required
      />
      <Notice tone="warning" title="There is no recovery">
        If you forget this passphrase, nobody (including ARGES) can open your data. Keep an encrypted backup.
      </Notice>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 size-4" checked={ack} onChange={(e) => setAck(e.target.checked)} />
        <span>I understand that a forgotten passphrase cannot be recovered.</span>
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <Button type="submit" variant="primary" busy={busy} disabled={!pass || !!weak || !!mismatch || !confirm || !ack}>
        <ShieldCheck className="size-4" aria-hidden /> Create vault
      </Button>
      <p className="text-meta text-muted">Encryption: AES-256-GCM, key derived with PBKDF2-SHA-256 (600,000 rounds). Stored only in this browser profile.</p>
    </form>
  );
}

function Unlock({ onDone, compact }: { onDone: () => void; compact?: boolean }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await getVault().unlock(pass);
      setPass('');
      onDone();
    } catch (err) {
      setError(err instanceof VaultError ? err.message : 'The vault could not be unlocked.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Logo />
      <div className="flex items-center gap-2">
        <Lock className="size-5 text-muted" aria-hidden />
        <h1 className={compact ? 'text-section font-semibold' : 'text-title font-semibold'}>Vault locked</h1>
      </div>
      <TextField
        label="Passphrase"
        type="password"
        autoComplete="current-password"
        value={pass}
        onChange={(e) => setPass(e.target.value)}
        error={error}
        required
        autoFocus
      />
      <Button type="submit" variant="primary" busy={busy} disabled={!pass}>
        Unlock
      </Button>
    </form>
  );
}

/**
 * Focuses an open workspace tab or opens a new one. Uses runtime.getContexts
 * (Chrome 116+) so no "tabs" permission is needed to find our own page.
 */
export async function openWorkspace(route = '/overview'): Promise<void> {
  const base = browser.runtime.getURL('/app.html');
  const url = `${base}#${route}`;
  const contexts = await browser.runtime.getContexts({ contextTypes: ['TAB' as Browser.runtime.ContextType] });
  const open = contexts.find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
  if (open) {
    await browser.tabs.update(open.tabId, { active: true, url });
    if (open.windowId >= 0) await browser.windows.update(open.windowId, { focused: true });
  } else {
    await browser.tabs.create({ url });
  }
}
