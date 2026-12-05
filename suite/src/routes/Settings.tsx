import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Notice, PageHeader, TextField } from '../components/ui';
import { checkPassphrase, getVault, VaultError } from '../security/vault';
import { useTheme, type ThemePref } from '../state/theme';

export function Settings() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="flex flex-col gap-6">
        <Appearance />
        <AutoLock />
        <ChangePassphrase />
      </div>
    </>
  );
}

function Appearance() {
  const [theme, setTheme] = useTheme();
  const options: { value: ThemePref; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'Match system' },
  ];
  return (
    <Card className="p-6">
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-section font-semibold">Appearance</legend>
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-2">
            <input type="radio" name="theme" className="size-4" checked={theme === o.value} onChange={() => setTheme(o.value)} />
            {o.label}
          </label>
        ))}
      </fieldset>
    </Card>
  );
}

function AutoLock() {
  const [minutes, setMinutes] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void getVault().idleMinutes().then(setMinutes);
  }, []);
  return (
    <Card className="flex flex-col gap-3 p-6">
      <h2 className="text-section font-semibold">Automatic lock</h2>
      <p className="text-muted">The vault locks after this many minutes without activity in any ARGES page, and always when Chrome closes.</p>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          label="Lock after (minutes)"
          type="number"
          min={1}
          max={240}
          className="w-48"
          value={minutes ?? ''}
          onChange={(e) => {
            setSaved(false);
            setMinutes(Number(e.target.value));
          }}
        />
        <Button
          onClick={() => {
            if (minutes) void getVault().setIdleMinutes(minutes).then(() => setSaved(true));
          }}
        >
          Save
        </Button>
        <Button variant="ghost" onClick={() => void getVault().lock()}>
          Lock now
        </Button>
      </div>
      {saved && <Notice tone="success">Saved.</Notice>}
    </Card>
  );
}

function ChangePassphrase() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const weak = next ? checkPassphrase(next) : null;
  const mismatch = confirm && confirm !== next ? 'The passphrases do not match.' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      await getVault().changePassphrase(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setResult({ tone: 'success', text: 'Passphrase changed. Existing backups still use the passphrase they were made with.' });
    } catch (err) {
      setResult({ tone: 'error', text: err instanceof VaultError ? err.message : 'The passphrase could not be changed.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-6">
      <form onSubmit={submit} className="flex max-w-md flex-col gap-4">
        <h2 className="text-section font-semibold">Change vault passphrase</h2>
        <TextField label="Current passphrase" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        <TextField label="New passphrase" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} error={weak} required />
        <TextField label="Confirm new passphrase" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={mismatch} required />
        {result && <Notice tone={result.tone}>{result.text}</Notice>}
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={!current || !next || !!weak || !!mismatch || !confirm}>
            Change passphrase
          </Button>
        </div>
      </form>
    </Card>
  );
}
