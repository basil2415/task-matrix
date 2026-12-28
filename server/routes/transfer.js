import { readJson, bad, notFound, HttpError } from "../http.js";
import { canSeeTask } from "../perms.js";
import { listTasks, taskJson, createTask, updateTask } from "./tasks.js";

const COLUMNS = ["code", "title", "unit", "shared_units", "assignees", "priority", "status", "pct", "start_date", "due_date", "notes"];
const SEP = "؛";
const MAX_ROWS = 2000;

// a cell a spreadsheet would run as a formula gets a leading quote; import removes exactly that one
const neutralise = (v) => (/^'*[=+\-@\t\r]/.test(v) ? "'" + v : v);
const restore = (v) => v.replace(/^'(?='*[=+\-@\t\r])/, "");
const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

export function parseCsv(src) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = src.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      rows.push([...row, cell]); row = []; cell = "";
    } else cell += c;
  }
  if (quoted) throw bad("ملف CSV غير صالح: علامة اقتباس غير مغلقة");
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

function directory(db) {
  const units = db.prepare("select id,name,archived from units").all();
  const users = db.prepare("select id,name,active from users").all();
  return {
    units, users,
    unitName: new Map(units.map((u) => [u.id, u.name])),
    userName: new Map(users.map((u) => [u.id, u.name])),
  };
}

/** a task as the text of its CSV cells */
const cellsOf = (task, dir) => ({
  code: task.code,
  title: task.title,
  unit: dir.unitName.get(task.unit_id) ?? "",
  shared_units: task.units.map((u) => dir.unitName.get(u)).join(SEP),
  assignees: task.assignees.map((a) => dir.userName.get(a.user_id)).join(SEP),
  priority: task.priority,
  status: task.status,
  pct: String(task.pct),
  start_date: task.start_date ?? "",
  due_date: task.due_date ?? "",
  notes: task.notes,
});

const names = (v) => [...new Set(v.split(SEP).map((s) => s.trim()).filter(Boolean))];
const comparable = (column, v) =>
  column === "shared_units" || column === "assignees" ? names(v).sort().join(SEP) : v.replace(/\r\n?/g, "\n").trim();

/** name -> id; ids already on the task win, so namesakes elsewhere do not make them ambiguous */
function lookup(name, current, all, label) {
  let hits = all.filter((x) => x.name.trim() === name && current.includes(x.id));
  if (!hits.length) hits = all.filter((x) => x.name.trim() === name && (x.active ?? !x.archived));
  if (!hits.length) throw bad(`${label} غير معروف: ${name}`);
  if (hits.length > 1) throw bad(`${label}: الاسم مكرر ولا يمكن تحديده: ${name}`);
  return hits[0].id;
}

/** turn the cells that differ from the existing task (all cells when creating) into task input */
function toInput(cells, task, dir) {
  const before = task && cellsOf(task, dir);
  const changed = (c) => cells[c] !== undefined && (!before || comparable(c, cells[c]) !== comparable(c, before[c]));
  const input = {};
  for (const c of ["title", "priority", "status"]) if (changed(c) && cells[c].trim()) input[c] = cells[c].trim();
  for (const c of ["start_date", "due_date"]) if (changed(c)) input[c] = cells[c].trim();
  if (changed("notes")) input.notes = cells.notes;
  if (changed("pct") && cells.pct.trim()) {
    const pct = Number(cells.pct.trim());
    if (pct !== task?.pct) input.pct = pct;
  }
  if (changed("unit") && cells.unit.trim()) input.unit_id = lookup(cells.unit.trim(), task ? [task.unit_id] : [], dir.units, "الوحدة");
  if (changed("shared_units")) input.units = names(cells.shared_units).map((n) => lookup(n, task?.units ?? [], dir.units, "الوحدة"));
  if (changed("assignees")) {
    const current = task?.assignees ?? [];
    input.assignees = names(cells.assignees).map((n) => {
      const id = lookup(n, current.map((a) => a.user_id), dir.users, "الشخص");
      const kept = current.find((a) => a.user_id === id);
      return { user_id: id, weight: kept?.weight ?? 1, note: kept?.note ?? "" };
    });
    // keep the present owner first so reordering names does not hand the task over
    input.assignees.sort((a, b) => (b.user_id === task?.owner_id) - (a.user_id === task?.owner_id));
  }
  return input;
}

function importRow(db, user, cells, dir) {
  const code = cells.code?.trim();
  const row = code ? db.prepare("select * from tasks where code=?").get(code) : null;
  if (!row) {
    createTask(db, user, toInput(cells, null, dir));
    return "created";
  }
  if (!canSeeTask(db, user, row)) throw notFound(`المهمة غير موجودة: ${code}`);
  const task = taskJson(db, user, row);
  const input = toInput(cells, task, dir);
  if (!Object.keys(input).length) return null;
  updateTask(db, user, row.id, input);
  return "updated";
}

/** same database, with each tx() turned into a savepoint so the caller can roll everything back */
const nested = (db) => {
  const map = { "begin immediate": "savepoint row", commit: "release row", rollback: "rollback to row; release row" };
  return { prepare: (sql) => db.prepare(sql), exec: (sql) => db.exec(map[sql] ?? sql) };
};

function importCsv(db, user, csv, dryRun) {
  const [head, ...rows] = parseCsv(csv);
  const header = (head ?? []).map((h) => h.trim().toLowerCase());
  if (!header.includes("code") && !header.includes("title")) throw bad("ترويسة الملف غير معروفة");
  const records = rows.map((values, i) => ({ values, row: i + 2 })).filter((r) => r.values.some((v) => v.trim()));
  if (records.length > MAX_ROWS) throw bad(`الحد الأقصى ${MAX_ROWS} صف`);

  const result = { created: 0, updated: 0, errors: [] };
  const target = dryRun ? nested(db) : db;
  const dir = directory(db);
  if (dryRun) db.exec("begin immediate");
  try {
    for (const { values, row } of records) {
      const cells = {};
      header.forEach((h, i) => { if (COLUMNS.includes(h)) cells[h] = restore(values[i] ?? ""); });
      try {
        const done = importRow(target, user, cells, dir);
        if (done) result[done]++;
      } catch (e) {
        if (e instanceof HttpError) result.errors.push({ row, message: e.message });
        else if (/constraint/i.test(e?.message)) result.errors.push({ row, message: "قيمة غير صالحة أو مكررة" });
        else throw e;
      }
    }
  } finally {
    if (dryRun) db.exec("rollback");
  }
  return result;
}

export default function (router, db) {
  router.add("GET", "/api/export.csv", ({ res, user, query }) => {
    const dir = directory(db);
    const lines = listTasks(db, user, query.get("archived") === "1").map((t) => {
      const cells = cellsOf(t, dir);
      return COLUMNS.map((c) => quote(neutralise(cells[c]))).join(",");
    });
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="tasks.csv"',
      "Cache-Control": "no-store",
    });
    res.end("\uFEFF" + [COLUMNS.join(","), ...lines].join("\r\n") + "\r\n");
  });

  router.add("POST", "/api/import", async ({ req, user }) => {
    const { csv, dryRun } = await readJson(req, 8 * 1024 * 1024);
    if (typeof csv !== "string") throw bad("ملف CSV مطلوب");
    return importCsv(db, user, csv, dryRun === true);
  });
}
