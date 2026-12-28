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
const send = async (who, input = {}) => {
  const r = await call(who, "POST", "/api/letters", { kind: "letter_in", subject: "s", date: "2026-03-01", ...input });
  assert.equal(r.status, 200, r.body.error);
  return r.body;
};
const list = async (who, archived = 0) => (await call(who, "GET", `/api/letters?archived=${archived}`)).body.letters;
const read = (who, id) => call(who, "GET", "/api/letters/" + id);
const patch = (who, id, body) => call(who, "PATCH", "/api/letters/" + id, body);
const ack = (who, id) => call(who, "POST", `/api/letters/${id}/ack`);
const notes = (who) => db.prepare("select title from notifications where user_id=? and kind='letter'").all(U[who]).map((r) => r.title);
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

test("who may send, and to whom", async () => {
  const input = { kind: "letter_in", subject: "s", date: "2026-03-01" };
  const post = (who, extra) => call(who, "POST", "/api/letters", { ...input, ...extra });
  assert.equal((await post("a", {})).status, 403);
  assert.equal((await post("nobody", {})).status, 401);
  assert.equal((await post("head", { users: to("out") })).status, 403);
  assert.equal((await post("head", { users: to("gone") })).status, 403);
  assert.equal((await post("head", { units: [other] })).status, 403);
  assert.equal((await post("head", { units: [office] })).status, 403);
  assert.equal((await post("gm", { users: to("gone") })).status, 403);
  assert.equal((await post("gm", { kind: "toString" })).status, 400);
  assert.equal((await post("gm", { subject: " " })).status, 400);
  assert.equal((await post("gm", { date: "2026-02-30" })).status, 400);
  assert.equal((await post("gm", { users: "a" })).status, 400);
  assert.equal(db.prepare("select count(*) n from letters").get().n, 0);
  assert.equal((await call("a", "GET", "/api/letters")).body.compose, null);
  const { compose } = (await call("head", "GET", "/api/letters")).body;
  assert.deepEqual(compose.user_ids.sort(), to("a", "b").sort());
  assert.deepEqual(compose.unit_ids.sort(), [dept, sec].sort());

  // a unit means its active people, sub-units included, without the sender
  const { id, recipients } = await send("head", { units: [dept] });
  assert.equal(recipients, 2);
  assert.deepEqual((await read("head", id)).body.recipients.map((r) => r.user_id).sort(), to("a", "b").sort());
  assert.equal(notes("a").length, 1);
  assert.equal(notes("head").length + notes("gone").length + notes("out").length, 0);
});

test("visibility, receipts and no leaking between recipients", async () => {
  const { id } = await send("head", { subject: "secret", body: "text", users: to("a", "b") });
  for (const who of ["out", "otherHead"]) {
    assert.equal((await read(who, id)).status, 404);
    assert.equal((await patch(who, id, { subject: "x" })).status, 404);
    assert.equal((await ack(who, id)).status, 404);
    assert.ok(!(await list(who)).some((l) => l.id === id));
  }
  assert.equal((await ack("head", id)).status, 403);
  assert.equal((await ack("gm", id)).status, 403);

  const listed = (await list("a")).find((l) => l.id === id);
  assert.equal(listed.body, undefined);
  assert.equal(listed.task_id, undefined);
  assert.equal(listed.mine.seen_at, null);
  assert.equal(listed.delivery, undefined);

  const opened = (await read("a", id)).body;
  assert.equal(opened.body, "text");
  assert.ok(opened.mine.seen_at);
  assert.equal(opened.recipients, undefined);
  assert.equal(opened.delivery, undefined);
  assert.ok(!JSON.stringify(opened).includes(U.b));
  assert.equal((await patch("a", id, { subject: "x" })).status, 403);
  assert.equal((await patch("a", id, { archived: true })).status, 403);
  assert.equal((await ack("a", id)).status, 200);

  for (const who of ["head", "gm", "exec"]) {
    const d = (await read(who, id)).body;
    assert.deepEqual(d.delivery, { total: 2, seen: 1, ack: 1 });
    assert.equal(d.recipients.find((r) => r.user_id === U.b).seen_at, null);
  }
});

test("editing: ownership, recipients, rewritten text and archive", async () => {
  const { id } = await send("gm", { users: to("a", "out") });
  // a head who only received, or sees nothing, may not edit a letter from above
  assert.equal((await patch("head", id, { subject: "x" })).status, 404);
  const toHead = await send("gm", { users: to("head") });
  assert.equal((await patch("head", toHead.id, { subject: "x" })).status, 403);

  assert.equal((await ack("a", id)).status, 200);
  assert.equal((await patch("exec", id, { users: to("out") })).status, 400);
  assert.equal((await patch("exec", id, { kind: "letter_out" })).status, 400);
  assert.equal((await patch("exec", id, { users: to("a", "b") })).status, 200);
  assert.equal((await read("out", id)).status, 404);
  assert.ok((await read("a", id)).body.mine.ack_at);

  const before = notes("a").length;
  assert.equal((await patch("gm", id, { body: "changed" })).status, 200);
  const d = (await read("gm", id)).body;
  assert.deepEqual(d.delivery, { total: 2, seen: 0, ack: 0 });
  assert.equal(notes("a").length, before + 1);

  assert.equal((await patch("gm", id, { archived: true })).status, 200);
  assert.ok(!(await list("a")).some((l) => l.id === id));
  assert.ok((await list("a", 1)).some((l) => l.id === id));
  assert.equal((await ack("a", id)).status, 400);

  const mine = await send("head", { users: to("a") });
  assert.equal((await patch("head", mine.id, { users: to("a", "out") })).status, 403);
  assert.equal((await patch("head", mine.id, { units: [other] })).status, 403);
  db.prepare("update users set is_head=0 where id=?").run(U.head);
  assert.equal((await patch("head", mine.id, { subject: "x" })).status, 403);
  db.prepare("update users set is_head=1 where id=?").run(U.head);
});

test("linked task is shown only to people who can see it", async () => {
  const task = async (who, unit_id) => (await call(who, "POST", "/api/tasks", { title: "hidden-title", unit_id })).body.id;
  const theirs = await task("gm", other);
  const input = { kind: "letter_out", subject: "s", date: "2026-03-01", users: to("a") };
  assert.equal((await call("head", "POST", "/api/letters", { ...input, task_id: theirs })).status, 404);
  assert.equal((await call("head", "POST", "/api/letters", { ...input, task_id: "nope" })).status, 404);
  const { id } = await send("gm", { task_id: theirs, users: to("a", "out") });
  assert.equal((await read("out", id)).body.task.id, theirs);
  const blind = (await read("a", id)).body;
  assert.equal(blind.task, null);
  assert.ok(!JSON.stringify(blind).includes(theirs) && !JSON.stringify(blind).includes("hidden-title"));
  assert.ok(!JSON.stringify(await list("a")).includes(theirs));
  assert.equal((await patch("gm", id, { party: "p" })).status, 200);
  assert.equal((await read("gm", id)).body.task.id, theirs);
  assert.equal((await patch("gm", id, { task_id: null })).status, 200);
  assert.equal((await read("gm", id)).body.task, null);
});

test("automatic numbers per kind and year", async () => {
  const n = async (extra) => (await send("gm", { kind: "decision_out", ...extra })).number;
  assert.equal(await n({ date: "2030-01-01" }), "2030/001");
  assert.equal(await n({ date: "2030-05-01" }), "2030/002");
  assert.equal(await n({ date: "2030-05-01", number: "2030/13" }), "2030/13");
  assert.equal(await n({ date: "2030-06-01", number: " " }), "2030/014");
  assert.equal(await n({ date: "2031-01-01" }), "2031/001");
  assert.equal(await n({ date: "2030-01-01", kind: "decision_in" }), "2030/001");
  assert.equal(await n({ number: "REF-7" }), "REF-7");
});

test("notification links lead to the page that holds the record", async () => {
  const link = (number) => db.prepare("select link from notifications where user_id=? and title like ?").get(U.a, `%${number}:%`).link;
  for (const [kind, page] of [["letter_in", "#letters"], ["letter_out", "#letters"], ["decision_in", "#decisions"], ["decision_out", "#decisions"]]) {
    const { number } = await send("gm", { kind, number: `link-${kind}`, users: to("a") });
    assert.equal(link(number), page);
  }
});
