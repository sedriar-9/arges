import { Check, Copy, Eye, EyeOff, Pin, PinOff, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { getRepos, type Client } from '../repositories/repos';
import { FIELD_GROUPS } from '../schemas/records';
import { DATE_FORMATS, copyFields, maskValue, type CopyField, type DateFormat } from '../modules/smartcopy/fields';
import { Button, EmptyState, Notice, Spinner, cx } from './ui';
import { Clipboard as ClipboardIcon } from 'lucide-react';

const PREFS = 'prefs.smartcopy';
interface Prefs {
  dateFormat: DateFormat;
  pins: string[];
}
const DEFAULT_PREFS: Prefs = { dateFormat: 'DD/MM/YYYY', pins: [] };

function usePrefs(): [Prefs, (p: Prefs) => void] {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    void browser.storage.local.get(PREFS).then((r) => setPrefs({ ...DEFAULT_PREFS, ...(r[PREFS] as Partial<Prefs> | undefined) }));
  }, []);
  return [
    prefs,
    (p) => {
      setPrefs(p);
      void browser.storage.local.set({ [PREFS]: p });
    },
  ];
}

/**
 * Copy cards for the selected client (spec §4.5). The parent must key this
 * component by client ID so revealed values and copy state never carry over
 * to another client.
 */
export function CopyPanel({ clientId, compact }: { clientId: string | null; compact?: boolean }) {
  const [client, setClient] = useState<Client | null | 'loading'>('loading');
  const [prefs, setPrefs] = usePrefs();
  const [query, setQuery] = useState('');
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bulk, setBulk] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!clientId) return setClient(null);
    getRepos()
      .getClient(clientId)
      .then(setClient, () => setClient(null));
  }, [clientId]);

  const fields = useMemo(() => (client && client !== 'loading' ? copyFields(client.externalId, client.data, prefs.dateFormat) : []), [client, prefs.dateFormat]);
  const shown = fields.filter((f) => !query || f.label.toLowerCase().includes(query.toLowerCase()));
  const pinned = shown.filter((f) => prefs.pins.includes(f.key));

  if (!clientId) {
    return (
      <EmptyState icon={ClipboardIcon} title="No client selected">
        Choose a client to see their fields ready to copy.
      </EmptyState>
    );
  }
  if (client === 'loading') return <Spinner />;
  if (!client) return <Notice tone="error">That client could not be loaded.</Notice>;

  async function copy(text: string, id: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      setError('Copy failed. Click inside the page and try again.');
    }
  }

  function togglePin(key: string) {
    setPrefs({ ...prefs, pins: prefs.pins.includes(key) ? prefs.pins.filter((k) => k !== key) : [...prefs.pins, key] });
  }

  const card = (f: CopyField) => {
    const isRevealed = !f.secret || revealed.has(f.key);
    const id = `${client.id}:${f.key}`;
    return (
      <li key={f.key} className="flex items-center gap-2 rounded-control border border-line bg-surface px-3 py-2">
        <input
          type="checkbox"
          className="size-4 shrink-0"
          aria-label={`Include ${f.label} in bulk copy`}
          checked={bulk.has(f.key)}
          onChange={() => {
            const next = new Set(bulk);
            if (next.has(f.key)) next.delete(f.key);
            else next.add(f.key);
            setBulk(next);
          }}
        />
        <div className="min-w-0 flex-1">
          <p className="text-meta text-muted">{f.label}</p>
          <p className={cx('truncate', f.secret && !isRevealed && 'font-mono tracking-wider')} title={isRevealed ? f.value : undefined}>
            {isRevealed ? f.value : maskValue(f.value)}
          </p>
        </div>
        {f.secret && (
          <button
            type="button"
            className="cursor-pointer rounded p-2 text-muted hover:bg-surface-2 hover:text-ink"
            aria-label={isRevealed ? `Hide ${f.label}` : `Reveal ${f.label}`}
            onClick={() => {
              const next = new Set(revealed);
              if (next.has(f.key)) next.delete(f.key);
              else next.add(f.key);
              setRevealed(next);
            }}
          >
            {isRevealed ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        )}
        <button type="button" className="cursor-pointer rounded p-2 text-muted hover:bg-surface-2 hover:text-ink" aria-label={prefs.pins.includes(f.key) ? `Unpin ${f.label}` : `Pin ${f.label}`} onClick={() => togglePin(f.key)}>
          {prefs.pins.includes(f.key) ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={() => void copy(f.value, id)}
          aria-label={`Copy ${f.label}`}
          className={cx('flex min-h-10 cursor-pointer items-center gap-1 rounded-control border px-3 text-meta font-medium', copied === id ? 'border-success text-success' : 'border-line hover:bg-surface-2')}
        >
          {copied === id ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          {copied === id ? 'Copied' : 'Copy'}
        </button>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2 rounded-control bg-primary-soft px-3 py-2">
        <span>
          <span className="font-semibold">{client.data.displayName}</span> <span className="text-meta text-muted">· {client.externalId}</span>
        </span>
      </div>
      <div className={cx('flex gap-2', compact ? 'flex-col' : 'flex-wrap items-end')}>
        <label className="relative min-w-48 flex-1">
          <span className="sr-only">Search fields</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search fields…" className="min-h-10 w-full rounded-control border border-line bg-surface pr-3 pl-9" />
        </label>
        <label className="flex items-center gap-2 text-meta">
          Dates
          <select value={prefs.dateFormat} onChange={(e) => setPrefs({ ...prefs, dateFormat: e.target.value as DateFormat })} className="min-h-10 rounded-control border border-line bg-surface px-2">
            {DATE_FORMATS.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {pinned.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-meta font-semibold tracking-wider text-muted uppercase">Pinned</h3>
          <ul className="flex flex-col gap-2">{pinned.map(card)}</ul>
        </section>
      )}
      {FIELD_GROUPS.map((g) => {
        const items = shown.filter((f) => f.group === g && !prefs.pins.includes(f.key));
        if (!items.length) return null;
        return (
          <section key={g} className="flex flex-col gap-2">
            <h3 className="text-meta font-semibold tracking-wider text-muted uppercase">{g}</h3>
            <ul className="flex flex-col gap-2">{items.map(card)}</ul>
          </section>
        );
      })}
      {shown.length === 0 && <p className="text-muted">No fields match.</p>}
      <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-line bg-bg py-2">
        <span className="text-meta text-muted">{bulk.size ? `${bulk.size} selected` : 'Tick fields to copy several at once'}</span>
        <Button
          disabled={!bulk.size}
          onClick={() =>
            void copy(
              fields
                .filter((f) => bulk.has(f.key))
                .map((f) => `${f.label}: ${f.value}`)
                .join('\n'),
              `${client.id}:bulk`,
            )
          }
        >
          {copied === `${client.id}:bulk` ? 'Copied' : 'Copy selected'}
        </Button>
      </div>
      <p className="text-meta text-muted">Values are copied only when you click. ARGES never reads your clipboard and cannot clear it afterwards.</p>
    </div>
  );
}
