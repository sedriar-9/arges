// GET: settings + what the Connect page needs.   POST: save settings.
// POST { reclassify: true, after } re-checks stored mail against the current
// keywords in batches (the dashboard calls it until done).
import { handle, allow, body, int, str, HttpError } from "../lib/http.js";
import { q, getKv, setKv, getSettings } from "../lib/db.js";
import { requireAuth } from "../lib/auth.js";
import { classifyMail, rulesFrom, normaliseCountry } from "../lib/mail.js";

export default handle(async req => {
  allow(req, "GET", "POST");
  requireAuth(req);

  if (req.method === "GET") {
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    const proto = String(req.headers["x-forwarded-proto"] || (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https")).split(",")[0];
    return {
      settings: await getSettings(),
      ingestToken: await getKv("ingestToken"),
      serverUrl: `${proto}://${host}`,
    };
  }

  const b = body(req);
  if (b.reclassify) return reclassify(String(b.after || ""));

  const cur = await getSettings();
  const next = { ...cur };
  if (b.keepDays != null) next.keepDays = int(b.keepDays, cur.keepDays, 1, 90);
  if (Array.isArray(b.trustedDomains)) {
    next.trustedDomains = b.trustedDomains.map(d => str(d, 200).trim().toLowerCase().replace(/^@/, "")).filter(Boolean).slice(0, 500);
  }
  if (Array.isArray(b.customRules)) {
    next.customRules = b.customRules.slice(0, 500).filter(r => r && r.phrase).map(r => ({
      phrase: str(r.phrase, 120).trim().toLowerCase(),
      weight: int(r.weight, 5, 1, 10),
      reason: str(r.reason || r.phrase, 80).trim(),
      country: r.country ? normaliseCountry(r.country) : null,
    }));
  }
  if (typeof b.templateUrl === "string") {
    const id = (b.templateUrl.match(/\/spreadsheets\/d\/([\w-]{20,})/) || [])[1];
    if (b.templateUrl && !id) throw new HttpError(400, "Paste the Google Sheets link of your connector sheet.");
    next.templateUrl = id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : "";
  }
  await setKv("settings", next);
  return { settings: next };
});

async function reclassify(after) {
  const settings = await getSettings();
  const rules = rulesFrom(settings);
  const rows = await q(
    "SELECT id, subject, snippet, body, from_email, spam FROM mail WHERE id > $1 ORDER BY id LIMIT 300",
    [after]
  );
  const now = Date.now();
  for (const r of rows) {
    const c = classifyMail(r, rules, settings);
    await q(
      `UPDATE mail SET priority = $2, reasons = $3, country = $4, finance = $5, flagged = $6,
              seq = nextval('mail_seq'), changed = $7 WHERE id = $1`,
      [r.id, c.priority, JSON.stringify(c.reasons), c.country, c.finance, c.flagged, now]
    );
  }
  return { done: rows.length < 300, after: rows.length ? rows[rows.length - 1].id : after, checked: rows.length };
}
