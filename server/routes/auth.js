import { readJson, bad, HttpError } from "../http.js";
import { verifyPassword, hashPassword, createSession, destroySession, endUserSessions } from "../auth.js";
import { scope } from "../perms.js";

const fails = new Map(); // email -> {n, until}
const DUMMY = hashPassword("not-a-real-password");

export default function (router, db) {
  router.add("POST", "/api/login", async ({ req, res }) => {
    const { email, password } = await readJson(req);
    const key = String(email || "").trim().toLowerCase();
    if (key.length > 254) throw bad("بيانات الدخول غير صحيحة"); // failed names are kept in memory
    const f = fails.get(key);
    if (f && f.until > Date.now()) throw new HttpError(429, "محاولات كثيرة، انتظر قليلاً");
    const u = db.prepare("select * from users where email=? and active=1").get(key);
    const ok = verifyPassword(String(password || ""), u?.pass_hash ?? DUMMY) && !!u;
    if (!ok) {
      const n = (f?.n ?? 0) + 1;
      fails.set(key, { n, until: n >= 5 ? Date.now() + 60_000 : 0 });
      throw new HttpError(401, "بيانات الدخول غير صحيحة");
    }
    fails.delete(key);
    res.setHeader("Set-Cookie", createSession(db, u.id));
  }, { public: true });

  router.add("POST", "/api/logout", async ({ req, res }) => {
    destroySession(db, req);
    res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  }, { public: true });

  router.add("GET", "/api/me", ({ user }) => ({ user, scope: [...scope(db, user)] }), { allowMustChange: true });

  router.add("POST", "/api/password", async ({ req, res, user }) => {
    const { current, next } = await readJson(req);
    const row = db.prepare("select pass_hash from users where id=?").get(user.id);
    if (!verifyPassword(String(current || ""), row.pass_hash)) throw bad("كلمة المرور الحالية غير صحيحة");
    if (typeof next !== "string" || next.length < 8) throw bad("٨ أحرف على الأقل");
    if (next === current) throw bad("اختر كلمة مرور مختلفة عن الحالية");
    db.prepare("update users set pass_hash=?, must_change=0 where id=?").run(hashPassword(next), user.id);
    endUserSessions(db, user.id);
    res.setHeader("Set-Cookie", createSession(db, user.id));
  }, { allowMustChange: true });
}
