/**
 * Phase 7 permission audit. The committed release build (ready-to-load/, the
 * folder people load in Chrome) must ask for exactly the permissions that
 * docs/permissions/README.md documents, with no install-time host access, no
 * content scripts declared for every page, nothing exposed to web pages, and
 * a CSP that allows no remote or inline script. The bundle must not load
 * code from the network.
 */
import { describe, expect, it } from 'vitest';

const raw = (m: Record<string, unknown>) => m as Record<string, string>;
const manifest = JSON.parse(Object.values(raw(import.meta.glob('../../ready-to-load/manifest.json', { query: '?raw', import: 'default', eager: true })))[0]!);
const doc = Object.values(raw(import.meta.glob('../../docs/permissions/README.md', { query: '?raw', import: 'default', eager: true })))[0]!;
const bundle = raw(import.meta.glob('../../ready-to-load/**/*.{js,html}', { query: '?raw', import: 'default', eager: true }));

/** Permission names in the first column of the "Current" table. */
function documented(): { required: string[]; optional: string[]; optionalHosts: string[] } {
  const section = doc.slice(doc.indexOf('## Current'), doc.indexOf('\n## ', doc.indexOf('## Current') + 3) >>> 0 || undefined);
  const rows = section.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Permission') && !l.startsWith('|---'));
  const required: string[] = [];
  const optional: string[] = [];
  const optionalHosts: string[] = [];
  for (const r of rows) {
    const first = r.split('|')[1]!.trim();
    const names = [...first.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    if (first.startsWith('optional host')) optionalHosts.push(...names);
    else if (first.startsWith('optional')) optional.push(...names);
    else required.push(...names);
  }
  return { required, optional, optionalHosts };
}

describe('permission audit (release build)', () => {
  it('asks for exactly the documented permissions', () => {
    const d = documented();
    expect([...manifest.permissions].sort()).toEqual([...d.required].sort());
    expect([...(manifest.optional_permissions ?? [])].sort()).toEqual([...d.optional].sort());
    expect([...(manifest.optional_host_permissions ?? [])].sort()).toEqual([...d.optionalHosts].sort());
  });

  it('has no install-time host access, declared content scripts or web-exposed surface', () => {
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.permissions).not.toContain('<all_urls>');
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
  });

  it('allows only bundled scripts (no remote, inline or eval)', () => {
    const csp: string = manifest.content_security_policy.extension_pages;
    expect(csp).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
  });

  it('loads no code from the network', () => {
    const offenders: string[] = [];
    expect(Object.keys(bundle).length).toBeGreaterThan(5);
    for (const [f, text] of Object.entries(bundle)) {
      // <script src="http…">, import("http…"), importScripts("http…")
      if (/<script[^>]+src=["']https?:/i.test(text) || /\bimport\(\s*["']https?:/.test(text) || /importScripts\(\s*["']https?:/.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
