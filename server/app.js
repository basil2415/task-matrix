import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRouter, send, readJson, HttpError } from "./http.js";
import { currentUser } from "./auth.js";
import authRoutes from "./routes/auth.js";
import adminRoutes from "./routes/admin.js";
import taskRoutes from "./routes/tasks.js";
import transferRoutes from "./routes/transfer.js";
import notificationRoutes from "./routes/notifications.js";
import letterRoutes from "./routes/letters.js";
import planRoutes from "./routes/plan.js";
import reportRoutes from "./routes/reports.js";
import meetingRoutes from "./routes/meetings.js";

const PUBLIC = fileURLToPath(new URL("../public", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

export function createApp(db) {
  const router = createRouter();
  for (const register of [authRoutes, adminRoutes, transferRoutes, taskRoutes, notificationRoutes, letterRoutes, planRoutes, reportRoutes, meetingRoutes]) register(router, db);

  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'");
    try {
      const url = new URL(req.url, "http://local");
      if (url.pathname.startsWith("/api/")) return await api(req, res, url);
      const rel = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
      const file = join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + sep)) throw new HttpError(404, "غير موجود");
      const body = await readFile(file).catch(() => { throw new HttpError(404, "غير موجود"); });
      res.writeHead(200, { "Content-Type": (TYPES[extname(file)] || "application/octet-stream") + "; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(body);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (/constraint/i.test(e?.message)) return send(res, 400, { error: "قيمة غير صالحة أو مكررة" });
      console.error(e);
      if (!res.headersSent) send(res, 500, { error: "خطأ في الخادم" });
    }
  });

  async function api(req, res, url) {
    const hit = router.match(req.method, url.pathname);
    if (!hit) throw new HttpError(404, "غير موجود");
    // CSRF: state changes must be same-origin JSON
    if (req.method !== "GET") {
      const origin = req.headers.origin;
      if (origin && URL.parse(origin)?.host !== req.headers.host) throw new HttpError(403, "مصدر غير مسموح");
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) throw new HttpError(415, "JSON مطلوب");
      // read the body BEFORE resolving the user, so a slow upload cannot act on a stale role
      req.body = await readJson(req);
    }
    const user = currentUser(db, req);
    if (!hit.opts.public) {
      if (!user) throw new HttpError(401, "سجّل الدخول");
      if (user.must_change && !hit.opts.allowMustChange) throw new HttpError(403, "يجب تغيير كلمة المرور أولاً");
    }
    const out = await hit.handler({ req, res, user, params: hit.params, query: url.searchParams });
    if (!res.writableEnded) send(res, 200, out ?? { ok: true });
  }
}
