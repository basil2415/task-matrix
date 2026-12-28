import { randomInt } from "node:crypto";
import { readJson, bad, forbidden, notFound } from "../http.js";
import { newId, now, tx } from "../db.js";
import { isTop, isAssignee, managesTask, managesUnit, canSeeTask, canDecide, initialApproval, assignableIds } from "../perms.js";
import { notify } from "../notify.js";

const PRIORITIES = ["urgent", "high", "medium", "low"];
const STATUSES = ["notstarted", "progress", "done"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/* ---------- input validation ---------- */
const text = (v, max, label) => {
  if (typeof v !== "string" || v.length > max) throw bad(`${label}: نص غير صالح`);
  return v.replace(/\r\n?/g, "\n");
};
const required = (v, max, label) => {
  const s = text(v, max, label).trim();
  if (!s) throw bad(`${label} مطلوب`);
  return s;
};
const oneOf = (v, list, label) => {
  if (!list.includes(v)) throw bad(`${label}: قيمة غير صالحة`);
  return v;
};
const list = (v, label) => {
  if (!Array.isArray(v) || v.length > 500) throw bad(`${label}: قائمة غير صالحة`);
  return v;
};
const date = (v) => {
  if (v === null || v === "") return null;
  const d = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad("تاريخ غير صالح");
  return v;
};
const percent = (v) => {
  if (!Number.isInteger(v) || v < 0 || v > 100) throw bad("النسبة بين 0 و 100");
  return v;
};
const PARSE = {
  title: (v) => required(v, 300, "العنوان"),
  unit_id: (v) => required(v, 100, "الوحدة"),
  priority: (v) => oneOf(v, PRIORITIES, "الأولوية"),
  status: (v) => oneOf(v, STATUSES, "الحالة"),
  pct: percent,
  start_date: date,
  due_date: date,
  notes: (v) => text(v ?? "", 10000, "الملاحظات"),
};

function parseAssignees(value) {
  const out = list(value, "المكلفون").map((a) => {
    const weight = a?.weight ?? 1;
    if (typeof a?.user_id !== "string" || !Number.isFinite(weight) || weight <= 0) throw bad("تكليف غير صالح");
    return { user_id: a.user_id, weight, note: text(a.note ?? "", 1000, "ملاحظة التكليف") };
  });
  if (new Set(out.map((a) => a.user_id)).size !== out.length) throw bad("مكلف مكرر");
  return out;
}
const parseIds = (value, label) => [...new Set(list(value, label).map((v) => required(v, 100, label)))];

/* ---------- reading ---------- */
const assigneeRows = (db, id) => db.prepare("select user_id,weight,done,note from task_assignees where task_id=? order by rowid").all(id);
const unitIds = (db, id) => db.prepare("select unit_id from task_units where task_id=? order by rowid").all(id).map((r) => r.unit_id);
const depIds = (db, id) => db.prepare("select depends_on from task_deps where task_id=? order by rowid").all(id).map((r) => r.depends_on);

function visibleTask(db, user, id) {
  const task = db.prepare("select * from tasks where id=?").get(id);
  if (!task || !canSeeTask(db, user, task)) throw notFound();
  return task;
}

const ownRequestLocked = (user, task) => task.approval !== "approved" && task.requested_by === user.id && !isTop(user);

export function taskJson(db, user, task) {
  const { created_by, ...fields } = task;
  const assignees = assigneeRows(db, task.id).map((a) => ({ ...a, done: !!a.done }));
  const manage = managesTask(db, user, task);
  return {
    ...fields,
    archived: !!task.archived,
    assignees,
    units: unitIds(db, task.id),
    deps: depIds(db, task.id),
    can: {
      edit: manage && !ownRequestLocked(user, task),
      manage,
      decide: canDecide(db, user, task),
      complete: task.approval === "approved" && !task.archived && assignees.some((a) => a.user_id === user.id),
      purge: isTop(user) && !!task.archived,
    },
  };
}

export function listTasks(db, user, archived) {
  return db.prepare("select * from tasks where archived=? order by created_at desc, rowid desc").all(archived ? 1 : 0)
    .filter((t) => canSeeTask(db, user, t))
    .map((t) => taskJson(db, user, t));
}

/* ---------- writing helpers ---------- */
const log = (db, taskId, user, action, detail = "") =>
  db.prepare("insert into activity(task_id,user_id,action,detail,created_at) values(?,?,?,?,?)").run(taskId, user.id, action, detail, now());

/** in-app notice about a task, only to the people in userIds who are active and can see it */
function tell(db, actor, taskId, userIds, kind, what) {
  const task = db.prepare("select * from tasks where id=?").get(taskId);
  const person = db.prepare("select id,role,unit_id,is_head from users where id=? and active=1");
  const seen = userIds.filter((id) => {
    const u = id && person.get(id);
    return u && canSeeTask(db, u, task);
  });
  notify(db, actor.id, seen, kind, `${what}: ${task.title}`, "#matrix");
}
function tellDeciders(db, actor, taskId) {
  const task = db.prepare("select * from tasks where id=?").get(taskId);
  const deciders = db.prepare("select id,role,unit_id,is_head from users where active=1").all().filter((u) => canDecide(db, u, task));
  tell(db, actor, taskId, deciders.map((u) => u.id), "proposal", "مقترح بانتظار اعتمادك");
}
const assigneeIds = (db, id) => assigneeRows(db, id).map((a) => a.user_id);
const tellAssigned = (db, actor, taskId, userIds) => tell(db, actor, taskId, userIds, "assigned", "كُلّفت بمهمة");
const tellDone = (db, actor, taskId) =>
  tell(db, actor, taskId, [db.prepare("select created_by from tasks where id=?").get(taskId).created_by], "done", "اكتملت المهمة");

function checkUnit(db, id) {
  if (!db.prepare("select 1 from units where id=? and archived=0").get(id)) throw bad("الوحدة غير موجودة أو مؤرشفة");
}
function checkAssignable(db, user, assignees, present) {
  const allowed = assignableIds(db, user);
  if (assignees.some((a) => !present.has(a.user_id) && !allowed.has(a.user_id))) throw forbidden("لا يمكنك تكليف هذا الشخص");
}
/** every newly added dependency must be visible and must not lead back to the task */
function checkDeps(db, user, taskId, deps, present) {
  for (const dep of deps) {
    if (present.has(dep)) continue;
    if (dep === taskId) throw bad("لا يمكن أن تعتمد المهمة على نفسها");
    visibleTask(db, user, dep);
    const cycle = db.prepare(
      "with recursive s(id) as (select ? union select d.depends_on from task_deps d join s on d.task_id=s.id) select 1 from s where id=?",
    ).get(dep, taskId);
    if (cycle) throw bad("الاعتماديات تشكل حلقة");
  }
}
function checkDepsDone(db, taskId) {
  if (db.prepare("select 1 from task_deps d join tasks t on t.id=d.depends_on where d.task_id=? and t.status<>'done'").get(taskId)) {
    throw bad("لا يمكن إكمال المهمة قبل اكتمال ما تعتمد عليه");
  }
}

function saveAssignees(db, taskId, assignees, done) {
  db.prepare("delete from task_assignees where task_id=?").run(taskId);
  const add = db.prepare("insert into task_assignees(task_id,user_id,weight,done,note) values(?,?,?,?,?)");
  for (const a of assignees) add.run(taskId, a.user_id, a.weight, done(a.user_id) ? 1 : 0, a.note);
}
function saveLinks(db, table, column, taskId, ids) {
  db.prepare(`delete from ${table} where task_id=?`).run(taskId);
  const add = db.prepare(`insert into ${table}(task_id,${column}) values(?,?)`);
  for (const id of ids) add.run(taskId, id);
}

function newCode(db) {
  for (;;) {
    const code = "T-" + Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
    if (!db.prepare("select 1 from tasks where code=?").get(code)) return code;
  }
}

/* ---------- create / update ---------- */
export function createTask(db, user, input) {
  return tx(db, () => {
    const f = { priority: "medium", status: "notstarted", pct: 0, start_date: null, due_date: null, notes: "" };
    f.title = PARSE.title(input.title);
    f.unit_id = PARSE.unit_id(input.unit_id);
    for (const k of ["priority", "status", "pct", "start_date", "due_date", "notes"]) {
      if (input[k] !== undefined) f[k] = PARSE[k](input[k]);
    }
    let assignees = parseAssignees(input.assignees ?? []);
    let units = parseIds(input.units ?? [], "الوحدات المشاركة").filter((u) => u !== f.unit_id);
    const deps = parseIds(input.deps ?? [], "الاعتماديات");

    const manager = managesUnit(db, user, f.unit_id);
    if (!manager) {
      const mine = assignees.find((a) => a.user_id === user.id);
      assignees = [{ user_id: user.id, weight: 1, note: mine?.note ?? "" }];
      units = [];
    }
    const owner = assignees[0]?.user_id ?? null;
    const approval = initialApproval(db, user, f.unit_id, assignees.map((a) => a.user_id));
    if (!approval) throw forbidden();
    checkUnit(db, f.unit_id);
    units.forEach((u) => checkUnit(db, u));
    if (manager) checkAssignable(db, user, assignees, new Set());

    if (f.status === "done" || f.pct === 100) Object.assign(f, { status: "done", pct: 100 });
    else if (f.pct > 0) f.status = "progress";
    if (approval !== "approved" && (f.status !== "notstarted" || f.pct > 0)) throw bad("لا يمكن إحراز تقدم قبل الاعتماد");

    const id = newId();
    const at = now();
    checkDeps(db, user, id, deps, new Set());
    const done = f.status === "done";
    db.prepare(
      `insert into tasks(id,code,title,unit_id,owner_id,priority,status,pct,start_date,due_date,notes,approval,requested_by,created_by,created_at,updated_at,completed_at)
       values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, newCode(db), f.title, f.unit_id, owner, f.priority, f.status, f.pct, f.start_date, f.due_date, f.notes,
      approval, approval === "pending" ? user.id : null, user.id, at, at, done ? at : null);
    saveAssignees(db, id, assignees, () => done);
    saveLinks(db, "task_units", "unit_id", id, units);
    saveLinks(db, "task_deps", "depends_on", id, deps);
    if (done) checkDepsDone(db, id);
    log(db, id, user, "create");
    // assignees of a proposal hear about it once it is approved
    if (approval === "approved") tellAssigned(db, user, id, assignees.map((a) => a.user_id));
    else tellDeciders(db, user, id);
    return id;
  });
}

/** reconcile status and pct after an edit, going by which of the two actually changed */
function progress(task, next) {
  const statusChanged = next.status !== task.status;
  const pctChanged = next.pct !== task.pct;
  let { status, pct } = next;
  if (statusChanged && status === "done") pct = 100;
  else {
    if (statusChanged && task.status === "done" && pct === 100) pct = 0;
    if (pct === 100 && (pctChanged || statusChanged)) status = "done";
    else if (pct > 0 && status === "notstarted") {
      if (statusChanged && !pctChanged) pct = 0;
      else status = "progress";
    } else if (pct < 100 && status === "done") status = "progress";
  }
  return { status, pct };
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

export function updateTask(db, user, id, input) {
  return tx(db, () => {
    const task = visibleTask(db, user, id);
    if (ownRequestLocked(user, task)) throw forbidden("لا يمكنك تعديل طلبك قبل اعتماده");
    const given = Object.keys(input).filter((k) => input[k] !== undefined);
    if (!managesTask(db, user, task)) {
      if (!isAssignee(db, user, task) || task.archived || given.some((k) => k !== "status" && k !== "pct")) throw forbidden();
    }

    const next = { ...task };
    for (const k of Object.keys(PARSE)) if (given.includes(k)) next[k] = PARSE[k](input[k]);
    if (given.includes("archived")) {
      if (typeof input.archived !== "boolean") throw bad("قيمة الأرشفة غير صالحة");
      next.archived = input.archived ? 1 : 0;
    }
    if (next.unit_id !== task.unit_id) {
      if (!managesUnit(db, user, next.unit_id)) throw forbidden("لا تدير الوحدة الجديدة");
      // otherwise a shared unit's head could pull an undecided task into their unit and approve it
      if (task.approval !== "approved" && !managesUnit(db, user, task.unit_id)) throw forbidden();
      checkUnit(db, next.unit_id);
    }
    Object.assign(next, progress(task, next));
    if (task.approval !== "approved" && (next.status !== task.status || next.pct !== task.pct)) {
      throw bad("لا يمكن إحراز تقدم قبل الاعتماد");
    }

    const current = assigneeRows(db, id);
    const present = new Map(current.map((a) => [a.user_id, a]));
    let assignees = null;
    if (given.includes("assignees")) {
      const wanted = parseAssignees(input.assignees);
      const same = wanted.length === current.length && (wanted[0]?.user_id ?? null) === task.owner_id &&
        wanted.every((a) => present.get(a.user_id)?.weight === a.weight && present.get(a.user_id)?.note === a.note);
      if (!same) {
        checkAssignable(db, user, wanted, present);
        assignees = wanted;
        next.owner_id = wanted[0]?.user_id ?? null;
      }
    }

    const oldUnits = unitIds(db, id);
    let units = given.includes("units") ? parseIds(input.units, "الوحدات المشاركة") : oldUnits;
    units = units.filter((u) => u !== next.unit_id);
    units.filter((u) => !oldUnits.includes(u)).forEach((u) => checkUnit(db, u));

    const oldDeps = depIds(db, id);
    const deps = given.includes("deps") ? parseIds(input.deps, "الاعتماديات") : oldDeps;
    checkDeps(db, user, id, deps, new Set(oldDeps));

    const changed = [...Object.keys(PARSE), "archived"].filter((k) => next[k] !== task[k]);
    if (assignees) changed.push("assignees");
    if (!sameSet(units, oldUnits)) changed.push("units");
    if (!sameSet(deps, oldDeps)) changed.push("deps");
    if (!changed.length) return;

    // below top, adding yourself to work you created or approved yourself needs a new approval
    const selfAssigned = !!assignees && !isTop(user) && task.approval === "approved" && !present.has(user.id) &&
      assignees.some((a) => a.user_id === user.id) &&
      (task.created_by === user.id || !!db.prepare("select 1 from activity where task_id=? and user_id=? and action='decide'").get(id, user.id));
    if (selfAssigned && (next.status !== "notstarted" || next.pct > 0)) throw forbidden("لا يمكنك إسناد مهمة بدأ تنفيذها لنفسك");

    const entering = next.status === "done" && task.status !== "done";
    const leaving = next.status !== "done" && task.status === "done";
    next.completed_at = entering ? now() : leaving ? null : task.completed_at;
    db.prepare(
      `update tasks set title=?,unit_id=?,owner_id=?,priority=?,status=?,pct=?,start_date=?,due_date=?,notes=?,archived=?,completed_at=?,updated_at=? where id=?`,
    ).run(next.title, next.unit_id, next.owner_id, next.priority, next.status, next.pct, next.start_date, next.due_date,
      next.notes, next.archived, next.completed_at, now(), id);

    if (assignees) saveAssignees(db, id, assignees, (uid) => next.status === "done" || (!leaving && present.get(uid)?.done));
    if (entering) db.prepare("update task_assignees set done=1 where task_id=?").run(id);
    if (leaving) db.prepare("update task_assignees set done=0 where task_id=?").run(id);
    if (changed.includes("units")) saveLinks(db, "task_units", "unit_id", id, units);
    if (changed.includes("deps")) saveLinks(db, "task_deps", "depends_on", id, deps);
    if (next.status === "done" && (entering || changed.includes("deps"))) checkDepsDone(db, id);

    if (selfAssigned) {
      db.prepare("update tasks set approval='pending', requested_by=?, rejection_reason=null where id=?").run(user.id, id);
      tellDeciders(db, user, id);
    }
    if (changed.includes("archived")) log(db, id, user, next.archived ? "archive" : "restore");
    if (changed.includes("status")) log(db, id, user, "status", next.status);
    const other = changed.filter((k) => k !== "archived" && k !== "status");
    if (other.length) log(db, id, user, "update", other.join(","));
    if (assignees && task.approval === "approved" && !selfAssigned) tellAssigned(db, user, id, assignees.map((a) => a.user_id).filter((uid) => !present.has(uid)));
    if (entering) tellDone(db, user, id);
  });
}

/* ---------- other actions ---------- */
function decideTask(db, user, id, { approve, reason }) {
  return tx(db, () => {
    const task = visibleTask(db, user, id);
    if (!canDecide(db, user, task)) throw forbidden();
    if (typeof approve !== "boolean") throw bad("القرار مطلوب");
    const why = approve ? null : required(reason ?? "", 1000, "سبب الرفض");
    db.prepare("update tasks set approval=?, rejection_reason=?, updated_at=? where id=?")
      .run(approve ? "approved" : "rejected", why, now(), id);
    log(db, id, user, "decide", approve ? "approved" : `rejected: ${why}`);
    tell(db, user, id, [task.requested_by], "decision", approve ? "اعتُمد مقترحك" : "رُفض مقترحك");
    if (approve) tellAssigned(db, user, id, assigneeIds(db, id).filter((uid) => uid !== task.requested_by));
  });
}

function shareTask(db, user, id, { done }) {
  return tx(db, () => {
    const task = visibleTask(db, user, id);
    const mine = db.prepare("select done from task_assignees where task_id=? and user_id=?").get(id, user.id);
    if (!mine || task.approval !== "approved" || task.archived) throw forbidden();
    if (typeof done !== "boolean") throw bad("قيمة غير صالحة");
    if (!!mine.done === done) return;
    db.prepare("update task_assignees set done=? where task_id=? and user_id=?").run(done ? 1 : 0, id, user.id);

    const all = assigneeRows(db, id);
    const total = all.reduce((s, a) => s + a.weight, 0);
    const doneWeight = all.reduce((s, a) => s + (a.done ? a.weight : 0), 0);
    let pct = Math.round((100 * doneWeight) / total);
    // rounding must never mark a task done while a share is still open
    if (pct === 100 && all.some((a) => !a.done)) pct = 99;
    let status = task.status;
    if (pct === 100) status = "done";
    else if (status === "done" || (status === "notstarted" && pct > 0)) status = "progress";
    if (status === "done") checkDepsDone(db, id);
    const completed = status !== "done" ? null : task.completed_at ?? now();
    db.prepare("update tasks set pct=?, status=?, completed_at=?, updated_at=? where id=?").run(pct, status, completed, now(), id);
    log(db, id, user, "update", done ? "share done" : "share reopened");
    if (status !== task.status) log(db, id, user, "status", status);
    if (status === "done" && task.status !== "done") tellDone(db, user, id);
  });
}

export default function (router, db) {
  router.add("GET", "/api/tasks", ({ user, query }) => ({ tasks: listTasks(db, user, query.get("archived") === "1") }));

  router.add("POST", "/api/tasks", async ({ req, user }) => ({ id: createTask(db, user, await readJson(req)) }));

  router.add("PATCH", "/api/tasks/:id", async ({ req, user, params }) => {
    updateTask(db, user, params.id, await readJson(req));
  });

  router.add("DELETE", "/api/tasks/:id", ({ user, params }) => {
    const task = visibleTask(db, user, params.id);
    if (!isTop(user)) throw forbidden();
    if (!task.archived) throw bad("أرشف المهمة قبل حذفها");
    db.prepare("delete from tasks where id=?").run(task.id);
  });

  router.add("POST", "/api/tasks/:id/decide", async ({ req, user, params }) => {
    decideTask(db, user, params.id, await readJson(req));
  });

  router.add("POST", "/api/tasks/:id/share", async ({ req, user, params }) => {
    shareTask(db, user, params.id, await readJson(req));
  });

  router.add("GET", "/api/tasks/:id/comments", ({ user, params }) => {
    const { id } = visibleTask(db, user, params.id);
    return {
      comments: db.prepare("select id,user_id,body,created_at from comments where task_id=? order by created_at, rowid").all(id),
      activity: db.prepare("select user_id,action,detail,created_at from activity where task_id=? order by id").all(id),
    };
  });

  router.add("POST", "/api/tasks/:id/comments", async ({ req, user, params }) => {
    const input = await readJson(req);
    const task = visibleTask(db, user, params.id);
    const body = required(input.body, 5000, "التعليق");
    const id = newId();
    tx(db, () => {
      db.prepare("insert into comments(id,task_id,user_id,body,created_at) values(?,?,?,?,?)").run(id, task.id, user.id, body, now());
      tell(db, user, task.id, [task.owner_id, ...assigneeIds(db, task.id)], "comment", "تعليق جديد على");
    });
    return { id };
  });
}
