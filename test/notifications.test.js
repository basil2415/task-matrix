import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb, newId, now } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";

const db = openDb(":memory:");
const server = createApp(db);
const hash = hashPassword("password123");
const office = db.prepare("select id from units where kind='office'").get().id;
const unit = (name, kind) => {
  const id = newId();
  db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, office, kind);
  return id;
};
const dept = unit("Dept", "department");
const other = unit("Other", "department");
const U = {}, C = {};
let base;

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: C[who] ?? "", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const ok = async (who, method, path, body) => {
  const r = await call(who, method, path, body);
  assert.equal(r.status, 200, r.body.error);
  return r.body;
};
const inbox = async (who) => (await ok(who, "GET", "/api/notifications")).items;
const kinds = async (who) => (await inbox(who)).map((n) => n.kind).reverse();
const reset = () => db.exec("delete from notifications");
const make = async (who, input) => (await ok(who, "POST", "/api/tasks", { title: "t", unit_id: dept, ...input })).id;
const people = (...names) => names.map((n) => ({ user_id: U[n] }));

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["head", "member", dept, 1], ["a", "member", dept, 0],
    ["b", "member", dept, 0], ["out", "member", other, 0], ["otherHead", "member", other, 1]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`.toLowerCase(), n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`.toLowerCase(), password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
});
after(() => server.close());

test("assignment notifies only newly assigned people, never the actor", async () => {
  reset();
  const id = await make("gm", { title: "Budget", assignees: people("a", "gm") });
  assert.deepEqual(await kinds("a"), ["assigned"]);
  assert.match((await inbox("a"))[0].title, /Budget/);
  assert.deepEqual(await kinds("gm"), []);
  await ok("gm", "PATCH", `/api/tasks/${id}`, { assignees: people("a", "gm", "b") });
  assert.deepEqual(await kinds("a"), ["assigned"]);
  assert.deepEqual(await kinds("b"), ["assigned"]);
  assert.deepEqual(await kinds("out"), []);
});

test("proposal reaches the unit's managers, the decision reaches the requester", async () => {
  reset();
  const id = await make("a", {});
  assert.deepEqual(await kinds("head"), ["proposal"]);
  assert.deepEqual(await kinds("gm"), ["proposal"]);
  assert.deepEqual(await kinds("otherHead"), []);
  assert.deepEqual(await kinds("b"), []);
  await ok("head", "POST", `/api/tasks/${id}/decide`, { approve: true });
  assert.deepEqual(await kinds("a"), ["decision"]);
});

test("assignees of a pending task hear of it on approval", async () => {
  reset();
  const id = await make("head", { assignees: people("head", "a") });
  assert.deepEqual(await kinds("a"), []);
  await ok("gm", "POST", `/api/tasks/${id}/decide`, { approve: true });
  assert.deepEqual(await kinds("a"), ["assigned"]);
  assert.deepEqual(await kinds("head"), ["decision"]);
});

test("comments go to the other assignees; completion goes to the creator", async () => {
  const id = await make("head", { assignees: people("a", "b") });
  reset();
  await ok("a", "POST", `/api/tasks/${id}/comments`, { body: "secret words" });
  assert.deepEqual(await kinds("a"), []);
  assert.deepEqual(await kinds("b"), ["comment"]);
  assert.ok(!(await inbox("b"))[0].title.includes("secret"));
  assert.equal((await call("out", "POST", `/api/tasks/${id}/comments`, { body: "x" })).status, 404);
  await ok("a", "POST", `/api/tasks/${id}/share`, { done: true });
  assert.deepEqual(await kinds("head"), []);
  await ok("b", "POST", `/api/tasks/${id}/share`, { done: true });
  assert.deepEqual(await kinds("head"), ["done"]);

  const second = await make("head", { assignees: people("a") });
  reset();
  await ok("a", "PATCH", `/api/tasks/${second}`, { status: "done" });
  assert.deepEqual(await kinds("head"), ["done"]);
});

test("people who cannot see the task are not told", async () => {
  const id = await make("gm", { assignees: people("a") });
  db.prepare("update tasks set created_by=? where id=?").run(U.out, id);
  reset();
  await ok("a", "PATCH", `/api/tasks/${id}`, { status: "done" });
  assert.deepEqual(await kinds("out"), []);
});

test("count and read are limited to one's own notices", async () => {
  reset();
  await make("head", { assignees: people("a", "b") });
  await make("head", { assignees: people("a") });
  const unread = async (who) => (await ok(who, "GET", "/api/notifications/count")).unread;
  assert.equal(await unread("a"), 2);
  const [first] = await inbox("a");
  assert.equal(first.link, "#matrix");
  assert.equal((await call("b", "POST", "/api/notifications/read", { id: first.id })).status, 404);
  assert.equal((await call("a", "POST", "/api/notifications/read", { id: "1" })).status, 400);
  await ok("a", "POST", "/api/notifications/read", { id: first.id });
  assert.equal(await unread("a"), 1);
  await ok("a", "POST", "/api/notifications/read", {});
  assert.equal(await unread("a"), 0);
  assert.equal(await unread("b"), 1);
  assert.equal((await call("nobody", "GET", "/api/notifications")).status, 401);
});

test("reminders: own unfinished tasks that are overdue or due within 3 days", async () => {
  db.exec("delete from tasks");
  const date = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("sv"); };
  for (const [title, n] of [["late", -1], ["today", 0], ["edge", 3], ["far", 4]]) await make("head", { title, due_date: date(n), assignees: people("a") });
  await make("head", { title: "finished", due_date: date(-1), status: "done", assignees: people("a") });
  const { reminders } = await ok("a", "GET", "/api/notifications");
  assert.deepEqual(reminders.map((r) => [r.title.split(" ")[0], r.kind]), [["late", "overdue"], ["today", "due_soon"], ["edge", "due_soon"]]);
  assert.deepEqual((await ok("b", "GET", "/api/notifications")).reminders, []);
});
