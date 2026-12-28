import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb, newId, now } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { progressOf, trackOf, weighted } from "../public/js/pages/plan-math.js";

const db = openDb(":memory:");
const server = createApp(db);
const hash = hashPassword("password123");
const office = db.prepare("select id from units where kind='office'").get().id;
const unit = (name, parent, kind) => {
  const id = newId();
  db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, parent, kind);
  return id;
};
const circle = unit("Circle", office, "circle");
const dept = unit("Dept", circle, "department");
const sec = unit("Sec", dept, "section");
const sibling = unit("Sibling", dept, "section");
const other = unit("Other", office, "department");
const U = {}, C = {};
const YEAR = new Date().getFullYear();
let base;

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: C[who] ?? "", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}
const ok = async (...args) => {
  const r = await call(...args);
  assert.equal(r.status, 200, r.body.error);
  return r.body;
};
const status = async (code, ...args) => assert.equal((await call(...args)).status, code, args.slice(0, 3).join(" "));
const objective = async (who, input = {}) => (await ok(who, "POST", "/api/plan/objectives", { year: YEAR, title: "Goal", unit_id: sec, ...input })).id;
const listed = async (who, year = YEAR, extra = "") => (await ok(who, "GET", `/api/plan?year=${year}${extra}`)).objectives;
const find = async (who, id) => (await listed(who)).find((o) => o.id === id);
const task = async (who, input) => (await ok(who, "POST", "/api/tasks", { title: "t", unit_id: sec, ...input })).id;

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["exec", "exec", office, 0], ["head", "member", dept, 1], ["a", "member", sec, 0],
    ["sib", "member", sibling, 0], ["out", "member", other, 0], ["otherhead", "member", other, 1]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`, n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`, password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
});
after(() => { server.closeAllConnections(); server.close(); });

test("arithmetic: progress basis, track and weighting", () => {
  const t = (pct, extra = {}) => ({ pct, approval: "approved", archived: 0, ...extra });
  assert.deepEqual(progressOf([t(20), t(40), t(100, { archived: 1 }), t(100, { approval: "pending" })], [{ done: true }]), { progress: 30, basis: "tasks" });
  assert.deepEqual(progressOf([t(100, { archived: 1 })], [{ done: true }, { done: false }]), { progress: 50, basis: "milestones" });
  assert.deepEqual(progressOf([], []), { progress: 0, basis: "none" });
  assert.equal(trackOf(2026, null, 0, "2025-06-01").track, "upcoming");
  assert.deepEqual(trackOf(2026, null, 45, "2026-07-02"), { expected: 50, track: "on" });
  assert.equal(trackOf(2026, null, 30, "2026-07-02").track, "off");
  assert.equal(trackOf(2026, "2026-03-01", 95, "2026-03-02").track, "off");
  assert.equal(trackOf(2026, "2026-03-01", 100, "2026-12-01").track, "done");
  assert.equal(weighted([{ weight: 3, progress: 100 }, { weight: 1, progress: 0 }], "progress"), 75);
  assert.equal(weighted([], "progress"), 0);
});

test("signed-out callers get nothing", async () => {
  await status(401, "nobody", "GET", "/api/plan");
  await status(401, "nobody", "POST", "/api/plan/objectives", {});
});

test("only gm, exec and heads in scope create or edit", async () => {
  await status(403, "a", "POST", "/api/plan/objectives", { year: YEAR, title: "x", unit_id: sec });
  for (const unit_id of [other, circle, office]) await status(403, "head", "POST", "/api/plan/objectives", { year: YEAR, title: "x", unit_id });
  await objective("gm", { unit_id: office });
  await objective("exec", { unit_id: other });
  const id = await objective("head", { owner_id: U.a, weight: 2 });
  assert.equal((await find("a", id)).can.manage, false);
  assert.equal((await find("head", id)).can.manage, true);
  await status(403, "a", "PATCH", `/api/plan/objectives/${id}`, { title: "mine" });
  await status(403, "a", "PATCH", `/api/plan/objectives/${id}`, { archived: true });
  await status(403, "head", "PATCH", `/api/plan/objectives/${id}`, { unit_id: other });
  await status(403, "head", "POST", "/api/plan/objectives", { year: YEAR, title: "x", unit_id: sec, owner_id: U.out });
  await status(400, "gm", "PATCH", `/api/plan/objectives/${id}`, { owner_id: U.out });
  await status(400, "gm", "PATCH", `/api/plan/objectives/${id}`, { weight: 0 });
  await status(400, "gm", "PATCH", `/api/plan/objectives/${id}`, { due_date: `${YEAR + 1}-01-01` });
  await status(400, "gm", "PATCH", `/api/plan/objectives/${id}`, { title: "  " });
  const after = await find("gm", id);
  assert.deepEqual([after.title, after.unit_id, after.owner_id, after.weight], ["Goal", sec, U.a, 2]);
  assert.equal((await ok("a", "GET", "/api/plan")).can.create, false);
  assert.equal((await ok("head", "GET", "/api/plan")).can.create, true);
});

test("visibility: office, own unit, units above and scope; hidden ones are 404 everywhere", async () => {
  const year = 2031;
  const ids = {};
  for (const [name, unit_id] of Object.entries({ office, circle, dept, sec, sibling, other })) {
    ids[name] = await objective("gm", { year, unit_id, title: name, milestones: [{ title: "m", quarter: 1 }] });
  }
  const names = async (who) => (await listed(who, year)).map((o) => o.title).sort();
  assert.deepEqual(await names("gm"), ["circle", "dept", "office", "other", "sec", "sibling"]);
  assert.deepEqual(await names("exec"), await names("gm"));
  assert.deepEqual(await names("head"), ["circle", "dept", "office", "sec", "sibling"]);
  assert.deepEqual(await names("a"), ["circle", "dept", "office", "sec"]);
  assert.deepEqual(await names("out"), ["office", "other"]);
  // years of hidden objectives are not revealed either
  await objective("gm", { year: 2044, unit_id: other });
  assert.ok(!(await ok("a", "GET", "/api/plan")).years.includes(2044));

  const hidden = (await listed("gm", year)).find((o) => o.id === ids.other);
  const milestone = hidden.milestones[0].id;
  const t = await task("gm", {});
  for (const who of ["a", "head"]) {
    await status(404, who, "PATCH", `/api/plan/objectives/${ids.other}`, { title: "x" });
    await status(404, who, "POST", `/api/plan/objectives/${ids.other}/milestones`, { title: "x", quarter: 1 });
    await status(404, who, "PATCH", `/api/plan/milestones/${milestone}`, { done: true });
    await status(404, who, "DELETE", `/api/plan/milestones/${milestone}`);
    await status(404, who, "POST", `/api/plan/objectives/${ids.other}/tasks`, { task_id: t });
    await status(404, who, "DELETE", `/api/plan/objectives/${ids.other}/tasks/${t}`);
  }
  // visible but not managed
  await status(403, "head", "PATCH", `/api/plan/objectives/${ids.circle}`, { title: "x" });
  await status(403, "head", "POST", `/api/plan/objectives/${ids.office}/tasks`, { task_id: t });
  const own = (await listed("a", year)).find((o) => o.id === ids.sec).milestones[0].id;
  await status(403, "a", "PATCH", `/api/plan/milestones/${own}`, { done: true });
  await status(403, "a", "DELETE", `/api/plan/milestones/${own}`);
});

test("milestones drive progress when there are no tasks", async () => {
  const id = await objective("head", { milestones: [{ title: "one", quarter: 2 }] });
  const second = (await ok("head", "POST", `/api/plan/objectives/${id}/milestones`, { title: "two", quarter: 1 })).id;
  await status(400, "head", "POST", `/api/plan/objectives/${id}/milestones`, { title: "bad", quarter: 5 });
  await status(400, "head", "PATCH", `/api/plan/milestones/${second}`, { done: "yes" });
  await ok("head", "PATCH", `/api/plan/milestones/${second}`, { done: true });
  let o = await find("a", id);
  assert.deepEqual([o.progress, o.basis, o.milestones.map((m) => m.title)], [50, "milestones", ["two", "one"]]);
  await ok("head", "DELETE", `/api/plan/milestones/${second}`);
  o = await find("a", id);
  assert.deepEqual([o.progress, o.milestones.length], [0, 1]);
});

test("linked tasks: need management and sight; hidden tasks count but are never listed", async () => {
  const id = await objective("gm", { unit_id: office, title: "shared" });
  const open = await task("head", { title: "open task", pct: 20, assignees: [{ user_id: U.a }] });
  const secret = await task("gm", { title: "SECRET-TITLE", unit_id: other, pct: 80 });
  await status(403, "head", "POST", `/api/plan/objectives/${id}/tasks`, { task_id: open });
  const mine = await objective("head");
  await status(403, "a", "POST", `/api/plan/objectives/${mine}/tasks`, { task_id: open });
  await status(404, "head", "POST", `/api/plan/objectives/${mine}/tasks`, { task_id: secret });
  await status(404, "head", "POST", `/api/plan/objectives/${mine}/tasks`, { task_id: newId() });
  await status(404, "head", "POST", `/api/plan/objectives/${mine}/tasks`, {});
  await ok("gm", "POST", `/api/plan/objectives/${id}/tasks`, { task_id: open });
  await ok("gm", "POST", `/api/plan/objectives/${id}/tasks`, { task_id: secret });
  await ok("gm", "POST", `/api/plan/objectives/${id}/tasks`, { task_id: secret });

  const forA = await ok("a", "GET", "/api/plan");
  const seen = forA.objectives.find((o) => o.id === id);
  assert.deepEqual([seen.progress, seen.basis, seen.tasks.map((t) => t.id)], [50, "tasks", [open]]);
  const raw = JSON.stringify(forA);
  assert.ok(!raw.includes("SECRET-TITLE") && !raw.includes(secret));
  assert.equal((await find("gm", id)).tasks.length, 2);

  // unlinking needs sight of the task and management of the objective
  await ok("head", "POST", `/api/plan/objectives/${mine}/tasks`, { task_id: open });
  await status(404, "head", "DELETE", `/api/plan/objectives/${mine}/tasks/${secret}`);
  await status(403, "a", "DELETE", `/api/plan/objectives/${mine}/tasks/${open}`);

  // archived tasks stop counting and cannot be newly linked
  await ok("gm", "PATCH", `/api/tasks/${secret}`, { archived: true });
  assert.equal((await find("a", id)).progress, 20);
  await status(400, "gm", "POST", `/api/plan/objectives/${mine}/tasks`, { task_id: secret });
  await ok("gm", "DELETE", `/api/plan/objectives/${id}/tasks/${open}`);
  assert.equal((await find("gm", id)).basis, "none");
});

test("archiving hides the objective and freezes it", async () => {
  const id = await objective("head", { title: "old", milestones: [{ title: "m", quarter: 1 }] });
  const milestone = (await find("head", id)).milestones[0].id;
  await ok("head", "PATCH", `/api/plan/objectives/${id}`, { archived: true });
  assert.equal(await find("head", id), undefined);
  assert.ok((await listed("head", YEAR, "&archived=1")).some((o) => o.id === id));
  await status(400, "head", "PATCH", `/api/plan/milestones/${milestone}`, { done: true });
  await status(400, "head", "POST", `/api/plan/objectives/${id}/milestones`, { title: "n", quarter: 1 });
  await ok("head", "PATCH", `/api/plan/objectives/${id}`, { archived: false });
  assert.ok(await find("head", id));
  await status(400, "head", "GET", "/api/plan?year=abc");
});
