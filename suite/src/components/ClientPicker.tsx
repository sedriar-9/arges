import { Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { getRepos, type Client } from '../repositories/repos';
import { cx } from './ui';

export function matchesClient(c: Client, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const d = c.data;
  return [c.externalId, d.displayName, d.fullName, d.email, d.phone, d.passportNumber].some((v) => v?.toLowerCase().includes(needle));
}

/**
 * Searchable client selector (combobox). Searches decrypted records in memory
 * while the vault is unlocked; archived clients are left out.
 */
export function ClientPicker({
  value,
  onChange,
  label = 'Client',
  compact,
  hideLabel,
  placeholder = 'Search name or ID…',
}: {
  value: string | null;
  onChange: (clientId: string | null) => void;
  label?: string;
  compact?: boolean;
  hideLabel?: boolean;
  placeholder?: string;
}) {
  const [clients, setClients] = useState<Client[]>([]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open && clients.length) return;
    void getRepos()
      .listClients()
      .then((all) => setClients(all.filter((c) => c.status !== 'archived').sort((a, b) => a.data.displayName.localeCompare(b.data.displayName))))
      .catch(() => setClients([]));
  }, [value, open]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const selected = clients.find((c) => c.id === value);
  const results = useMemo(() => clients.filter((c) => matchesClient(c, query)).slice(0, 50), [clients, query]);

  function choose(c: Client | null) {
    onChange(c?.id ?? null);
    setQuery('');
    setOpen(false);
  }

  return (
    <div ref={wrap} className="relative flex flex-col gap-1">
      <label htmlFor={id} className={cx('font-medium', hideLabel && 'sr-only', compact ? 'text-meta text-muted' : 'text-body')}>
        {label}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          autoComplete="off"
          value={open ? query : selected ? `${selected.externalId} · ${selected.data.displayName}` : ''}
          placeholder={placeholder}
          onFocus={() => {
            setOpen(true);
            setActive(0);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && open && results[active]) {
              e.preventDefault();
              choose(results[active]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
          className="min-h-10 w-full rounded-control border border-line bg-surface pr-9 pl-9 text-body text-ink placeholder:text-muted"
        />
        {value && (
          <button type="button" aria-label="Clear client selection" onClick={() => choose(null)} className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted hover:text-ink">
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" className="absolute top-full z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-control border border-line bg-surface shadow-lg">
          {results.length === 0 ? (
            <li className="p-3 text-muted">{clients.length ? 'No matching clients.' : 'No clients yet.'}</li>
          ) : (
            results.map((c, i) => (
              <li
                key={c.id}
                role="option"
                aria-selected={c.id === value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(c)}
                onMouseEnter={() => setActive(i)}
                className={cx('flex cursor-pointer flex-col px-3 py-2', i === active && 'bg-primary-soft')}
              >
                <span className="font-medium">{c.data.displayName}</span>
                <span className="text-meta text-muted">{c.externalId}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
