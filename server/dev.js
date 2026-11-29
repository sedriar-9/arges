// Local dev server: serves public/ and runs api/*.js like Vercel does.
//   DATABASE_URL=postgres://... ADMIN_PASSWORD=... node dev.js
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".gs": "text/plain; charset=utf-8", ".txt": "text/plain" };

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      const name = url.pathname.slice(5).replace(/[^a-z]/g, "");
      let mod;
      try { mod = await import(path.join(root, "api", `${name}.js`)); }
      catch (_) { res.writeHead(404); return res.end("not found"); }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString();
      req.query = Object.fromEntries(url.searchParams);
      req.body = /json/.test(req.headers["content-type"] || "") && raw ? (() => { try { return JSON.parse(raw); } catch (_) { return raw; } })() : raw;
      res.status = code => { res.statusCode = code; return res; };
      res.json = obj => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); return res; };
      return mod.default(req, res);
    }
    const file = path.join(root, "public", url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(path.join(root, "public"))) { res.writeHead(403); return res.end(); }
    try {
      const data = await fs.readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
      res.end(data);
    } catch (_) { res.writeHead(404); res.end("not found"); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => console.log(`relaybot. server on http://localhost:${port}`));
}
