import { readJson, bad, forbidden, notFound, HttpError } from "../http.js";
import { newId, now, tx } from "../db.js";
import { currentUser, hashPassword, tempPassword, endUserSessions } from "../auth.js";
import { isTop, scope } from "../perms.js";

const ROLES = ["gm", "exec", "member"];
const RANK = { office: 0, circle: 1, department: 2, section: 3 };
const USER_COLS = "id,email,name,role,unit_id,is_head,active";

const isHead = (u) => !!(u.is_head && u.unit_id);
function requireManager(actor) {
  if (!isTop(actor) && !isHead(actor)) throw forbidden();
}
/** units strictly below a head's own unit: the only place a head may manage, place or appoint */
function below(db, head) {
  const s = scope(db, head);
  s.delete(head.unit_id);
  return s;
}
/** may actor manage an account that has (or would have) this role and unit? */
function mayManage(db, actor, { role, unit_id }) {
  if (actor.role === "gm") return true;
  if (role !== "member") return false;
  return actor.role === "exec" || (isHead(actor) && below(db, actor).has(unit_id));
}

function text(v, what) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > 120) throw bad(what + " مطلوب (حتى ١٢٠ حرفاً)");
  return s;
}
function flag(v) {
  if (v === true || v === 1) return 1;
  if (v === false || v === 0) return 0;
  throw bad("قيمة منطقية غير صالحة");
}
const unitById = (db, id) => (typeof id === "string" ? db.prepare("select * from units where id=?").get(id) : undefined);

/** invariants every saved account must satisfy */
function checkAccount(db, u) {
  if (!ROLES.includes(u.role)) throw bad("دور غير صالح");
  const unit = unitById(db, u.unit_id);
  if (!unit) throw bad("الوحدة غير موجودة");
  if (!u.active) return;
  if (unit.archived) throw bad("الوحدة مؤرشفة");
  if (u.is_head && db.prepare("select 1 from users where unit_id=? and is_head=1 and active=1 and id<>?").get(u.unit_id, u.id ?? "")) {
    throw bad("لهذه الوحدة مسؤول بالفعل");
  }
}

export default function (router, db) {
  /**
   * The body is read slowly by the client's choice, so the caller is re-loaded afterwards: someone
   * demoted, deactivated or signed out meanwhile must not finish the change. Checks and writes share one tx.
   */
  const mutate = (method, path, fn) => router.add(method, path, async ({ req, params }) => {
    const body = await readJson(req);
    return tx(db, () => {
      const actor = currentUser(db, req);
      if (!actor) throw new HttpError(401, "سجّل الدخول");
      if (actor.must_change) throw forbidden("يجب تغيير كلمة المرور أولاً");
      return fn({ actor, body, params });
    });
  });

  /** the account named in the URL, only if the actor may manage it as it is now */
  function target(actor, id) {
    requireManager(actor);
    const row = db.prepare(`select ${USER_COLS} from users where id=?`).get(id);
    if (!row) throw notFound();
    const ownByGm = actor.role === "gm" && row.id === actor.id;
    if (!ownByGm && !mayManage(db, actor, row)) throw forbidden();
    return row;
  }

  router.add("GET", "/api/directory", () => ({
    units: db.prepare("select id,name,parent_id,kind,archived from units order by name").all(),
    users: db.prepare(`select u.id,u.name,u.unit_id,u.role,u.is_head,u.active,
        (select count(*) from task_assignees a join tasks t on t.id=a.task_id
          where a.user_id=u.id and t.archived=0 and t.status<>'done') as open_count
      from users u order by u.name`).all(),
  }));

  router.add("GET", "/api/users", ({ user }) => {
    requireManager(user);
    const all = db.prepare(`select ${USER_COLS} from users order by name`).all();
    const s = scope(db, user);
    return { users: isTop(user) ? all : all.filter((u) => s.has(u.unit_id)) };
  });

  mutate("POST", "/api/users", ({ actor, body }) => {
    requireManager(actor);
    const u = {
      role: body.role ?? "member",
      unit_id: body.unit_id,
      is_head: flag(body.is_head ?? false),
      active: 1,
    };
    if (!mayManage(db, actor, u)) throw forbidden();
    const email = text(body.email, "البريد").toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw bad("بريد غير صالح");
    const name = text(body.name, "الاسم");
    checkAccount(db, u);
    if (db.prepare("select 1 from users where email=?").get(email)) throw bad("البريد مستخدم");
    const id = newId();
    const password = tempPassword();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,must_change,created_at) values(?,?,?,?,?,?,?,1,?)")
      .run(id, email, name, u.role, u.unit_id, u.is_head, hashPassword(password), now());
    return { id, password };
  });

  mutate("PATCH", "/api/users/:id", ({ actor, body, params }) => {
    const old = target(actor, params.id);
    const next = { ...old };
    if (body.name !== undefined) next.name = text(body.name, "الاسم");
    if (body.role !== undefined) next.role = body.role;
    if (body.unit_id !== undefined) next.unit_id = body.unit_id;
    if (body.is_head !== undefined) next.is_head = flag(body.is_head);
    if (body.active !== undefined) next.active = flag(body.active);

    const changed = (k) => next[k] !== old[k];
    if (old.id === actor.id && ["role", "active", "unit_id", "is_head"].some(changed)) throw forbidden("لا يمكنك تغيير صلاحياتك بنفسك");
    if (changed("role") && actor.role !== "gm") throw forbidden();
    if (old.id !== actor.id && !mayManage(db, actor, next)) throw forbidden();
    // a pure rename must not fail because of the account's existing placement
    if (["role", "unit_id", "is_head", "active"].some(changed)) checkAccount(db, next);
    if (old.role === "gm" && old.active && (next.role !== "gm" || !next.active) &&
        !db.prepare("select 1 from users where role='gm' and active=1 and id<>?").get(old.id)) {
      throw bad("يجب أن يبقى مدير عام واحد على الأقل");
    }
    db.prepare("update users set name=?, role=?, unit_id=?, is_head=?, active=? where id=?")
      .run(next.name, next.role, next.unit_id, next.is_head, next.active, old.id);
    if (!next.active) endUserSessions(db, old.id);
    return { ok: true };
  });

  mutate("POST", "/api/users/:id/reset-password", ({ actor, params }) => {
    const u = target(actor, params.id);
    // resetting yourself would replace a password without knowing the current one
    if (u.id === actor.id) throw forbidden("استخدم صفحة تغيير كلمة المرور");
    const password = tempPassword();
    db.prepare("update users set pass_hash=?, must_change=1 where id=?").run(hashPassword(password), u.id);
    endUserSessions(db, u.id);
    return { password };
  });

  mutate("POST", "/api/units", ({ actor, body }) => {
    if (actor.role !== "gm") throw forbidden();
    const name = text(body.name, "اسم الوحدة");
    const parent = unitById(db, body.parent_id);
    if (!parent || parent.archived) throw bad("الوحدة الأم غير متاحة");
    if (!Object.hasOwn(RANK, body.kind) || RANK[parent.kind] >= RANK[body.kind]) throw bad("نوع الوحدة لا يناسب الوحدة الأم");
    const id = newId();
    db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, parent.id, body.kind);
    return { id };
  });

  mutate("PATCH", "/api/units/:id", ({ actor, body, params }) => {
    if (actor.role !== "gm") throw forbidden();
    const unit = unitById(db, params.id);
    if (!unit) throw notFound();
    const name = body.name === undefined ? unit.name : text(body.name, "اسم الوحدة");
    const archived = body.archived === undefined ? unit.archived : flag(body.archived);
    const has = (sql) => !!db.prepare(sql).get(unit.id);
    if (archived && !unit.archived) {
      if (unit.kind === "office") throw bad("لا يمكن أرشفة المكتب");
      if (has("select 1 from units where parent_id=? and archived=0")) throw bad("توجد وحدات فرعية نشطة");
      if (has("select 1 from users where unit_id=? and active=1")) throw bad("توجد حسابات نشطة في الوحدة");
      if (has("select 1 from tasks where unit_id=? and archived=0") ||
          has("select 1 from task_units s join tasks t on t.id=s.task_id where s.unit_id=? and t.archived=0")) {
        throw bad("توجد تكليفات غير مؤرشفة");
      }
    }
    if (!archived && unit.archived && unitById(db, unit.parent_id)?.archived) throw bad("استعد الوحدة الأم أولاً");
    db.prepare("update units set name=?, archived=? where id=?").run(name, archived, unit.id);
    return { ok: true };
  });
}
