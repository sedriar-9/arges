/** Scan → match glue shared by the side panel Fill and Check tabs. */
import type { Client } from '../../repositories/repos';
import type { FormObservation } from '../docmatch/rules';
import { buildPreview, pathPatternOf, type Drift, type FieldTemplate, type PreviewRow } from './match';
import { PageError, PageSession, activeTarget, hasSiteAccess } from './page';
import { findTemplate } from './templates';
import type { ScanResult } from './types';

export interface PageScan {
  session: PageSession;
  scan: ScanResult;
  template: FieldTemplate | null;
  rows: PreviewRow[];
  drift: Drift[];
  /** Whether the site is allowed permanently (not just for this visit). */
  siteAllowed: boolean;
  clientId: string;
  scannedAt: number;
}

export const PREVIEW_MAX_AGE_MS = 15 * 60 * 1000;

export async function scanForClient(client: Client): Promise<PageScan> {
  const t = await activeTarget();
  const session = new PageSession(t.tabId);
  const scan = await session.scan();
  if (!scan.origin) throw new PageError('UNSUPPORTED_PAGE', 'ARGES only works on web pages (http or https).');
  const template = await findTemplate(scan.origin, pathPatternOf(scan.path));
  const { rows, drift } = buildPreview(scan, client.data, client.externalId, template);
  return { session, scan, template, rows, drift, siteAllowed: await hasSiteAccess(scan.origin), clientId: client.id, scannedAt: Date.now() };
}

/** Throws when the preview no longer belongs to the page or client it was made for. */
export async function assertFresh(ps: PageScan, clientId: string | null): Promise<void> {
  if (clientId !== ps.clientId) throw new PageError('STALE', 'The client changed since the scan. Scan the page again.');
  if (Date.now() - ps.scannedAt > PREVIEW_MAX_AGE_MS) throw new PageError('STALE', 'This preview is more than 15 minutes old. Scan the page again.');
  const t = await activeTarget();
  if (t.tabId !== ps.session.tabId) throw new PageError('STALE', 'Another tab is active now. Go back to the scanned tab or scan this one.');
  if (t.url && t.url !== ps.scan.url) throw new PageError('STALE', 'The page changed since the scan. Scan it again.');
}

/** Reads the current form values for every matched field, for DocMatch. */
export async function observeForm(ps: PageScan): Promise<FormObservation[]> {
  const matched = ps.rows.filter((r) => r.target);
  const values = await ps.session.read(ps.scan, matched.map((r) => r.fid));
  return matched
    .filter((r) => r.fid in values)
    .map((r) => ({ target: r.target!, label: r.field.label, value: values[r.fid] ?? '', transform: r.transform ?? (r.field.kind === 'date' ? 'YYYY-MM-DD' : undefined) }));
}
