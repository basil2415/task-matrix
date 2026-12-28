import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { createApp } from "../server/app.js";
import { openDb, newId, now } from "../server/db.js";
import { hashPassword } from "../server/auth.js";

const PW = "password-123";
const HASH = hashPassword(PW);
let db, server, base, U, P, C;

function addUnit(name, parent, kind) {
  const id = newId();
  db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, parent, kind);
  return id;
}
function addUser(key, role, unit, head = 0) {
  const id = newId();
  db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
    .run(id, key + "@t.local", key, role, unit, head, HASH, now());
  return id;
}
const row = (id) => db.prepare("select * from users where id=?").get(id);
const unitRow = (id) => db.prepare("select * from units where id=?").get(id);

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(method === "GET" ? {} : { "Content-Type": "application/json" }), ...(who ? { Cookie: C[who] } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
async function login(key, password = PW) {
  return call(null, "POST", "/api/login", { email: key + "@t.local", password });
}
const is = async (status, who, method, path, body) => {
  const r = await call(who, method, path, body);
  assert.equal(r.status, status, `${who} ${method} ${path} ${JSON.stringify(body)} -> ${JSON.stringify(r.body)}`);
  return r.body;
};

beforeEach(async () => {
  server?.close();
  db = openDb(":memory:");
  const office = db.prepare("select id from units where kind='office'").get().id;
  U = { office };
  U.circle = addUnit("circle", office, "circle");
  U.dept = addUnit("dept", U.circle, "department");
  U.sect = addUnit("sect", U.dept, "section");
  U.other = addUnit("other", office, "circle");
  P = {
    gm: addUser("gm", "gm", office), exec: addUser("exec", "exec", office), exec2: addUser("exec2", "exec", U.sect),
    head: addUser("head", "member", U.circle, 1), peer: addUser("peer", "member", U.circle),
    sub: addUser("sub", "member", U.dept), leaf: addUser("leaf", "member", U.sect),
    outsider: addUser("outsider", "member", U.other),
  };
  server = createApp(db);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + server.address().port;
  C = {};
  for (const k of Object.keys(P)) C[k] = (await login(k)).cookie;
});
after(() => server.close());

test("directory: signed-in only, no email or hashes, open_count", async () => {
  await is(401, null, "GET", "/api/directory");
  const add = (status, archived) => {
    const id = newId();
    db.prepare("insert into tasks(id,code,title,unit_id,status,archived,created_by,created_at,updated_at) values(?,?,'x',?,?,?,?,?,?)")
      .run(id, id, U.dept, status, archived, P.gm, now(), now());
    db.prepare("insert into task_assignees(task_id,user_id) values(?,?)").run(id, P.sub);
  };
  add("progress", 0); add("notstarted", 0); add("done", 0); add("progress", 1);
  const d = await is(200, "leaf", "GET", "/api/directory");
  assert.equal(d.units.length, 5);
  const sub = d.users.find((u) => u.id === P.sub);
  assert.equal(sub.open_count, 2);
  assert.deepEqual(Object.keys(sub).sort(), ["active", "id", "is_head", "name", "open_count", "role", "unit_id"]);
});

test("user list: members refused, head sees scope only", async () => {
  await is(401, null, "GET", "/api/users");
  await is(403, "sub", "GET", "/api/users");
  const mine = await is(200, "head", "GET", "/api/users");
  assert.deepEqual(mine.users.map((u) => u.name).sort(), ["exec2", "head", "leaf", "peer", "sub"]);
  assert.ok(!("pass_hash" in mine.users[0]));
  assert.equal((await is(200, "exec", "GET", "/api/users")).users.length, 8);
});

test("plain member cannot change anything", async () => {
  const mk = { email: "n@t.local", name: "n", unit_id: U.sect };
  await is(403, "sub", "POST", "/api/users", mk);
  await is(403, "sub", "PATCH", "/api/users/" + P.leaf, { name: "z" });
  await is(403, "sub", "PATCH", "/api/users/" + P.sub, { is_head: true });
  await is(403, "sub", "POST", `/api/users/${P.leaf}/reset-password`);
  await is(403, "sub", "POST", "/api/units", { name: "u", parent_id: U.dept, kind: "section" });
  await is(403, "sub", "PATCH", "/api/units/" + U.sect, { name: "z" });
  await is(401, null, "POST", "/api/users", mk);
});

test("head: only members strictly below, never self/top, only place below", async () => {
  for (const k of ["peer", "outsider", "gm", "exec", "exec2", "head"]) {
    await is(403, "head", "PATCH", "/api/users/" + P[k], { name: "z" });
    await is(403, "head", "PATCH", "/api/users/" + P[k], { active: false });
    await is(403, "head", "POST", `/api/users/${P[k]}/reset-password`);
    assert.equal(row(P[k]).name, k);
    assert.equal(row(P[k]).active, 1);
  }
  for (const unit_id of [U.circle, U.other, U.office]) {
    await is(403, "head", "PATCH", "/api/users/" + P.sub, { unit_id });
    await is(403, "head", "POST", "/api/users", { email: "n@t.local", name: "n", unit_id });
  }
  await is(403, "head", "POST", "/api/users", { email: "n@t.local", name: "n", unit_id: U.dept, role: "exec" });
  await is(403, "head", "PATCH", "/api/users/" + P.sub, { role: "gm" });
  await is(403, "head", "POST", "/api/units", { name: "u", parent_id: U.dept, kind: "section" });
  await is(403, "head", "PATCH", "/api/units/" + U.sect, { archived: true });

  await is(200, "head", "PATCH", "/api/users/" + P.sub, { name: "renamed", is_head: true });
  await is(200, "head", "PATCH", "/api/users/" + P.sub, { unit_id: U.sect });
  await is(200, "head", "POST", "/api/users", { email: "n@t.local", name: "n", unit_id: U.dept, is_head: true });
});

test("exec manages member accounts only, not roles or units", async () => {
  for (const k of ["gm", "exec2", "exec"]) {
    await is(403, "exec", "PATCH", "/api/users/" + P[k], { name: "z" });
    await is(403, "exec", "POST", `/api/users/${P[k]}/reset-password`);
  }
  await is(403, "exec", "PATCH", "/api/users/" + P.sub, { role: "exec" });
  await is(403, "exec", "POST", "/api/users", { email: "n@t.local", name: "n", unit_id: U.dept, role: "gm" });
  await is(403, "exec", "POST", "/api/units", { name: "u", parent_id: U.dept, kind: "section" });
  await is(403, "exec", "PATCH", "/api/units/" + U.dept, { name: "z" });
  await is(200, "exec", "PATCH", "/api/users/" + P.outsider, { unit_id: U.dept, role: "member" });
});

test("nobody changes own role, active, unit or head flag", async () => {
  for (const body of [{ role: "member" }, { active: false }, { unit_id: U.dept }, { is_head: true }]) {
    await is(403, "gm", "PATCH", "/api/users/" + P.gm, body);
  }
  await is(403, "gm", "POST", `/api/users/${P.gm}/reset-password`);
  await is(200, "gm", "PATCH", "/api/users/" + P.gm, { name: "boss" });
  assert.equal(row(P.gm).role, "gm");
});

test("create: temp password, must change, validation", async () => {
  const mk = { email: " New@T.local ", name: "n", unit_id: U.dept };
  const r = await is(200, "gm", "POST", "/api/users", mk);
  assert.equal(row(r.id).email, "new@t.local");
  assert.equal(row(r.id).must_change, 1);
  C.new = (await login("new", r.password)).cookie;
  await is(403, "new", "GET", "/api/directory");
  await is(400, "gm", "POST", "/api/users", mk);
  const bads = [{ email: "x" }, { name: "  " }, { role: "root" }, { unit_id: "nope" }, { unit_id: null }, { is_head: "yes" }];
  for (const b of bads) await is(400, "gm", "POST", "/api/users", { ...mk, email: "o@t.local", ...b });
  await is(404, "gm", "PATCH", "/api/users/nope", { name: "z" });
});

test("one active head per unit, including reactivation", async () => {
  await is(400, "gm", "PATCH", "/api/users/" + P.peer, { is_head: true });
  await is(400, "gm", "PATCH", "/api/users/" + P.sub, { unit_id: U.circle, is_head: true });
  await is(400, "gm", "POST", "/api/users", { email: "n@t.local", name: "n", unit_id: U.circle, is_head: true });
  await is(200, "gm", "PATCH", "/api/users/" + P.head, { active: false });
  await is(200, "gm", "PATCH", "/api/users/" + P.peer, { is_head: true });
  await is(400, "gm", "PATCH", "/api/users/" + P.head, { active: true });
  assert.equal(row(P.head).active, 0);
});

test("deactivate and reset end sessions", async () => {
  await is(200, "gm", "PATCH", "/api/users/" + P.sub, { active: false });
  await is(401, "sub", "GET", "/api/directory");
  await is(200, "gm", "PATCH", "/api/users/" + P.sub, { active: true });
  await is(401, "sub", "GET", "/api/directory");
  const { password } = await is(200, "head", "POST", `/api/users/${P.leaf}/reset-password`);
  await is(401, "leaf", "GET", "/api/directory");
  assert.equal((await login("leaf")).status, 401);
  assert.equal((await login("leaf", password)).status, 200);
  assert.equal(row(P.leaf).must_change, 1);
});

test("a gm demoted while their request is in flight cannot finish it", async () => {
  const gm2 = addUser("gm2", "gm", U.office);
  C.gm2 = (await login("gm2")).cookie;
  const body = JSON.stringify({ role: "member" });
  const slow = request(base + "/api/users/" + P.gm, {
    method: "PATCH", headers: { Cookie: C.gm2, "Content-Type": "application/json", "Content-Length": body.length },
  });
  const status = new Promise((ok) => slow.on("response", (r) => { r.resume(); ok(r.statusCode); }));
  const arrived = new Promise((ok) => server.once("request", ok));
  slow.write(body.slice(0, 1));
  await arrived;
  await is(200, "gm", "PATCH", "/api/users/" + gm2, { role: "member" });
  slow.end(body.slice(1));
  assert.equal(await status, 403);
  assert.equal(row(P.gm).role, "gm");
});

test("units: rank, archive refusals, restore order", async () => {
  const mk = (parent_id, kind) => ({ name: "u", parent_id, kind });
  await is(400, "gm", "POST", "/api/units", mk(U.dept, "circle"));
  await is(400, "gm", "POST", "/api/units", mk(U.dept, "department"));
  await is(400, "gm", "POST", "/api/units", mk(U.office, "office"));
  await is(400, "gm", "POST", "/api/units", mk(U.office, "toString"));
  await is(400, "gm", "POST", "/api/units", mk(null, "circle"));
  const { id } = await is(200, "gm", "POST", "/api/units", mk(U.office, "section"));
  const arch = (status, unit) => is(status, "gm", "PATCH", "/api/units/" + unit, { archived: true });

  await arch(400, U.office);
  await arch(400, U.dept); // active sub-unit
  await arch(400, U.other); // active person
  const task = newId();
  db.prepare("insert into tasks(id,code,title,unit_id,created_by,created_at,updated_at) values(?,'T-1','x',?,?,?,?)")
    .run(task, id, P.gm, now(), now());
  await arch(400, id); // unarchived task
  db.prepare("update tasks set archived=1 where id=?").run(task);
  await arch(200, id);
  assert.equal(unitRow(id).archived, 1);
  await is(400, "gm", "POST", "/api/units", mk(id, "section"));
  await is(400, "gm", "PATCH", "/api/users/" + P.sub, { unit_id: id });

  // inactive people do not block, but cannot be reactivated into an archived unit
  await is(200, "gm", "PATCH", "/api/users/" + P.outsider, { active: false });
  await arch(200, U.other);
  await is(400, "gm", "PATCH", "/api/users/" + P.outsider, { active: true });
  await is(200, "gm", "PATCH", "/api/users/" + P.outsider, { name: "still editable" });

  const child = await is(200, "gm", "POST", "/api/units", mk(U.office, "circle"));
  const grand = await is(200, "gm", "POST", "/api/units", mk(child.id, "department"));
  await arch(200, grand.id);
  await arch(200, child.id);
  await is(400, "gm", "PATCH", "/api/units/" + grand.id, { archived: false });
  await is(200, "gm", "PATCH", "/api/units/" + child.id, { archived: false });
  await is(200, "gm", "PATCH", "/api/units/" + grand.id, { archived: false, name: "back" });
});
