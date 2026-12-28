import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb, newId, now } from "../server/db.js";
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
const other = unit("Other", office, "department");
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
const get = async (who, id, archived = 0) => (await call(who, "GET", `/api/tasks?archived=${archived}`)).body.tasks.find((t) => t.id === id);
const make = async (who, input) => {
  const r = await call(who, "POST", "/api/tasks", { title: "t", unit_id: sec, ...input });
  assert.equal(r.status, 200, r.body.error);
  return r.body.id;
};
const patch = (who, id, body) => call(who, "PATCH", `/api/tasks/${id}`, body);
const who = (...names) => names.map((n) => ({ user_id: U[n] }));

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["head", "member", dept, 1], ["a", "member", sec, 0],
    ["b", "member", sec, 0], ["out", "member", other, 0], ["otherHead", "member", other, 1]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`.toLowerCase(), n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`.toLowerCase(), password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
});
after(() => server.close());

test("create, visibility and permission refusals", async () => {
  const id = await make("head", { assignees: who("a") });
  const t = await get("a", id);
  assert.match(t.code, /^T-[A-Z0-9]{6}$/);
  assert.equal(t.approval, "approved");
  assert.equal(t.owner_id, U.a);
  assert.deepEqual(t.can, { edit: false, manage: false, decide: false, complete: true, purge: false });
  assert.equal(await get("out", id), undefined);
  assert.equal((await patch("out", id, { title: "x" })).status, 404);
  assert.equal((await call("out", "GET", `/api/tasks/${id}/comments`)).status, 404);
  assert.equal((await call("out", "POST", `/api/tasks/${id}/comments`, { body: "hi" })).status, 404);
  assert.equal((await patch("a", id, { title: "x" })).status, 403);
  assert.equal((await patch("a", id, { archived: true })).status, 403);
  assert.equal((await patch("b", id, { status: "progress" })).status, 403);
  assert.equal((await patch("a", id, { status: "progress" })).status, 200);
  assert.equal((await call("head", "POST", "/api/tasks", { title: "x", unit_id: other })).status, 403);
  assert.equal((await call("head", "POST", "/api/tasks", { title: "x", unit_id: sec, assignees: who("out") })).status, 403);
  assert.equal((await patch("head", id, { unit_id: other })).status, 403);
  assert.equal((await call("head", "POST", "/api/tasks", { title: " ", unit_id: sec })).status, 400);
  assert.equal((await patch("head", id, { due_date: "2026-02-30" })).status, 400);
});

test("proposal, approval and locked requester", async () => {
  const id = await make("a", { assignees: who("b"), units: [other] });
  let t = await get("a", id);
  assert.equal(t.approval, "pending");
  assert.deepEqual([t.owner_id, t.assignees.map((x) => x.user_id), t.units, t.requested_by], [U.a, [U.a], [], U.a]);
  assert.equal((await patch("a", id, { status: "progress" })).status, 403);
  assert.equal((await call("a", "POST", `/api/tasks/${id}/share`, { done: true })).status, 403);
  assert.equal((await patch("head", id, { status: "done" })).status, 400);
  assert.equal((await call("a", "POST", `/api/tasks/${id}/decide`, { approve: true })).status, 403);
  assert.equal((await call("otherHead", "POST", `/api/tasks/${id}/decide`, { approve: true })).status, 404);
  assert.equal((await call("head", "POST", `/api/tasks/${id}/decide`, { approve: false })).status, 400);
  assert.equal((await call("head", "POST", `/api/tasks/${id}/decide`, { approve: false, reason: "no" })).status, 200);
  t = await get("a", id);
  assert.deepEqual([t.approval, t.rejection_reason, t.can.complete], ["rejected", "no", false]);
  assert.equal((await patch("a", id, { title: "again" })).status, 403);
  const own = await make("head", { assignees: who("head") });
  assert.equal((await get("head", own)).approval, "pending");
  assert.equal((await get("head", own)).can.decide, false);
  assert.equal((await patch("head", own, { title: "x" })).status, 403);
});

test("shares, weights and status transitions", async () => {
  const id = await make("head", { assignees: [{ user_id: U.a, weight: 2 }, { user_id: U.b, weight: 1 }] });
  const share = (n, done) => call(n, "POST", `/api/tasks/${id}/share`, { done });
  assert.equal((await share("head", true)).status, 403);
  await share("a", true);
  let t = await get("head", id);
  assert.deepEqual([t.pct, t.status], [67, "progress"]);
  await share("b", true);
  t = await get("head", id);
  assert.deepEqual([t.pct, t.status, !!t.completed_at], [100, "done", true]);
  await share("b", false);
  t = await get("head", id);
  assert.deepEqual([t.pct, t.status, t.completed_at, t.assignees.map((x) => x.done)], [67, "progress", null, [true, false]]);

  await patch("head", id, { status: "done" });
  t = await get("head", id);
  assert.deepEqual([t.pct, t.assignees.map((x) => x.done)], [100, [true, true]]);
  await patch("head", id, { status: "progress", pct: 100 });
  t = await get("head", id);
  assert.deepEqual([t.pct, t.status, t.completed_at, t.assignees.map((x) => x.done)], [0, "progress", null, [false, false]]);
  await patch("a", id, { pct: 40, status: "notstarted" });
  assert.equal((await get("head", id)).status, "progress");
  await patch("a", id, { status: "notstarted" });
  assert.equal((await get("head", id)).pct, 0);

  await share("a", true);
  await patch("head", id, { assignees: [{ user_id: U.a, weight: 2 }, { user_id: U.head }] });
  assert.deepEqual((await get("head", id)).assignees.map((x) => x.done), [true, false]);
});

test("dependencies block completion and cannot cycle", async () => {
  const first = await make("gm", {});
  const second = await make("gm", { deps: [first], assignees: who("a", "b") });
  assert.equal((await patch("gm", first, { deps: [second] })).status, 400);
  assert.equal((await patch("gm", first, { deps: [first] })).status, 400);
  assert.equal((await patch("gm", second, { status: "done", title: "changed" })).status, 400);
  assert.equal((await get("gm", second)).title, "t", "refused update is atomic");
  await call("a", "POST", `/api/tasks/${second}/share`, { done: true });
  assert.equal((await call("b", "POST", `/api/tasks/${second}/share`, { done: true })).status, 400);
  assert.equal((await get("gm", second)).pct, 50);
  const hidden = await make("gm", { unit_id: other });
  assert.equal((await call("head", "POST", "/api/tasks", { title: "x", unit_id: sec, deps: [hidden] })).status, 404);
  await patch("gm", first, { status: "done" });
  assert.equal((await patch("gm", second, { status: "done" })).status, 200);
});

test("archive, delete, comments and activity", async () => {
  const id = await make("head", { assignees: who("a"), units: [other] });
  assert.equal((await patch("otherHead", id, { notes: "shared heads manage" })).status, 200);
  assert.equal((await call("out", "POST", `/api/tasks/${id}/comments`, { body: "hi" })).status, 200);
  assert.equal((await call("gm", "DELETE", `/api/tasks/${id}`)).status, 400);
  await patch("head", id, { archived: true });
  assert.equal(await get("head", id), undefined);
  assert.equal((await get("gm", id, 1)).can.purge, true);
  assert.equal((await patch("a", id, { status: "progress" })).status, 403);
  const log = (await call("a", "GET", `/api/tasks/${id}/comments`)).body;
  assert.equal(log.comments[0].body, "hi");
  assert.deepEqual(log.activity.map((x) => x.action), ["create", "update", "archive"]);
  assert.equal((await call("head", "DELETE", `/api/tasks/${id}`)).status, 403);
  assert.equal((await call("gm", "DELETE", `/api/tasks/${id}`)).status, 200);
  assert.equal(await get("gm", id, 1), undefined);
});
