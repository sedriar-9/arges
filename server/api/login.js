// GET: am I signed in?   POST {password}: sign in.   DELETE: sign out.
import { handle, allow, body, HttpError } from "../lib/http.js";
import { checkPassword, makeToken, sessionCookie, isAuthed } from "../lib/auth.js";

export default handle(async (req, res) => {
  allow(req, "GET", "POST", "DELETE");
  if (req.method === "GET") return { signedIn: isAuthed(req) };
  if (req.method === "DELETE") {
    res.setHeader("Set-Cookie", sessionCookie("", req));
    return {};
  }
  const { password } = body(req);
  if (!checkPassword(password)) {
    await new Promise(r => setTimeout(r, 600)); // slow down guessing
    throw new HttpError(401, "That password isn’t right.");
  }
  const token = makeToken();
  res.setHeader("Set-Cookie", sessionCookie(token, req));
  return { token };
});
