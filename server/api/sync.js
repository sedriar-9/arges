// The extension asks for everything that changed since its cursor.
// GET ?cursor=<seq>&limit=<n>  →  { items, cursor, more, accounts, settings }
import { handle, allow, int } from "../lib/http.js";
import { q, getSettings } from "../lib/db.js";
import { requireAuth } from "../lib/auth.js";
import { DAY } from "../lib/mail.js";

// Rows changed in the last few seconds are held back until the next sync, so a
// write that is still committing can't be skipped by the cursor.
const SETTLE_MS = 3000;

export default handle(async req => {
  allow(req, "GET");
  requireAuth(req);
  const cursor = int(req.query.cursor, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = int(req.query.limit, 400, 1, 1000);
  const now = Date.now();
  const settings = await getSettings();

  const rows = await q(
    `SELECT m.id, m.account, m.msg_id, m.thread_id, m.ts, m.from_name, m.from_email, m.subject, m.snippet,
            m.spam, m.priority, m.reasons, m.country, m.finance, m.flagged, m.read, m.handled, m.seq,
            (m.body <> '') AS has_body
       FROM mail m JOIN accounts a ON a.email = m.account
      WHERE a.enabled AND m.seq > $1 AND m.ts >= $2 AND m.changed < $3
      ORDER BY m.seq
      LIMIT $4`,
    [cursor, now - settings.keepDays * DAY, now - SETTLE_MS, limit]
  );
  const accounts = await q(
    "SELECT email, name, auto_name, country, enabled, last_sync, mail_count FROM accounts ORDER BY email"
  );

  return {
    items: rows.map(r => ({ ...r, ts: Number(r.ts), seq: Number(r.seq) })),
    cursor: rows.length ? Number(rows[rows.length - 1].seq) : cursor,
    more: rows.length === limit,
    accounts: accounts.map(a => ({ ...a, last_sync: a.last_sync ? Number(a.last_sync) : null })),
    settings: { keepDays: settings.keepDays },
    now,
  };
});
