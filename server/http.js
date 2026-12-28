export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (m) => new HttpError(400, m);
export const forbidden = (m = "لا تملك الصلاحية") => new HttpError(403, m);
export const notFound = (m = "غير موجود") => new HttpError(404, m);

export function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export async function readJson(req, limit = 8 * 1024 * 1024) {
  if (req.body !== undefined) return req.body; // already read by app.js
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, "الطلب كبير جداً");
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch { /* fall through */ }
  throw bad("JSON غير صالح");
}

/** tiny router: add("GET", "/api/tasks/:id", handler) */
export function createRouter() {
  const routes = [];
  return {
    add(method, pattern, handler, opts = {}) {
      const re = new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$");
      routes.push({ method, re, handler, opts });
    },
    match(method, path) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (m) return { handler: r.handler, opts: r.opts, params: { ...m.groups } };
      }
      return null;
    },
  };
}
