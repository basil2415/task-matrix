import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb, newId } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";

const db = openDb(":memory:");
const server = createApp(db);
const hash = hashPassword("password123");
const office = db.prepare("select id from units where kind='office'").get().id;
const unit = (name, parent, kind) => {
  const id = newId();
  db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, parent, kind);
  return id;
};
const dept = unit("Dept", office, "department");
const sec = unit("Sec", dept, "section");
const other = unit("=Other", office, "department");
const U = {}, C = {};
let base, seq = 0;

function task(title, unitId, people, { status = "notstarted", due = null, completed = null, approval = "approved", archived = 0 } = {}) {
  const id = newId(), at = "2026-03-01T12:00:00.000Z";
  db.prepare(`insert into tasks(id,code,title,unit_id,owner_id,status,due_date,approval,archived,created_by,created_at,updated_at,completed_at)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, "T-" + ++seq, title, unitId, U[people[0]] ?? null, status, due, approval, archived, U.gm, at, at, completed && completed + "T12:00:00.000Z");
  for (const p of people) db.prepare("insert into task_assignees(task_id,user_id) values(?,?)").run(id, U[p]);
  db.prepare("insert into activity(task_id,user_id,action,detail,created_at) values(?,?,'create',?,?)").run(id, U.gm, "", at);
  return id;
}
async function call(who, path) {
  const res = await fetch(base + path, { headers: { cookie: C[who] ?? "" } });
  const text = Buffer.from(await res.arrayBuffer()).toString("utf8");
  return { status: res.status, text, body: path.includes(".csv") ? null : JSON.parse(text) };
}
const stats = (r) => [r.assigned, r.done, r.done_on_time, r.overdue, r.open, r.completion_pct, r.on_time_pct];
const person = (r, n) => r.people.find((p) => p.id === U[n]);
const names = (r) => r.people.map((p) => p.name).sort();

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["head", "member", dept, 1], ["a", "member", sec, 0],
    ["b", "member", sec, 0], ["=cmd", "member", other, 0]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n.replace("=", "")}@x`, n, role, unitId, head, hash, "2026-01-01T00:00:00.000Z");
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n.replace("=", "")}@x`, password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
  task("on time", sec, ["a"], { status: "done", due: "2020-03-10", completed: "2020-03-10" });
  task("late done", sec, ["a", "b"], { status: "done", due: "2020-03-10", completed: "2020-03-11", archived: 1 });
  task("overdue", sec, ["a"], { due: "2020-04-01" });
  task("future", sec, ["b"], { due: "2099-01-01" });
  task("pending", sec, ["a"], { due: "2020-03-01", approval: "pending" });
  task("dropped", sec, ["a"], { due: "2020-03-01", archived: 1 });
  task("secret", other, ["=cmd"], { due: "2020-03-05" });
  // a person in the head's area doing work the head cannot see
  task("outside", other, ["a", "=cmd"], { due: "2020-03-06" });
});
after(() => server.close());

test("numbers for gm", async () => {
  const { body } = await call("gm", "/api/reports");
  assert.equal(body.scope, "all");
  assert.deepEqual(stats(body.summary), [6, 2, 1, 3, 4, 33, 50]);
  assert.deepEqual(stats(person(body, "a")), [4, 2, 1, 2, 2, 50, 50]);
  assert.deepEqual(stats(person(body, "head")), [0, 0, 0, 0, 0, null, null]);
  assert.equal(body.units.find((u) => u.id === sec).assigned, 4);
});

test("period filter and validation", async () => {
  const { body } = await call("gm", "/api/reports?from=2020-03-10&to=2020-04-01");
  assert.deepEqual(stats(body.summary), [3, 2, 1, 1, 1, 67, 50]);
  for (const q of ["from=2020-02-30", "to=abc", "from=2021-01-01&to=2020-01-01"]) {
    assert.equal((await call("gm", `/api/reports?${q}`)).status, 400, q);
    assert.equal((await call("gm", `/api/reports/activity?${q}`)).status, 400, q);
    assert.equal((await call("gm", `/api/reports.csv?${q}`)).status, 400, q);
  }
});

test("head sees only their scope, and no hidden tasks", async () => {
  const { body } = await call("head", "/api/reports");
  assert.equal(body.scope, "scope");
  assert.deepEqual(names(body), ["a", "b", "head"]);
  assert.deepEqual(body.units.map((u) => u.name).sort(), ["Dept", "Sec"]);
  assert.deepEqual(stats(body.summary), [4, 2, 1, 1, 2, 50, 50]);
  assert.equal(person(body, "a").assigned, 3);
});

test("member sees only their own scorecard", async () => {
  const { body } = await call("b", "/api/reports");
  assert.equal(body.scope, "self");
  assert.deepEqual(names(body), ["b"]);
  assert.deepEqual(body.units, []);
  assert.deepEqual(stats(body.summary), [2, 1, 0, 0, 1, 50, 0]);
});

test("activity log access", async () => {
  assert.equal((await call("a", "/api/reports/activity")).status, 403);
  assert.equal((await call("=cmd", "/api/reports/activity")).status, 403);
  const all = (await call("gm", "/api/reports/activity")).body.items;
  assert.equal(all.length, 8);
  assert.equal(all[0].title, "outside");
  const mine = (await call("head", "/api/reports/activity")).body.items;
  assert.equal(mine.length, 6);
  assert.ok(!mine.some((i) => ["secret", "outside"].includes(i.title)));
  assert.deepEqual((await call("gm", "/api/reports/activity?from=2027-01-01")).body.items, []);
  const add = db.prepare("insert into activity(task_id,user_id,action,created_at) values(?,?,'update',?)");
  for (let i = 0; i < 210; i++) add.run(all[0].task_id, U.gm, "2026-03-02T12:00:00.000Z");
  assert.equal((await call("gm", "/api/reports/activity")).body.items.length, 200);
  assert.equal((await call("head", "/api/reports/activity")).body.items.length, 6);
});

test("csv: BOM, formula safety, same scoping, sign-in required", async () => {
  for (const path of ["/api/reports", "/api/reports.csv", "/api/reports/activity"]) {
    assert.equal((await call("nobody", path)).status, 401, path);
  }
  const all = (await call("gm", "/api/reports.csv?lang=en")).text;
  assert.ok(all.startsWith("\uFEFFtype,name,unit,"));
  assert.ok(all.includes("person,'=cmd,'=Other,"));
  assert.ok(all.includes("unit,'=Other,'=Other,"));
  const own = (await call("a", "/api/reports.csv?lang=en")).text.trim().split("\r\n");
  assert.equal(own.length, 2);
  assert.ok(own[1].startsWith("person,a,Sec,4,2,1,2,2,50,50"));
  const head = (await call("head", "/api/reports.csv")).text;
  assert.ok(!head.includes("cmd") && !head.includes("Other"));
});


test("distributions and unit/member filters stay within the caller's scope", async () => {
  const all = (await call("gm", "/api/reports")).body;
  assert.deepEqual(all.statuses, { done: 2, progress: 0, notstarted: 1, delayed: 3 });
  assert.equal(Object.values(all.priorities).reduce((s, n) => s + n, 0), all.summary.assigned);
  assert.equal(all.due_soon, 0);

  const byUnit = (await call("gm", `/api/reports?unit=${dept}`)).body;
  assert.equal(byUnit.summary.assigned, 4);
  assert.deepEqual(byUnit.units.map((u) => u.name).sort(), ["Dept", "Sec"]);
  assert.equal(byUnit.unit_options.length, all.unit_options.length);
  assert.equal((await call("gm", `/api/reports?member=${U.b}`)).body.summary.assigned, 2);

  // a head cannot reach hidden work by naming its unit or its assignee
  assert.equal((await call("head", `/api/reports?unit=${other}`)).body.summary.assigned, 0);
  const outsider = (await call("head", `/api/reports?member=${U["=cmd"]}`)).body;
  assert.equal(outsider.summary.assigned, 0);
  assert.deepEqual(outsider.people, []);
  assert.ok(!outsider.unit_options.some((u) => u.id === other));
  assert.ok(!outsider.members.some((m) => m.id === U["=cmd"]));

  const self = (await call("b", `/api/reports?member=${U.a}`)).body;
  assert.equal(self.summary.assigned, 1); // only the task they share
  assert.deepEqual(self.unit_options, []);
  assert.deepEqual(self.members.map((m) => m.id), [U.b]);

  db.prepare("update tasks set status='progress', due_date=? where title='future'").run(new Date().toLocaleDateString("sv"));
  const soon = (await call("gm", "/api/reports")).body;
  assert.equal(soon.due_soon, 1);
  assert.equal(soon.summary.in_progress, 1);
});
