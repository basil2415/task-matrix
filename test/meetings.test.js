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
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}
const post = (who, input = {}) => call(who, "POST", "/api/meetings", { title: "m", at: "2099-03-01T10:00", ...input });
const make = async (who, input) => {
  const r = await post(who, input);
  assert.equal(r.status, 200, r.body.error);
  return r.body.id;
};
const get = (who, id) => call(who, "GET", "/api/meetings/" + id);
const patch = (who, id, body) => call(who, "PATCH", "/api/meetings/" + id, body);
const listed = async (who) => (await call(who, "GET", "/api/meetings")).body.meetings.map((m) => m.id);
const notes = (who) => db.prepare("select title,link from notifications where user_id=? and kind='meeting' order by id").all(U[who]);
const to = (...names) => names.map((n) => U[n]);

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["exec", "exec", office, 0], ["head", "member", dept, 1], ["a", "member", sec, 0],
    ["b", "member", sec, 0], ["out", "member", other, 0], ["otherHead", "member", other, 1], ["gone", "member", sec, 0]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`.toLowerCase(), n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`.toLowerCase(), password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
  db.prepare("update users set active=0 where id=?").run(U.gone);
});
after(() => server.close());

test("who may create, and whom they may invite", async () => {
  assert.equal((await post("a")).status, 403);
  assert.equal((await post("nobody")).status, 401);
  for (const bad of ["out", "gm", "gone"]) assert.equal((await post("head", { users: to(bad) })).status, 403, bad);
  assert.equal((await post("gm", { users: to("gone") })).status, 403);
  assert.equal((await post("gm", { title: " " })).status, 400);
  assert.equal((await post("gm", { at: "2099-02-30T10:00" })).status, 400);
  assert.equal((await post("gm", { at: "2099-03-01" })).status, 400);
  assert.equal((await post("gm", { users: "a" })).status, 400);
  assert.equal(db.prepare("select count(*) n from meetings").get().n, 0);
  assert.equal((await call("a", "GET", "/api/meetings")).body.compose, null);
  const { compose } = (await call("head", "GET", "/api/meetings")).body;
  assert.deepEqual(compose.user_ids.sort(), to("a", "b").sort());
});

test("only organiser, attendees and top see it; only organiser and top change it", async () => {
  const id = await make("head", { users: to("a", "head") });
  assert.deepEqual(notes("a").map((n) => n.link), ["#meetings"]);
  assert.equal(notes("head").length, 0);
  for (const who of ["head", "a", "gm", "exec"]) {
    assert.equal((await get(who, id)).status, 200, who);
    assert.ok((await listed(who)).includes(id), who);
  }
  for (const who of ["b", "out", "otherHead"]) {
    assert.equal((await get(who, id)).status, 404, who);
    assert.equal((await patch(who, id, { title: "x" })).status, 404, who);
    assert.ok(!(await listed(who)).includes(id), who);
  }
  assert.deepEqual((await get("a", id)).body.attendees, to("a"));
  assert.equal((await get("a", id)).body.can.edit, false);
  for (const body of [{ title: "x" }, { status: "cancelled" }, { status: "held" }, { minutes: "x" }]) assert.equal((await patch("a", id, body)).status, 403);
  assert.equal((await patch("head", id, { users: to("a", "out") })).status, 403);
  assert.equal((await patch("head", id, { status: "done" })).status, 400);

  assert.equal((await patch("head", id, { users: to("b") })).status, 200);
  assert.equal((await get("a", id)).status, 404);
  assert.equal(notes("b").length, 1);
  assert.equal((await patch("exec", id, { status: "held", minutes: "done", recommendations: "follow" })).status, 200);
  const held = (await get("b", id)).body;
  assert.deepEqual([held.status, held.minutes, held.recommendations, held.agenda], ["held", "done", "follow", null]);
  assert.match(notes("b").at(-1).title, /محضر/);
  assert.equal((await patch("head", id, { status: "cancelled" })).status, 200);
  assert.match(notes("b").at(-1).title, /أُلغي/);
});

test("an attendee added by top stays when the head edits", async () => {
  const id = await make("head", { users: to("a") });
  assert.equal((await patch("gm", id, { users: to("a", "out") })).status, 200);
  assert.equal((await patch("head", id, { title: "new", users: to("a", "out") })).status, 200);
});

test("the agenda holds only tasks the viewer can see", async () => {
  let n = 0;
  const task = (code, unitId, priority, status, due, approval = "approved", archived = 0) => {
    db.prepare("insert into tasks(id,code,title,unit_id,priority,status,due_date,approval,archived,created_by,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(newId(), code, "t" + ++n, unitId, priority, status, due, approval, archived, U.gm, now(), now());
  };
  task("LATE", sec, "low", "progress", "2000-01-01");
  task("WAIT", sec, "high", "notstarted", null, "pending");
  task("RISK", sec, "urgent", "notstarted", "2099-01-01");
  task("SECRET", other, "urgent", "progress", "2000-01-01");
  task("DONE", sec, "urgent", "done", "2000-01-01");
  task("NO", sec, "urgent", "progress", "2000-01-01", "rejected");
  task("OLD", sec, "urgent", "progress", "2000-01-01", "approved", 1);
  const id = await make("gm", { users: to("a", "out") });
  const codes = async (who) => {
    const { agenda } = (await get(who, id)).body;
    return Object.fromEntries(Object.entries(agenda).map(([k, v]) => [k, v.map((x) => x.code).sort()]));
  };
  assert.deepEqual(await codes("a"), { overdue: ["LATE"], pending: ["WAIT"], risks: ["RISK"] });
  assert.deepEqual(await codes("out"), { overdue: ["SECRET"], pending: [], risks: ["SECRET"] });
  assert.deepEqual(await codes("gm"), { overdue: ["LATE", "SECRET"], pending: ["WAIT"], risks: ["RISK", "SECRET"] });
});
