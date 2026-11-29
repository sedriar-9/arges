// Students. GET: list.  POST { action, ... }:
//   update  { email, name?, country?, enabled? }   rename, set country, turn on/off
//   remove  { email }                               delete the student and their mail
//   import  { students: [{ email, name, country }] } add or update many at once
import { handle, allow, body, str, isEmail, HttpError } from "../lib/http.js";
import { q } from "../lib/db.js";
import { requireAuth } from "../lib/auth.js";
import { normaliseCountry } from "../lib/mail.js";

export default handle(async req => {
  allow(req, "GET", "POST");
  requireAuth(req);
  if (req.method === "GET") return { accounts: await list() };

  const b = body(req);
  const now = Date.now();

  if (b.action === "update") {
    const email = String(b.email || "").toLowerCase();
    const [cur] = await q("SELECT enabled FROM accounts WHERE email = $1", [email]);
    if (!cur) throw new HttpError(404, "That student isn’t on the server.");
    const sets = [];
    const params = [email];
    if (typeof b.name === "string") { params.push(str(b.name, 80).trim()); sets.push(`name = $${params.length}`); }
    if (typeof b.country === "string") { params.push(b.country ? normaliseCountry(b.country) : ""); sets.push(`country = $${params.length}`); }
    if (typeof b.enabled === "boolean") { params.push(b.enabled); sets.push(`enabled = $${params.length}`); }
    if (!sets.length) throw new HttpError(400, "Nothing to change.");
    params.push(now);
    await q(`UPDATE accounts SET ${sets.join(", ")}, updated = $${params.length} WHERE email = $1`, params);
    // Turning a student back on: resend their mail to the extension.
    if (b.enabled === true && !cur.enabled) {
      await q("UPDATE mail SET seq = nextval('mail_seq'), changed = $2 WHERE account = $1", [email, now]);
    }
    return { accounts: await list() };
  }

  if (b.action === "remove") {
    await q("DELETE FROM accounts WHERE email = $1", [String(b.email || "").toLowerCase()]);
    return { accounts: await list() };
  }

  if (b.action === "import") {
    const students = (Array.isArray(b.students) ? b.students : []).slice(0, 2000);
    let added = 0;
    for (const s of students) {
      const email = String(s.email || "").trim().toLowerCase();
      if (!isEmail(email)) continue;
      const name = str(s.name, 80).trim();
      const country = s.country ? normaliseCountry(s.country) : "";
      await q(
        `INSERT INTO accounts (email, name, country, created, updated) VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (email) DO UPDATE SET
           name = CASE WHEN $2 <> '' THEN $2 ELSE accounts.name END,
           country = CASE WHEN $3 <> '' THEN $3 ELSE accounts.country END,
           updated = $4`,
        [email, name, country, now]
      );
      added++;
    }
    return { saved: added, accounts: await list() };
  }

  throw new HttpError(400, "Unknown action.");
});

async function list() {
  const rows = await q(
    `SELECT email, name, auto_name, country, enabled, last_sync, mail_count, created FROM accounts
      ORDER BY lower(COALESCE(NULLIF(name, ''), NULLIF(auto_name, ''), email))`
  );
  return rows.map(r => ({ ...r, last_sync: r.last_sync ? Number(r.last_sync) : null, created: Number(r.created) }));
}
