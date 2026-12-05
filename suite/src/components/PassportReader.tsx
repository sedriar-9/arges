import { FileScan, ScanText, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getRepos, type Client } from '../repositories/repos';
import { getDocuments, type DocumentItem } from '../modules/docready/documents';
import { getExtracted } from '../modules/ocr/extracted';
import { OcrCancelled, hasMrz, readPassportFile, toExtraction, type ExtractStatus, type ExtractedValue } from '../modules/ocr/passport';
import { rawValue } from '../modules/fill/match';
import { Badge, Button, Notice, cx } from './ui';

const STATUS: Record<ExtractStatus, { tone: 'success' | 'info' | 'warning' | 'neutral'; label: string }> = {
  verified: { tone: 'success', label: 'Check digit OK' },
  read: { tone: 'info', label: 'Read' },
  review: { tone: 'warning', label: 'Check this' },
  missing: { tone: 'neutral', label: 'Not found' },
};

interface Row extends ExtractedValue {
  edited: string;
  save: boolean;
  current: string;
}

/**
 * Reads a passport on this computer and lets a person review every value
 * before anything is saved (spec §4.5). Values that need review are never
 * pre-ticked. Parent keys it by client ID.
 */
export function PassportReader({ clientId, fromDocument }: { clientId: string; fromDocument?: DocumentItem | null }) {
  const [client, setClient] = useState<Client | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [docId, setDocId] = useState<string | null>(fromDocument?.id ?? null);
  const [keepScan, setKeepScan] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [passportDocs, setPassportDocs] = useState<DocumentItem[]>([]);

  useEffect(() => {
    void getRepos().getClient(clientId).then(setClient, () => setClient(null));
    void getDocuments()
      .list(clientId)
      .then((d) => setPassportDocs(d.filter((x) => x.category === 'passport' || x.category === 'unsorted')))
      .catch(() => setPassportDocs([]));
    return () => abort.current?.abort();
  }, [clientId]);

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const toSave = useMemo(() => (rows ?? []).filter((r) => r.save && r.edited.trim()), [rows]);

  async function fileFromDocument(id: string): Promise<{ file: File; doc: DocumentItem }> {
    const doc = await getDocuments().get(id);
    const bytes = await getDocuments().bytes(id);
    return { file: new File([bytes], doc.meta.name, { type: doc.meta.mime }), doc };
  }

  async function read() {
    if (!client) return;
    setError(null);
    setSaved(null);
    setRows(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setStatus('Starting the reader…');
    try {
      let source = file;
      let documentId = docId;
      let documentName = file?.name ?? '';
      if (!source && docId) {
        const r = await fileFromDocument(docId);
        source = r.file;
        documentName = r.doc.meta.name;
      }
      if (!source) throw new Error('Choose a passport image or PDF first.');
      const result = await readPassportFile(source, { signal: ctrl.signal, onStatus: setStatus, onProgress: (p) => setStatus(`Reading… ${Math.round(p * 100)}%`) });
      if (!hasMrz(result)) {
        setError('No passport code lines (the two lines of <<< at the bottom of the photo page) were found. Try a sharper, straight scan of the photo page, or enter the details by hand.');
        return;
      }
      const values = toExtraction(result);
      // Keep the scan with the client when asked, and remember what it says for DocMatch.
      if (file && keepScan) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const add = await getDocuments().addFiles(client.id, [{ name: file.name, bytes }]);
        const doc = add.added[0];
        if (doc) {
          await getDocuments().update(doc.id, { category: 'passport' });
          documentId = doc.id;
          setDocId(doc.id);
        } else if (add.rejected[0]) setError(`The scan was read but not saved: ${add.rejected[0].message}`);
      }
      if (documentId) await getExtracted().record(client.id, documentId, documentName, values);
      setRows(
        values.map((v) => {
          const current = rawValue(v.target, client.data, client.externalId).trim();
          const differs = v.value && v.value !== current;
          return { ...v, edited: v.value, current, save: !!differs && (v.status === 'verified' || v.status === 'read') };
        }),
      );
    } catch (e) {
      if (e instanceof OcrCancelled) setError('Reading was cancelled.');
      else setError(e instanceof Error ? e.message : 'The passport could not be read.');
    } finally {
      setStatus(null);
      abort.current = null;
    }
  }

  async function save() {
    if (!client || !rows) return;
    const chosen: ExtractedValue[] = toSave.map((r) => ({ ...r, value: r.edited.trim() }));
    const badDate = chosen.find((c) => c.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(c.value));
    if (badDate) return setError(`${badDate.label}: write the date as YYYY-MM-DD.`);
    try {
      const updated = await getExtracted().applyToProfile(client, chosen, docId ?? undefined);
      setClient(updated);
      setSaved(`Saved ${chosen.length} field${chosen.length === 1 ? '' : 's'} to ${updated.data.displayName}'s profile. The values as read are kept as originals.`);
      setRows(rows.map((r) => ({ ...r, current: r.save ? r.edited.trim() : r.current, save: false })));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  }

  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex cursor-pointer items-center gap-2 rounded-control border border-dashed border-line px-4 py-3 hover:bg-surface-2">
          <Upload className="size-4" aria-hidden />
          <span>{file ? file.name : 'Choose passport image or PDF'}</span>
          <input
            type="file"
            accept="image/jpeg,image/png,application/pdf"
            className="sr-only"
            aria-label="Passport file"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setDocId(null);
              setRows(null);
            }}
          />
        </label>
        {passportDocs.length > 0 && (
          <label className="flex flex-col gap-1 text-meta">
            or a saved document
            <select
              className="min-h-10 rounded-control border border-line bg-surface px-2 text-body"
              value={file ? '' : (docId ?? '')}
              onChange={(e) => {
                setDocId(e.target.value || null);
                setFile(null);
                setRows(null);
              }}
            >
              <option value="">Choose…</option>
              {passportDocs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.meta.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {file && (
        <label className="flex items-center gap-2 text-meta">
          <input type="checkbox" className="size-4" checked={keepScan} onChange={(e) => setKeepScan(e.target.checked)} /> Also keep this scan in the client’s documents (encrypted)
        </label>
      )}
      {preview && <img src={preview} alt="Passport scan preview" className="max-h-64 self-start rounded-control border border-line object-contain" />}

      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void read()} busy={!!status} disabled={!client || (!file && !docId)}>
          <ScanText className="size-4" aria-hidden /> Read passport
        </Button>
        {status && (
          <Button variant="ghost" onClick={() => abort.current?.abort()}>
            <X className="size-4" aria-hidden /> Cancel
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className="text-meta text-muted">
          {status} Everything runs on this computer.
        </p>
      )}
      {error && <Notice tone="warning">{error}</Notice>}
      {saved && <Notice tone="success">{saved}</Notice>}

      {rows && (
        <>
          <Notice tone="info" title="Check before saving">
            Values with “Check digit OK” were confirmed by the passport’s own check digits. Anything marked “Check this” is not ticked: compare it with the
            passport, correct it if needed, then tick it to save.
          </Notice>
          <table className="w-full text-left" aria-label="Values read from the passport">
            <thead className="border-b border-line text-meta text-muted">
              <tr>
                <th className="py-2 pr-2 font-medium">Save</th>
                <th className="py-2 pr-2 font-medium">Field</th>
                <th className="py-2 pr-2 font-medium">Read from passport</th>
                <th className="py-2 pr-2 font-medium">In profile now</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.target} className={cx('border-b border-line align-top last:border-0', r.status === 'review' && 'bg-warning-soft/40')} data-field={r.target}>
                  <td className="py-2 pr-2">
                    <input type="checkbox" className="size-4" checked={r.save} disabled={!r.edited.trim()} onChange={(e) => update(i, { save: e.target.checked })} aria-label={`Save ${r.label}`} />
                  </td>
                  <td className="py-2 pr-2 font-medium">{r.label}</td>
                  <td className="py-2 pr-2">
                    <input
                      className="min-h-9 w-full rounded-control border border-line bg-surface px-2 font-mono text-body"
                      value={r.edited}
                      aria-label={`${r.label} as read`}
                      placeholder={r.kind === 'date' ? 'YYYY-MM-DD' : ''}
                      onChange={(e) => update(i, { edited: e.target.value })}
                    />
                    {r.raw && r.raw !== r.edited && <p className="mt-0.5 text-meta text-muted">As read: {r.raw}</p>}
                  </td>
                  <td className="py-2 pr-2 text-muted">{r.current || '—'}</td>
                  <td className="py-2">
                    <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                    {r.reason && <p className="mt-1 max-w-xs text-meta text-muted">{r.reason}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center gap-3">
            <Button variant="primary" disabled={!toSave.length} onClick={() => void save()}>
              <FileScan className="size-4" aria-hidden /> Save {toSave.length} field{toSave.length === 1 ? '' : 's'} to profile
            </Button>
            <span className="text-meta text-muted">Dates are saved as YYYY-MM-DD.</span>
          </div>
        </>
      )}
    </div>
  );
}
