/**
 * DeskFlow link rules (spec §4.7). Only http(s) links are saved. Before a link
 * is stored, anything that looks like a credential is removed: user:password
 * in the address, query parameters whose names look like tokens, session ids
 * or signatures, and fragments carrying tokens (OAuth implicit flow). Keeping
 * such a part needs an explicit, reviewed exception per link.
 */

export type LinkCategory = 'portal' | 'institution' | 'mail' | 'reference' | 'other';
export const LINK_CATEGORIES: { id: LinkCategory; label: string }[] = [
  { id: 'portal', label: 'Portal' },
  { id: 'institution', label: 'Institution' },
  { id: 'mail', label: 'Mail' },
  { id: 'reference', label: 'Reference' },
  { id: 'other', label: 'Other' },
];

export interface SavedLink {
  id: string;
  url: string;
  title: string;
  category: LinkCategory;
  /** True when the user reviewed and chose to keep parts that look like tokens. */
  keepsSensitive?: boolean;
}

/** Parameter names that commonly carry secrets or one-time state. Matched case-insensitively against the whole name. */
const SENSITIVE_PARAM =
  /^(?:.*[_-])?(?:token|access[_-]?token|id[_-]?token|refresh[_-]?token|auth|authorization|code|otp|password|passwd|pwd|pass|secret|key|apikey|api[_-]?key|sig|signature|hmac|session|sessionid|sid|jsessionid|phpsessid|aspsessionid|ticket|nonce|state|saml(?:request|response)|jwt|bearer|credential|x-amz-[a-z-]+|x-goog-[a-z-]+|expires)(?:[_-].*)?$/i;

const SENSITIVE_FRAGMENT = /(?:^|[&#])(?:access_token|id_token|token|code|state)=/i;

/** Long opaque path segments that look like magic-link tokens (e.g. /reset/eyJhbGciOi…). */
const TOKEN_SEGMENT = /^(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*|[A-Za-z0-9_-]{48,})$/;

export interface CleanResult {
  /** Safe URL to store. */
  url: string;
  /** Human-readable list of what was removed; empty when nothing was. */
  removed: string[];
  /** Whether the path itself looks like it contains a one-time token (kept, but flagged for review). */
  suspiciousPath: boolean;
}

export class InvalidLink extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLink';
  }
}

export function parseHttpUrl(raw: string): URL {
  const s = raw.trim();
  if (!s) throw new InvalidLink('Enter a web address.');
  if (s.length > 4096) throw new InvalidLink('That address is too long.');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new InvalidLink('That is not a valid web address.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new InvalidLink('Only http and https addresses can be saved.');
  if (!u.hostname) throw new InvalidLink('That address has no site name.');
  return u;
}

export function isSensitiveParam(name: string): boolean {
  return SENSITIVE_PARAM.test(name);
}

/** Removes credential-like parts of a link. Throws InvalidLink for anything that is not http(s). */
export function cleanLink(raw: string): CleanResult {
  const u = parseHttpUrl(raw);
  const removed: string[] = [];
  if (u.username || u.password) {
    u.username = '';
    u.password = '';
    removed.push('sign-in name or password in the address');
  }
  const names = Array.from(new Set(Array.from(u.searchParams.keys())));
  for (const n of names) {
    if (isSensitiveParam(n)) {
      u.searchParams.delete(n);
      removed.push(`“${n}” parameter`);
    }
  }
  if (u.hash && SENSITIVE_FRAGMENT.test(u.hash)) {
    u.hash = '';
    removed.push('token after #');
  }
  // URLSearchParams re-encodes; keep "?" off when nothing is left.
  if (!Array.from(u.searchParams.keys()).length) u.search = '';
  const suspiciousPath = u.pathname.split('/').some((seg) => TOKEN_SEGMENT.test(seg));
  return { url: u.toString(), removed, suspiciousPath };
}

/** Title shown for a link: the page title if there is one, else the host and path. */
export function displayTitle(title: string | undefined, url: string): string {
  const t = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (t) return t;
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url;
  }
}

/** Suggests a category from the address. The user can always change it. */
export function guessCategory(url: string, portalOrigins: string[] = []): LinkCategory {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'other';
  }
  if (portalOrigins.includes(u.origin)) return 'portal';
  const h = u.hostname.toLowerCase();
  if (/^(mail\.google\.com|outlook\.(office|live)\.com|outlook\.office365\.com|mail\.yahoo\.com|web\.whatsapp\.com)$/.test(h)) return 'mail';
  if (/(apply|portal|application|admission|visa|immi|vfs|tlscontact|ukvi|ircc)/.test(h + u.pathname.toLowerCase())) return 'portal';
  if (/\.(edu|ac\.[a-z]{2}|edu\.[a-z]{2})$/.test(h) || /university|college|school/.test(h)) return 'institution';
  return 'reference';
}

/** Opening this many links or more asks for confirmation first. */
export const LARGE_BATCH = 8;
/** Hard cap on links in one workspace. */
export const MAX_LINKS = 60;
