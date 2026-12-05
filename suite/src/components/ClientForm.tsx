import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { CANONICAL_FIELDS, ClientDataSchema, type ClientData, type CustomField } from '../schemas/records';
import { Button, Notice, TextArea, TextField } from './ui';

/** Create or edit a client's details. Dates use native date inputs (ISO values). */
export function ClientForm({
  initial,
  initialExternalId,
  showExternalId,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ClientData;
  initialExternalId?: string;
  showExternalId: boolean;
  submitLabel: string;
  onSubmit: (externalId: string, data: ClientData) => Promise<void>;
  onCancel?: () => void;
}) {
  const [externalId, setExternalId] = useState(initialExternalId ?? '');
  const [values, setValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = { displayName: initial?.displayName ?? '', notes: initial?.notes ?? '' };
    for (const f of CANONICAL_FIELDS) v[f.key] = initial?.[f.key] ?? '';
    return v;
  });
  const [custom, setCustom] = useState<CustomField[]>(initial?.custom ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: string, v: string) => setValues((s) => ({ ...s, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const draft: Record<string, unknown> = { ...(initial ?? {}) };
    for (const [k, v] of Object.entries(values)) {
      const t = v.trim();
      if (t) draft[k] = t;
      else delete draft[k];
    }
    if (!draft.displayName) draft.displayName = values.fullName?.trim() || [values.givenName, values.familyName].map((s) => s?.trim()).filter(Boolean).join(' ');
    const cleanCustom = custom.filter((c) => c.label.trim()).map((c) => ({ ...c, key: c.key || `custom.${c.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}` }));
    if (cleanCustom.length) draft.custom = cleanCustom;
    else delete draft.custom;
    const parsed = ClientDataSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.path[0] === 'displayName' ? 'Enter a name.' : 'Some values are not valid. Check dates and lengths.');
      return;
    }
    if (showExternalId && !externalId.trim()) {
      setError('Enter a client ID.');
      return;
    }
    setBusy(true);
    try {
      await onSubmit(externalId.trim(), parsed.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        {showExternalId && <TextField label="Client ID" value={externalId} onChange={(e) => setExternalId(e.target.value)} hint="Your agency's reference, e.g. ST-0021" required />}
        <TextField label="Display name" value={values.displayName} onChange={(e) => set('displayName', e.target.value)} hint="Shown in lists. Leave empty to use the full name." />
        {CANONICAL_FIELDS.map((f) => (
          <TextField
            key={f.key}
            label={f.label}
            type={f.kind === 'date' ? 'date' : f.key === 'email' ? 'email' : 'text'}
            value={values[f.key] ?? ''}
            onChange={(e) => set(f.key, e.target.value)}
            autoComplete="off"
          />
        ))}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium">Custom fields</legend>
        {custom.map((c, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <TextField label="Field name" value={c.label} onChange={(e) => setCustom(custom.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} className="flex-1" />
            <label className="flex flex-col gap-1">
              <span className="font-medium">Type</span>
              <select value={c.type} onChange={(e) => setCustom(custom.map((x, j) => (j === i ? { ...x, type: e.target.value as CustomField['type'] } : x)))} className="min-h-10 rounded-control border border-line bg-surface px-2">
                <option value="text">Text</option>
                <option value="date">Date</option>
                <option value="number">Number</option>
              </select>
            </label>
            <TextField label="Value" type={c.type === 'date' ? 'date' : c.type === 'number' ? 'number' : 'text'} value={c.value} onChange={(e) => setCustom(custom.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} className="flex-1" />
            <Button variant="ghost" aria-label="Remove field" onClick={() => setCustom(custom.filter((_, j) => j !== i))}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ))}
        <div>
          <Button variant="ghost" onClick={() => setCustom([...custom, { key: '', label: '', type: 'text', value: '' }])}>
            <Plus className="size-4" aria-hidden /> Add custom field
          </Button>
        </div>
      </fieldset>
      <TextArea label="Notes" value={values.notes} onChange={(e) => set('notes', e.target.value)} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex justify-end gap-2">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" variant="primary" busy={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
