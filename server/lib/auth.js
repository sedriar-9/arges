// Password login. The password lives in the ADMIN_PASSWORD environment variable.
// A successful login returns a signed token, used as a cookie by the dashboard
// and as a Bearer token by the extension. Changing the password signs everyone out.
import crypto from "node:crypto";
import { HttpError } from "./http.js";

const COOKIE = "rb_session";
const MAX_AGE_DAYS = 365;

function secret() {
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw) throw new HttpError(500, "No password is set. In Vercel, add an environment variable named ADMIN_PASSWORD, then redeploy.");
  return crypto.createHash("sha256").update(`relaybot.v1|${process.env.SESSION_SECRET || ""}|${pw}`).digest();
}

const sign = payload => crypto.createHmac("sha256", secret()).update(payload).digest("base64url");

function safeEqual(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

export function checkPassword(pw) {
  const real = process.env.ADMIN_PASSWORD;
  secret(); // throws a helpful error when unset
  return typeof pw === "string" && pw.length > 0 && safeEqual(pw, real);
}

export function makeToken() {
  const payload = `v1.${Date.now()}`;
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const issued = Number(parts[1]);
  if (!issued || Date.now() - issued > MAX_AGE_DAYS * 86400_000) return false;
  return safeEqual(parts[2], sign(`v1.${parts[1]}`));
}

function tokenFrom(req) {
  const h = req.headers.authorization || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const m = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

export function requireAuth(req) {
  if (!verifyToken(tokenFrom(req))) throw new HttpError(401, "Please sign in again.");
}

export function isAuthed(req) {
  try { return verifyToken(tokenFrom(req)); } catch (_) { return false; }
}

export function sessionCookie(token, req) {
  const secure = !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  const base = `${COOKIE}=${token ? encodeURIComponent(token) : ""}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  return token ? `${base}; Max-Age=${MAX_AGE_DAYS * 86400}` : `${base}; Max-Age=0`;
}

export { safeEqual };
