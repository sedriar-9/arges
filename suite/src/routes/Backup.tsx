import { Download, HardDrive, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import {
  applyRestore,
  BackupError,
  createBackup,
  previewRestore,
  readBackup,
  wipeAllData,
  type BackupPayload,
  type ConflictPolicy,
  type RestorePreview,
} from '../backup/backup';
import { Button, Card, ConfirmDialog, Notice, PageHeader, TextField, formatBytes } from '../components/ui';
import { removeDemoData } from '../fixtures/demo';
import { checkPassphrase } from '../security/vault';
import { useAsync } from '../state/useAsync';

const STORE_LABELS: Record<string, string> = {
  clients: 'Clients',
  cases: 'Cases',
  tasks: 'Tasks',
  documents: 'Documents',
  extractedFields: 'Extracted fields',
  imports: 'Imports',
  fieldTemplates: 'Form templates',
  checks: 'Checks',
  workspaces: 'Browser workspaces',
  watchRules: 'Watch rules',
  watchEvents: 'Watch events',
  replyTemplates: 'Reply templates',
  sops: 'Procedures',
  mailLinks: 'Email links',
  activity: 'Activity entries',
  settings: 'Settings',
};

export function Backup() {
  return (
    <>
      <PageHeader title="Local storage & backup" description="Your data lives only in this Chrome profile. Back it up regularly." />
      <div className="flex flex-col gap-6">
        <StorageUsage />
        <Notice tone="warning" title="Uninstalling removes your data">
          Removing the extension or deleting this Chrome profile deletes the vault. There is no sync between computers; a backup is the
          only copy.
        </Notice>
        <ExportBackup />
        <RestoreBackup />
        <DemoData />
        <DeleteEverything />
      </div>
    </>
  );
}

function StorageUsage() {
  const est = useAsync(() => (navigator.storage?.estimate ? navigator.storage.estimate() : Promise.resolve({} as StorageEstimate)));
  const used = est.data?.usage ?? 0;
  const quota = est.data?.quota ?? 0;
  const pct = quota ? Math.min(100, (used / quota) * 100) : 0;
  return (
    <Card className="flex flex-col gap-3 p-6">
      <h2 className="flex items-center gap-2 text-section font-semibold">
        <HardDrive className="size-5" aria-hidden /> Storage
      </h2>
      {quota ? (
        <>
          <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Storage used">
            <div className={pct > 80 ? 'h-full bg-warning' : 'h-full bg-primary'} style={{ width: `${Math.max(pct, 0.5)}%` }} />
          </div>
          <p className="text-muted">
            {formatBytes(used)} used of about {formatBytes(quota)} available to the browser (an estimate).
          </p>
          {pct > 80 && <Notice tone="warning">Storage is nearly full. Export a backup and remove old documents.</Notice>}
        </>
      ) : (
        <p className="text-muted">The browser did not report a storage estimate.</p>
      )}
    </Card>
  );
}

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function ExportBackup() {
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const weak = pass ? checkPassphrase(pass) : null;
  const mismatch = confirm && confirm !== pass ? 'The passphrases do not match.' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const text = await createBackup(pass);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      download(text, `arges-backup-${stamp}.arges.json`);
      setPass('');
      setConfirm('');
      setResult({ tone: 'success', text: 'Backup downloaded. Keep it somewhere safe and remember its passphrase.' });
    } catch (err) {
      setResult({ tone: 'error', text: err instanceof BackupError ? err.message : 'The backup could not be created.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-6">
      <form onSubmit={submit} className="flex max-w-md flex-col gap-4">
        <h2 className="flex items-center gap-2 text-section font-semibold">
          <Download className="size-5" aria-hidden /> Export encrypted backup
        </h2>
        <p className="text-muted">
          The backup file is encrypted with its own passphrase. It can be the same as your vault passphrase. You will need it to restore.
        </p>
        <TextField label="Backup passphrase" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} error={weak} required />
        <TextField label="Confirm backup passphrase" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={mismatch} required />
        {result && <Notice tone={result.tone}>{result.text}</Notice>}
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={!pass || !!weak || !!mismatch || !confirm}>
            Export backup
          </Button>
        </div>
      </form>
    </Card>
  );
}

function RestoreBackup() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<BackupPayload | null>(null);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [policy, setPolicy] = useState<ConflictPolicy>('skip');
  const [done, setDone] = useState<string | null>(null);

  function reset() {
    setPayload(null);
    setPreview(null);
    setPass('');
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function open(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (file.size > 512 * 1024 * 1024) throw new BackupError('INVALID_CONTENT', 'This file is too large to be an ARGES backup.');
      const p = await readBackup(await file.text(), pass);
      setPayload(p);
      setPreview(await previewRestore(p));
    } catch (err) {
      setError(err instanceof BackupError ? err.message : 'The backup could not be read.');
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!payload) return;
    setBusy(true);
    setError(null);
    try {
      const r = await applyRestore(payload, policy);
      setDone(`Restore complete: ${r.written} records written, ${r.skipped} kept as they were.`);
      reset();
    } catch {
      setError('The restore failed and nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  const rows = preview ? Object.entries(preview).filter(([, p]) => p.incoming > 0) : [];
  const conflicts = rows.reduce((n, [, p]) => n + p.conflicts, 0);

  return (
    <Card className="flex flex-col gap-4 p-6">
      <h2 className="flex items-center gap-2 text-section font-semibold">
        <Upload className="size-5" aria-hidden /> Restore from backup
      </h2>
      {!preview ? (
        <form onSubmit={open} className="flex max-w-md flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="backup-file" className="font-medium">
              Backup file
            </label>
            <input id="backup-file" ref={fileRef} type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-body" />
          </div>
          <TextField label="Passphrase of this backup" type="password" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} required />
          {error && <Notice tone="error">{error}</Notice>}
          {done && <Notice tone="success">{done}</Notice>}
          <div>
            <Button type="submit" busy={busy} disabled={!file || !pass}>
              Check backup
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          <p>Nothing has been changed yet. This is what the backup contains compared with this vault:</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-line text-meta text-muted">
                <tr>
                  <th className="py-2 pr-4 font-medium">Data</th>
                  <th className="py-2 pr-4 font-medium">In backup</th>
                  <th className="py-2 pr-4 font-medium">New</th>
                  <th className="py-2 pr-4 font-medium">Already identical</th>
                  <th className="py-2 pr-4 font-medium">Different here</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([store, p]) => (
                  <tr key={store} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4">{STORE_LABELS[store] ?? store}</td>
                    <td className="py-2 pr-4">{p.incoming}</td>
                    <td className="py-2 pr-4">{p.added}</td>
                    <td className="py-2 pr-4">{p.identical}</td>
                    <td className="py-2 pr-4">{p.conflicts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {conflicts > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-medium">{conflicts} records differ from this vault. For those:</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="policy" className="size-4" checked={policy === 'skip'} onChange={() => setPolicy('skip')} />
                Keep the version in this vault
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="policy" className="size-4" checked={policy === 'replace'} onChange={() => setPolicy('replace')} />
                Replace with the version from the backup
              </label>
            </fieldset>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex gap-2">
            <Button variant="primary" busy={busy} onClick={() => void apply()}>
              Restore
            </Button>
            <Button onClick={reset}>Cancel</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function DemoData() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Card className="flex flex-col gap-3 p-6">
      <h2 className="text-section font-semibold">Demo data</h2>
      <p className="text-muted">Removes the synthetic demo clients and everything linked to them. Your own records are not touched.</p>
      <div>
        <Button
          busy={busy}
          onClick={() => {
            setBusy(true);
            void removeDemoData()
              .then((n) => setMsg(n ? `Removed ${n} demo clients.` : 'There is no demo data.'))
              .finally(() => setBusy(false));
          }}
        >
          Remove demo data
        </Button>
      </div>
      {msg && <Notice tone="success">{msg}</Notice>}
    </Card>
  );
}

function DeleteEverything() {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Card className="flex flex-col gap-3 border-error/40 p-6">
      <h2 className="flex items-center gap-2 text-section font-semibold text-error">
        <Trash2 className="size-5" aria-hidden /> Delete all local data
      </h2>
      <p className="text-muted">Permanently removes the vault and every record from this Chrome profile. Backups and files you exported are not affected.</p>
      <div>
        <Button variant="danger" onClick={() => setOpen(true)}>
          Delete all local data…
        </Button>
      </div>
      <ConfirmDialog
        open={open}
        title="Delete all local data?"
        danger
        busy={busy}
        confirmLabel="Delete everything"
        confirmDisabled={typed !== 'DELETE'}
        onCancel={() => {
          setOpen(false);
          setTyped('');
        }}
        onConfirm={() => {
          setBusy(true);
          void wipeAllData().finally(() => {
            setBusy(false);
            setOpen(false);
            window.location.hash = '/overview';
          });
        }}
      >
        <p>This cannot be undone. Make sure you have a current backup if you may need this data again.</p>
        <TextField label='Type "DELETE" to confirm' value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
      </ConfirmDialog>
    </Card>
  );
}
