/** Performance reports. Everyone: their own scorecard; heads: their scope; gm/exec: everything.
 *  Only tasks the caller can already see are ever counted. */
import { bad, forbidden } from "../http.js";
import { isTop, scope, subtree, canSeeTask, managesTask } from "../perms.js";

const ACTIVITY_LIMIT = 200;
const localDay = (iso) => (iso ? new Date(iso).toLocaleDateString("sv") : null);

function period(query) {
  const read = (name) => {
    const v = query.get(name);
    if (!v) return null;
    const d = /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad("تاريخ غير صالح");
    return v;
  };
  const from = read("from"), to = read("to");
  if (from && to && from > to) throw bad("بداية الفترة بعد نهايتها");
  return { from, to, has: (day) => (!from || day >= from) && (!to || day <= to) };
}

const empty = () => ({ assigned: 0, done: 0, done_on_time: 0, done_with_due: 0, overdue: 0, open: 0, in_progress: 0 });

function count(stats, task, today) {
  stats.assigned++;
  if (task.status === "done") {
    stats.done++;
    if (task.due_date) {
      stats.done_with_due++;
      if (localDay(task.completed_at) <= task.due_date) stats.done_on_time++;
    }
  } else {
    stats.open++;
    if (task.due_date && task.due_date < today) stats.overdue++;
    else if (task.status === "progress") stats.in_progress++;
  }
}

const ratio = (part, whole) => (whole ? Math.round((100 * part) / whole) : null);
const rates = (s) => ({ ...s, completion_pct: ratio(s.done, s.assigned), on_time_pct: ratio(s.done_on_time, s.done_with_due) });

function report(db, user, query) {
  const { from, to, has } = period(query);
  const top = isTop(user);
  const mine = scope(db, user);
  const unitNames = new Map();
  const units = db.prepare("select id,name,parent_id,kind,archived from units order by rowid").all();
  for (const u of units) unitNames.set(u.id, u.name);

  const people = new Map(db.prepare("select id,name,unit_id,active from users order by name").all()
    .filter((p) => top || p.id === user.id || mine.has(p.unit_id))
    .map((p) => [p.id, { ...p, stats: empty() }]));
  const unitRows = new Map(units.filter((u) => top || mine.has(u.id)).map((u) => [u.id, { ...u, stats: empty() }]));

  const assignees = new Map();
  for (const a of db.prepare("select task_id,user_id from task_assignees").all()) {
    if (!assignees.has(a.task_id)) assignees.set(a.task_id, []);
    assignees.get(a.task_id).push(a.user_id);
  }

  const today = new Date().toLocaleDateString("sv");
  const summary = empty();
  // optional filters only narrow what the caller may already count
  const onlyUnit = query.get("unit"), member = query.get("member");
  const under = onlyUnit ? new Set(subtree(db, onlyUnit)) : null;
  const statuses = { done: 0, progress: 0, notstarted: 0, delayed: 0 };
  const priorities = { urgent: 0, high: 0, medium: 0, low: 0 };
  const nextWeek = new Date();
  nextWeek.setDate(nextWeek.getDate() + 7);
  const soon = nextWeek.toLocaleDateString("sv");
  let dueSoon = 0;
  // archived work that was finished stays on the record; archived unfinished work was dropped
  for (const task of db.prepare("select * from tasks where approval='approved' and (archived=0 or status='done')").all()) {
    if (!has(task.due_date || localDay(task.completed_at) || localDay(task.created_at))) continue;
    const who = (assignees.get(task.id) ?? []).filter((id) => people.has(id));
    const unit = unitRows.get(task.unit_id);
    if (!(top || unit || who.length) || !canSeeTask(db, user, task)) continue;
    if (under && !under.has(task.unit_id)) continue;
    if (member && !(assignees.get(task.id) ?? []).includes(member)) continue;
    const late = task.status !== "done" && task.due_date && task.due_date < today;
    statuses[late ? "delayed" : task.status]++;
    priorities[task.priority]++;
    if (task.status !== "done" && task.due_date >= today && task.due_date <= soon) dueSoon++;
    count(summary, task, today);
    if (unit) count(unit.stats, task, today);
    for (const id of who) count(people.get(id).stats, task, today);
  }

  return {
    from, to,
    scope: top ? "all" : mine.size ? "scope" : "self",
    summary: rates(summary),
    statuses, priorities, due_soon: dueSoon,
    // filter choices, never narrowed by the filters themselves
    unit_options: units.filter((u) => unitRows.has(u.id)).map(({ id, name, parent_id, kind, archived }) => ({ id, name, parent_id, kind, archived })),
    members: [...people.values()].filter((p) => p.active).map((p) => ({ id: p.id, name: p.name })),
    people: [...people.values()].filter((p) => p.active || p.stats.assigned)
      .filter((p) => (!member || p.id === member) && (!under || under.has(p.unit_id) || p.stats.assigned))
      .map((p) => ({ id: p.id, name: p.name, unit_id: p.unit_id, unit: unitNames.get(p.unit_id) ?? "", ...rates(p.stats) })),
    units: [...unitRows.values()].filter((u) => (member ? u.stats.assigned : !u.archived || u.stats.assigned))
      .filter((u) => !under || under.has(u.id))
      .map((u) => ({ id: u.id, name: u.name, parent_id: u.parent_id, kind: u.kind, ...rates(u.stats) })),
  };
}

function activity(db, user, query) {
  const top = isTop(user);
  if (!top && !scope(db, user).size) throw forbidden();
  const { has } = period(query);
  const visible = new Map();
  const task = db.prepare("select * from tasks where id=?");
  const sees = (id) => {
    if (!visible.has(id)) {
      const row = id && task.get(id);
      visible.set(id, !!row && managesTask(db, user, row));
    }
    return visible.get(id);
  };
  const rows = db.prepare(
    `select a.id,a.task_id,a.user_id,a.action,a.detail,a.created_at,t.code,t.title,u.name as user
     from activity a left join tasks t on t.id=a.task_id join users u on u.id=a.user_id order by a.id desc`,
  );
  const items = [];
  for (const row of rows.iterate()) {
    if (!has(localDay(row.created_at)) || !(top || sees(row.task_id))) continue;
    items.push(row);
    if (items.length === ACTIVITY_LIMIT) break;
  }
  return { items };
}

// a cell a spreadsheet would run as a formula gets a leading quote
const neutralise = (v) => (/^[=+\-@\t\r]/.test(v) ? "'" + v : v);
const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const HEADERS = {
  ar: ["النوع", "الاسم", "الوحدة", "المسندة", "المنجزة", "المنجزة في موعدها", "المتأخرة", "المفتوحة", "نسبة الإنجاز", "نسبة الالتزام بالموعد"],
  en: ["type", "name", "unit", "assigned", "done", "done_on_time", "overdue", "open", "completion_pct", "on_time_pct"],
};

function csv(data, en) {
  const line = (cells) => cells.map((c) => quote(neutralise(String(c ?? "")))).join(",");
  const row = (type, name, unit, s) => line([type, name, unit, s.assigned, s.done, s.done_on_time, s.overdue, s.open, s.completion_pct, s.on_time_pct]);
  return "\uFEFF" + [
    line(HEADERS[en ? "en" : "ar"]),
    ...data.people.map((p) => row(en ? "person" : "شخص", p.name, p.unit, p)),
    ...data.units.map((u) => row(en ? "unit" : "وحدة", u.name, u.name, u)),
  ].join("\r\n") + "\r\n";
}

export default function (router, db) {
  router.add("GET", "/api/reports", ({ user, query }) => report(db, user, query));
  router.add("GET", "/api/reports/activity", ({ user, query }) => activity(db, user, query));
  router.add("GET", "/api/reports.csv", ({ res, user, query }) => {
    const body = csv(report(db, user, query), query.get("lang") === "en");
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="report.csv"',
      "Cache-Control": "no-store",
    });
    res.end(body);
  });
}
