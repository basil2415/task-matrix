import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { openDb, newId, now } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { managed } from "../update.js";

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
const get = async (who, id) => (await call(who, "GET", "/api/tasks")).body.tasks.find((t) => t.id === id);
const make = async (who, input) => {
  const r = await call(who, "POST", "/api/tasks", { title: "t", unit_id: sec, ...input });
  assert.equal(r.status, 200, r.body.error);
  return r.body.id;
};
const patch = (who, id, body) => call(who, "PATCH", `/api/tasks/${id}`, body);
const list = (...names) => names.map((n) => ({ user_id: U[n] }));

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["head", "member", dept, 1], ["a", "member", sec, 0],
    ["otherhead", "member", other, 1], ["out", "member", other, 0]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`, n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`, password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
});
after(() => { server.closeAllConnections(); server.close(); });

test("a head listed anywhere among the assignees starts pending", async () => {
  const id = await make("head", { assignees: list("a", "head") });
  assert.equal((await get("head", id)).approval, "pending");
  assert.equal((await call("head", "POST", `/api/tasks/${id}/decide`, { approve: true })).status, 403);
});

test("a head cannot add themselves to their own approved task without a new approval", async () => {
  for (const assignees of [[], list("a")]) {
    const id = await make("head", { assignees });
    assert.equal((await patch("head", id, { assignees: list("a", "head") })).status, 200);
    const t = await get("head", id);
    assert.equal(t.approval, "pending");
    assert.equal(t.requested_by, U.head);
    assert.equal(t.can.decide, false);
  }
  const started = await make("head", { assignees: list("a"), pct: 30 });
  assert.equal((await patch("head", started, { assignees: list("a", "head") })).status, 403);
  // work handed down from above is already approved
  const fromGm = await make("gm", { assignees: list("a") });
  assert.equal((await patch("head", fromGm, { assignees: list("a", "head") })).status, 200);
  assert.equal((await get("head", fromGm)).approval, "approved");
});

test("a head cannot approve a proposal after adding themselves to it", async () => {
  const id = await make("a", {});
  assert.equal((await patch("head", id, { assignees: list("a", "head") })).status, 200);
  assert.equal((await call("head", "POST", `/api/tasks/${id}/decide`, { approve: true })).status, 403);
});

test("a shared unit's head cannot take over a pending task to approve it", async () => {
  const id = await make("gm", { assignees: list("a") });
  db.prepare("update tasks set approval='pending', requested_by=? where id=?").run(U.a, id);
  db.prepare("insert into task_units(task_id,unit_id) values(?,?)").run(id, other);
  assert.equal((await patch("otherhead", id, { unit_id: other })).status, 403);
});

test("an over-long login name is refused before it is remembered", async () => {
  const r = await call("nobody", "POST", "/api/login", { email: "x".repeat(10000), password: "p" });
  assert.equal(r.status, 400);
});

test("the new password must differ from the current one", async () => {
  const r = await call("out", "POST", "/api/password", { current: "password123", next: "password123" });
  assert.equal(r.status, 400);
});

test("updater refuses names Windows would rewrite", () => {
  for (const p of ["server/.. /data/app.db", "server/.../x.js", "server/x.js:stream", "server/C:/x", "server/x.js.", "public/a /b"]) {
    assert.equal(managed(p), false, p);
  }
  assert.equal(managed("server/routes/tasks.js"), true);
});

test("static paths cannot leave public/", async () => {
  const port = server.address().port;
  for (const path of ["/../server/db.js", "/..%5cserver%5cdb.js", "/..\\server\\db.js", "/%2e%2e/server/db.js", "/C:/Windows/win.ini", "//server/db.js", "/..%2fserver%2fdb.js"]) {
    const status = await new Promise((done) => request({ port, path }, (res) => { res.resume(); done(res.statusCode); }).end());
    assert.ok(status === 404 || status === 500, `${path} -> ${status}`);
  }
});
