/**
 * ProcessBook export and import (spec §4.6). A guide exports as a ZIP with
 * sop.json (for import), sop.md, a self-contained sop.html (images inlined)
 * and images/step-NN.png. Images in the export are the redacted copies; the
 * original captures never existed in storage.
 *
 * Import treats the file as untrusted: the JSON is validated against a
 * schema, strings are length-limited, links are re-cleaned and must be
 * http(s), and images must really be PNG or JPEG.
 */
import JSZip from 'jszip';
import { z } from 'zod';
import { toBase64 } from '../../lib/encoding';
import { cleanLink } from '../deskflow/links';
import { isJpeg, isPng, MAX_IMAGE_BYTES, MAX_STEPS, type Sop, type SopBody, type StepKind } from './sops';

export const EXPORT_FORMAT = 'arges-sop';
export const EXPORT_VERSION = 1;

const StepSchema = z.object({
  kind: z.enum(['navigate', 'click', 'input', 'choose', 'manual']).catch('manual'),
  title: z.string().max(300),
  instruction: z.string().max(5000).default(''),
  url: z.string().max(2048).default(''),
  selectorHint: z.string().max(200).default(''),
  timestamp: z.string().max(40).default(''),
  notes: z.string().max(5000).default(''),
  image: z.string().max(100).optional(),
});

const FileSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  formatVersion: z.literal(EXPORT_VERSION),
  title: z.string().max(200),
  version: z.number().int().min(1).max(100_000),
  tags: z.array(z.string().max(40)).max(20).default([]),
  ownerLabel: z.string().max(100).default(''),
  description: z.string().max(5000).default(''),
  steps: z.array(StepSchema).max(MAX_STEPS),
});
export type SopFile = z.infer<typeof FileSchema>;

const imageName = (i: number, bytes: Uint8Array) => `images/step-${String(i + 1).padStart(2, '0')}.${isJpeg(bytes) ? 'jpg' : 'png'}`;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function mdEscape(s: string): string {
  return s.replace(/([\\`*_[\]<>#|])/g, '\\$1');
}

export function toMarkdown(sop: Sop, images: Map<string, string>): string {
  const out = [`# ${mdEscape(sop.title)}`, '', `Version ${sop.version}${sop.ownerLabel ? ` · ${mdEscape(sop.ownerLabel)}` : ''}${sop.tags.length ? ` · ${sop.tags.map(mdEscape).join(', ')}` : ''}`, ''];
  if (sop.description) out.push(mdEscape(sop.description), '');
  sop.steps.forEach((s, i) => {
    out.push(`## ${i + 1}. ${mdEscape(s.title)}`, '');
    if (s.instruction) out.push(mdEscape(s.instruction), '');
    if (s.url) out.push(`Page: <${s.url.replace(/[<>\s]/g, '')}>`, '');
    if (s.imageId && images.get(s.imageId)) out.push(`![Step ${i + 1}](${images.get(s.imageId)})`, '');
    if (s.notes) out.push(`> ${mdEscape(s.notes).replace(/\n/g, '\n> ')}`, '');
  });
  out.push('---', 'Made with ARGES ProcessBook. Screenshots were redacted before they were saved.');
  return out.join('\n');
}

/** A standalone page: no scripts, inline CSS, images as data: URIs. Every text value is escaped. */
export function toHtml(sop: Sop, images: Map<string, Uint8Array>): string {
  const step = (s: Sop['steps'][number], i: number) => {
    const img = s.imageId ? images.get(s.imageId) : undefined;
    const src = img ? `data:${isJpeg(img) ? 'image/jpeg' : 'image/png'};base64,${toBase64(img)}` : '';
    return `<section class="step"><h2>${i + 1}. ${escapeHtml(s.title)}</h2>${s.instruction ? `<p>${escapeHtml(s.instruction).replace(/\n/g, '<br>')}</p>` : ''}${
      s.url && /^https?:\/\//.test(s.url) ? `<p class="meta">Page: ${escapeHtml(s.url)}</p>` : ''
    }${src ? `<img alt="Screenshot for step ${i + 1}" src="${src}">` : ''}${s.notes ? `<p class="note">${escapeHtml(s.notes).replace(/\n/g, '<br>')}</p>` : ''}</section>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(sop.title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#152238;max-width:860px;margin:32px auto;padding:0 16px}h1{font-size:26px}h2{font-size:18px;margin:0 0 6px}.meta{color:#64748B;font-size:13px;word-break:break-all}.step{border:1px solid #E2E8F0;border-radius:10px;padding:16px;margin:16px 0;break-inside:avoid}img{max-width:100%;border:1px solid #E2E8F0;border-radius:6px}.note{background:#F6F8FB;border-left:3px solid #2457E6;padding:8px 12px}@media print{body{margin:0}}</style>
</head><body>
<h1>${escapeHtml(sop.title)}</h1>
<p class="meta">Version ${sop.version}${sop.ownerLabel ? ` · ${escapeHtml(sop.ownerLabel)}` : ''}${sop.tags.length ? ` · ${sop.tags.map(escapeHtml).join(', ')}` : ''}</p>
${sop.description ? `<p>${escapeHtml(sop.description).replace(/\n/g, '<br>')}</p>` : ''}
${sop.steps.map(step).join('\n')}
<p class="meta">Made with ARGES ProcessBook. Screenshots were redacted before they were saved.</p>
</body></html>`;
}

export function toFile(sop: Sop, imageNames: Map<string, string>): SopFile {
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_VERSION,
    title: sop.title,
    version: sop.version,
    tags: sop.tags,
    ownerLabel: sop.ownerLabel,
    description: sop.description,
    steps: sop.steps.map((s) => ({
      kind: s.kind,
      title: s.title,
      instruction: s.instruction,
      url: s.url,
      selectorHint: s.selectorHint,
      timestamp: s.timestamp,
      notes: s.notes,
      ...(s.imageId && imageNames.get(s.imageId) ? { image: imageNames.get(s.imageId) } : {}),
    })),
  };
}

export async function buildSopZip(sop: Sop, loadImage: (id: string) => Promise<Uint8Array<ArrayBuffer>>): Promise<Uint8Array> {
  const zip = new JSZip();
  const bytes = new Map<string, Uint8Array>();
  const names = new Map<string, string>();
  for (const [i, s] of sop.steps.entries()) {
    if (!s.imageId) continue;
    const b = await loadImage(s.imageId);
    bytes.set(s.imageId, b);
    names.set(s.imageId, imageName(i, b));
    zip.file(imageName(i, b), b);
  }
  zip.file('sop.json', JSON.stringify(toFile(sop, names), null, 2));
  zip.file('sop.md', toMarkdown(sop, names));
  zip.file('sop.html', toHtml(sop, bytes));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export interface ImportedSop {
  body: SopBody & { version: number };
  /** Step index -> image bytes. */
  images: Map<number, Uint8Array<ArrayBuffer>>;
  warnings: string[];
}

const MAX_ZIP_BYTES = 100 * 1024 * 1024;

export async function readSopFile(bytes: Uint8Array): Promise<ImportedSop> {
  if (bytes.length > MAX_ZIP_BYTES) throw new Error('That file is too large to import.');
  let json: unknown;
  let zip: JSZip | null = null;
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  try {
    if (isZip) {
      zip = await JSZip.loadAsync(bytes);
      const f = zip.file('sop.json');
      if (!f) throw new Error('missing');
      json = JSON.parse(await f.async('string'));
    } else {
      json = JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch {
    throw new Error('This is not an ARGES guide export (sop.json was not found or is damaged).');
  }
  const parsed = FileSchema.safeParse(json);
  if (!parsed.success) throw new Error('This guide file is not valid or comes from a newer version of ARGES.');
  const f = parsed.data;
  const warnings: string[] = [];
  const images = new Map<number, Uint8Array<ArrayBuffer>>();
  const steps = [] as SopBody['steps'];
  for (const [i, s] of f.steps.entries()) {
    let url = '';
    if (s.url) {
      try {
        url = cleanLink(s.url).url;
      } catch {
        warnings.push(`Step ${i + 1}: the page address was not a web address and was dropped.`);
      }
    }
    if (s.image && zip) {
      const entry = /^images\/[\w.-]+$/.test(s.image) ? zip.file(s.image) : null;
      const b = entry ? new Uint8Array(await entry.async('uint8array')) : null;
      if (b && b.length <= MAX_IMAGE_BYTES && (isPng(b) || isJpeg(b))) images.set(i, b);
      else warnings.push(`Step ${i + 1}: the screenshot was missing or not a PNG/JPEG image and was skipped.`);
    }
    steps.push({ id: '', kind: s.kind as StepKind, title: s.title, instruction: s.instruction, url, selectorHint: s.selectorHint, timestamp: s.timestamp, notes: s.notes });
  }
  return { body: { title: f.title, tags: f.tags, ownerLabel: f.ownerLabel, description: f.description, steps, version: f.version }, images, warnings };
}
