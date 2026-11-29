// GET ?id=<mail id>: the full text of one mail (loaded when you open it).
// POST { id, read?, handled? }: save your read / handled ticks.
import { handle, allow, body, str, HttpError } from "../lib/http.js";
import { q } from "../lib/db.js";
import { requireAuth } from "../lib/auth.js";

export default handle(async req => {
  allow(req, "GET", "POST");
  requireAuth(req);

  if (req.method === "GET") {
    const rows = await q("SELECT body, to_raw FROM mail WHERE id = $1", [str(req.query.id, 400)]);
    if (!rows.length) throw new HttpError(404, "This mail is no longer on the server.");
    return { body: rows[0].body, to: rows[0].to_raw };
  }

  const b = body(req);
  const sets = [];
  const params = [str(b.id, 400)];
  for (const k of ["read", "handled"]) {
    if (typeof b[k] === "boolean") { params.push(b[k]); sets.push(`${k} = $${params.length}`); }
  }
  if (!sets.length) throw new HttpError(400, "Nothing to change.");
  params.push(Date.now());
  const rows = await q(
    `UPDATE mail SET ${sets.join(", ")}, seq = nextval('mail_seq'), changed = $${params.length} WHERE id = $1 RETURNING id`,
    params
  );
  if (!rows.length) throw new HttpError(404, "This mail is no longer on the server.");
  return {};
});
