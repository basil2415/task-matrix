import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";

const TTL = 12 * 3600 * 1000;

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return salt.toString("hex") + ":" + scryptSync(pw, salt, 64).toString("hex");
}
export function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  return timingSafeEqual(scryptSync(pw, Buffer.from(salt, "hex"), 64), Buffer.from(hash, "hex"));
}
export const tempPassword = () => randomBytes(12).toString("base64url");

const sha = (t) => createHash("sha256").update(t).digest("hex");

export function createSession(db, userId) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("delete from sessions where expires_at < ?").run(Date.now());
  db.prepare("insert into sessions(token_hash,user_id,expires_at) values(?,?,?)").run(sha(token), userId, Date.now() + TTL);
  return `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL / 1000}`;
}
export function sessionToken(req) {
  return /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || "")?.[1] ?? null;
}
export function currentUser(db, req) {
  const t = sessionToken(req);
  if (!t) return null;
  return db.prepare(
    "select u.id,u.email,u.name,u.role,u.unit_id,u.is_head,u.must_change from sessions s join users u on u.id=s.user_id where s.token_hash=? and s.expires_at>? and u.active=1",
  ).get(sha(t), Date.now()) ?? null;
}
export function destroySession(db, req) {
  const t = sessionToken(req);
  if (t) db.prepare("delete from sessions where token_hash=?").run(sha(t));
}
export const endUserSessions = (db, userId) => db.prepare("delete from sessions where user_id=?").run(userId);
