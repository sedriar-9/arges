// Small helpers shared by every API route (Vercel Node functions).
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function handle(fn) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.status(200).json({ ok: true, ...(out || {}) });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) {
        res.status(status).json({ ok: false, error: err instanceof HttpError ? err.message : "Something went wrong on the server. Check the Vercel logs." });
      }
    }
  };
}

export function allow(req, ...methods) {
  if (!methods.includes(req.method)) throw new HttpError(405, `Use ${methods.join(" or ")}.`);
}

export function body(req) {
  let b = req.body;
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch (_) { throw new HttpError(400, "The request body isn’t valid JSON."); }
  }
  return b && typeof b === "object" ? b : {};
}

export function str(v, max = 500) {
  return (v == null ? "" : String(v)).slice(0, max);
}

export function int(v, dflt, lo, hi) {
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

export const isEmail = s => typeof s === "string" && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s) && s.length <= 254;
