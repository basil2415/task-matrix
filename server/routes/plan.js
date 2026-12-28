/** Yearly planning: objectives, quarterly milestones and links to tasks. */
import { readJson, bad, forbidden, notFound } from "../http.js";
import { newId, now, tx } from "../db.js";
import { isTop, scope, managesUnit, canSeeTask, assignableIds } from "../perms.js";
import { progressOf, trackOf } from "../../public/js/pages/plan-math.js";

const MAX_MILESTONES = 40;

/* ---------- input ---------- */
const text = (v, max, label, required = true) => {
  if (typeof v !== "string" || v.length > max) throw bad(`${label}: نص غير صالح`);
  const s = v.replace(/\r\n?/g, "\n").trim();
  if (required && !s) throw bad(`${label} مطلوب`);
  return s;
};
const whole = (v, min, max, label) => {
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${label}: قيمة غير صالحة`);
  return v;
};
const flag = (v) => {
  if (typeof v !== "boolean") throw bad("قيمة غير صالحة");
  return v ? 1 : 0;
};
const PARSE = {
  year: (v) => whole(v, 2000, 2100, "السنة"),
  title: (v) => text(v, 300, "عنوان الهدف"),
  description: (v) => text(v ?? "", 5000, "الوصف", false),
  unit_id: (v) => text(v, 100, "الوحدة"),
  owner_id: (v) => (v === null || v === "" ? null : text(v, 100, "المسؤول")),
  weight: (v) => {
    if (!Number.isFinite(v) || v <= 0 || v > 1000) throw bad("الوزن: رقم أكبر من صفر ولا يتجاوز 1000");
    return v;
  },
  due_date: (v) => {
    if (v === null || v === "") return null;
    const d = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad("تاريخ غير صالح");
    return v;
  },
};
const milestoneTitle = (v) => text(v, 300, "المرحلة");
const quarter = (v) => whole(v, 1, 4, "الربع");

/* ---------- visibility ---------- */
/** null = everything (gm/exec); otherwise the office, the own unit, units above it and the head's scope */
function visibleUnits(db, user) {
  if (isTop(user)) return null;
  const out = scope(db, user);
  for (const r of db.prepare("select id from units where kind='office'").all()) out.add(r.id);
  if (user.unit_id) {
    const above = db.prepare(
      "with recursive s(id) as (select ? union select u.parent_id from units u join s on u.id=s.id where u.parent_id is not null) select id from s",
    ).all(user.unit_id);
    for (const r of above) out.add(r.id);
  }
  return out;
}
const seesUnit = (db, user, unitId) => visibleUnits(db, user)?.has(unitId) ?? true;

function visibleObjective(db, user, id) {
  const o = db.prepare("select * from objectives where id=?").get(id);
  if (!o || !seesUnit(db, user, o.unit_id)) throw notFound();
  return o;
}
function managedObjective(db, user, id, { live = true } = {}) {
  const o = visibleObjective(db, user, id);
  if (!managesUnit(db, user, o.unit_id)) throw forbidden();
  if (live && o.archived) throw bad("الهدف مؤرشف");
  return o;
}
function visibleTask(db, user, id) {
  const task = typeof id === "string" && db.prepare("select * from tasks where id=?").get(id);
  if (!task || !canSeeTask(db, user, task)) throw notFound();
  return task;
}

/* ---------- checks ---------- */
function checkUnit(db, user, id) {
  if (!managesUnit(db, user, id)) throw forbidden("لا تدير هذه الوحدة");
  if (!db.prepare("select 1 from units where id=? and archived=0").get(id)) throw bad("الوحدة غير موجودة أو مؤرشفة");
}
/** a newly chosen owner must be someone the caller may assign to, and able to see the objective */
function checkOwner(db, user, ownerId, unitId) {
  if (!ownerId) return;
  if (!assignableIds(db, user).has(ownerId)) throw forbidden("لا يمكنك تكليف هذا الشخص");
  const owner = db.prepare("select id,role,unit_id,is_head from users where id=?").get(ownerId);
  if (!seesUnit(db, owner, unitId)) throw bad("المسؤول لا يستطيع رؤية أهداف هذه الوحدة");
}
function checkDue(dueDate, year) {
  if (dueDate && Number(dueDate.slice(0, 4)) !== year) throw bad("تاريخ الاستحقاق خارج سنة الخطة");
}

/* ---------- reading ---------- */
function objectiveJson(db, user, o, today) {
  const milestones = db.prepare("select id,title,quarter,done from milestones where objective_id=? order by quarter, rowid").all(o.id)
    .map((m) => ({ ...m, done: !!m.done }));
  const linked = db.prepare("select t.* from objective_tasks l join tasks t on t.id=l.task_id where l.objective_id=? order by l.rowid").all(o.id);
  // the percentage counts every linked task; only the visible ones are listed
  const { progress, basis } = progressOf(linked, milestones);
  const tasks = linked.filter((t) => canSeeTask(db, user, t)).map((t) => ({
    id: t.id, code: t.code, title: t.title, status: t.status, pct: t.pct, due_date: t.due_date, approval: t.approval, archived: !!t.archived,
  }));
  const { created_by, created_at, ...fields } = o;
  return {
    ...fields, archived: !!o.archived, milestones, tasks, progress, basis,
    ...trackOf(o.year, o.due_date, progress, today),
    can: { manage: managesUnit(db, user, o.unit_id) },
  };
}

export default function (router, db) {
  const today = () => new Date().toLocaleDateString("sv");

  router.add("GET", "/api/plan", ({ user, query }) => {
    const at = today(), current = Number(at.slice(0, 4));
    const year = PARSE.year(query.get("year") ? Number(query.get("year")) : current);
    const units = visibleUnits(db, user);
    const mine = db.prepare("select * from objectives order by created_at, rowid").all().filter((o) => !units || units.has(o.unit_id));
    const archived = query.get("archived") === "1" ? 1 : 0;
    return {
      year,
      years: [...new Set([current, year, ...mine.map((o) => o.year)])].sort((a, b) => b - a),
      can: { create: isTop(user) || scope(db, user).size > 0 },
      objectives: mine.filter((o) => o.year === year && o.archived === archived).map((o) => objectiveJson(db, user, o, at)),
    };
  });

  router.add("POST", "/api/plan/objectives", async ({ req, user }) => {
    const input = await readJson(req);
    const f = {
      year: PARSE.year(input.year), title: PARSE.title(input.title), description: PARSE.description(input.description),
      unit_id: PARSE.unit_id(input.unit_id), owner_id: PARSE.owner_id(input.owner_id ?? null),
      weight: PARSE.weight(input.weight ?? 1), due_date: PARSE.due_date(input.due_date ?? null),
    };
    checkUnit(db, user, f.unit_id);
    checkOwner(db, user, f.owner_id, f.unit_id);
    checkDue(f.due_date, f.year);
    const list = input.milestones ?? [];
    if (!Array.isArray(list) || list.length > MAX_MILESTONES) throw bad("المراحل: قائمة غير صالحة");
    const milestones = list.map((m) => ({ title: milestoneTitle(m?.title), quarter: quarter(m?.quarter) }));
    const id = newId();
    tx(db, () => {
      db.prepare("insert into objectives(id,year,title,description,unit_id,owner_id,weight,due_date,created_by,created_at) values(?,?,?,?,?,?,?,?,?,?)")
        .run(id, f.year, f.title, f.description, f.unit_id, f.owner_id, f.weight, f.due_date, user.id, now());
      const add = db.prepare("insert into milestones(id,objective_id,title,quarter) values(?,?,?,?)");
      for (const m of milestones) add.run(newId(), id, m.title, m.quarter);
    });
    return { id };
  });

  router.add("PATCH", "/api/plan/objectives/:id", async ({ req, user, params }) => {
    const input = await readJson(req);
    const o = managedObjective(db, user, params.id, { live: false });
    const next = { ...o };
    for (const k of Object.keys(PARSE)) if (input[k] !== undefined) next[k] = PARSE[k](input[k]);
    if (input.archived !== undefined) next.archived = flag(input.archived);
    if (next.unit_id !== o.unit_id) checkUnit(db, user, next.unit_id);
    if (next.owner_id !== o.owner_id) checkOwner(db, user, next.owner_id, next.unit_id);
    checkDue(next.due_date, next.year);
    db.prepare("update objectives set year=?,title=?,description=?,unit_id=?,owner_id=?,weight=?,due_date=?,archived=? where id=?")
      .run(next.year, next.title, next.description, next.unit_id, next.owner_id, next.weight, next.due_date, next.archived, o.id);
  });

  router.add("POST", "/api/plan/objectives/:id/milestones", async ({ req, user, params }) => {
    const input = await readJson(req);
    const o = managedObjective(db, user, params.id);
    const title = milestoneTitle(input.title), q = quarter(input.quarter);
    if (db.prepare("select count(*) n from milestones where objective_id=?").get(o.id).n >= MAX_MILESTONES) throw bad("بلغت الحد الأقصى للمراحل");
    const id = newId();
    db.prepare("insert into milestones(id,objective_id,title,quarter) values(?,?,?,?)").run(id, o.id, title, q);
    return { id };
  });

  const managedMilestone = (user, id) => {
    const m = db.prepare("select * from milestones where id=?").get(id);
    if (!m) throw notFound();
    managedObjective(db, user, m.objective_id);
    return m;
  };

  router.add("PATCH", "/api/plan/milestones/:id", async ({ req, user, params }) => {
    const input = await readJson(req);
    const m = managedMilestone(user, params.id);
    const title = input.title === undefined ? m.title : milestoneTitle(input.title);
    const q = input.quarter === undefined ? m.quarter : quarter(input.quarter);
    const done = input.done === undefined ? m.done : flag(input.done);
    db.prepare("update milestones set title=?,quarter=?,done=? where id=?").run(title, q, done, m.id);
  });

  router.add("DELETE", "/api/plan/milestones/:id", ({ user, params }) => {
    db.prepare("delete from milestones where id=?").run(managedMilestone(user, params.id).id);
  });

  router.add("POST", "/api/plan/objectives/:id/tasks", async ({ req, user, params }) => {
    const input = await readJson(req);
    const o = managedObjective(db, user, params.id);
    const task = visibleTask(db, user, input.task_id);
    if (task.archived) throw bad("المهمة مؤرشفة");
    db.prepare("insert or ignore into objective_tasks(objective_id,task_id) values(?,?)").run(o.id, task.id);
  });

  router.add("DELETE", "/api/plan/objectives/:id/tasks/:taskId", ({ user, params }) => {
    const o = managedObjective(db, user, params.id);
    const task = visibleTask(db, user, params.taskId);
    db.prepare("delete from objective_tasks where objective_id=? and task_id=?").run(o.id, task.id);
  });
}
