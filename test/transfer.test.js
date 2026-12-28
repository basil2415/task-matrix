import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb, newId, now } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { parseCsv } from "../server/routes/transfer.js";

const db = openDb(":memory:");
const server = createApp(db);
const hash = hashPassword("password123");
const office = db.prepare("select id from units where kind='office'").get().id;
const unit = (name) => {
  const id = newId();
  db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,'department')").run(id, name, office);
  return id;
};
const mine = unit("Mine"), other = unit("Other");
const U = {}, C = {};
let base;

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: C[who] ?? "", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  const raw = Buffer.from(await res.arrayBuffer()).toString("utf8");
  return { status: res.status, raw, body: res.headers.get("content-type").includes("json") ? JSON.parse(raw) : null };
}
const exported = async (who) => (await call(who, "GET", "/api/export.csv")).raw;
const load = async (who, csv, dryRun = false) => (await call(who, "POST", "/api/import", { csv, dryRun })).body;
const count = () => db.prepare("select count(*) n from tasks").get().n;
const snapshot = () => JSON.stringify(["tasks", "task_assignees", "task_units", "activity"].map((t) => db.prepare(`select * from ${t}`).all()));

before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [n, role, unitId, head] of [["gm", "gm", office, 0], ["head", "member", mine, 1], ["a", "member", mine, 0], ["b", "member", mine, 0], ["out", "member", other, 0]]) {
    U[n] = newId();
    db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
      .run(U[n], `${n}@x`, n, role, unitId, head, hash, now());
    const res = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${n}@x`, password: "password123" }) });
    C[n] = res.headers.get("set-cookie").split(";")[0];
  }
  for (const input of [
    { title: '=HYPERLINK("x")', unit_id: mine, units: [other], notes: "line1\nline2, \"q\"", assignees: [{ user_id: U.a, weight: 3, note: "n" }, { user_id: U.b }], due_date: "2027-01-02" },
    { title: "'-literal quote", unit_id: mine, notes: "@cmd", status: "done" },
    { title: "secret", unit_id: other },
  ]) assert.equal((await call("gm", "POST", "/api/tasks", input)).status, 200);
});
after(() => server.close());

test("export: BOM, visibility, formula neutralising", async () => {
  assert.equal((await call("nobody", "GET", "/api/export.csv")).status, 401);
  const csv = await exported("a");
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(!csv.includes("secret"));
  const rows = parseCsv(csv);
  const titles = rows.slice(1).map((r) => r[1]).sort();
  assert.deepEqual(titles, ["''-literal quote", "'=HYPERLINK(\"x\")"]);
  assert.ok(rows.some((r) => r[4] === "a؛b"));
});

test("re-importing an export changes nothing, whoever does it", async () => {
  const before = snapshot();
  for (const who of ["gm", "head", "a", "b"]) {
    assert.deepEqual(await load(who, await exported(who)), { created: 0, updated: 0, errors: [] }, who);
  }
  assert.equal(snapshot(), before);
});

test("dry run validates like the real run and writes nothing", async () => {
  const csv = "title,unit,assignees,status\nnew one,Mine,a؛b,\nbad,Nowhere,,\nbad2,Mine,ghost,\n-x,Other,,\n";
  const before = snapshot();
  const dry = await load("head", csv, true);
  assert.equal(snapshot(), before);
  assert.equal(dry.created, 1);
  assert.deepEqual(dry.errors.map((e) => e.row), [3, 4, 5]);
  const n = count();
  assert.deepEqual(await load("head", csv), dry);
  assert.equal(count(), n + 1);
});

test("updates match by code and obey task permissions", async () => {
  const code = db.prepare("select code from tasks where notes like 'line1%'").get().code;
  const hidden = db.prepare("select code from tasks where title='secret'").get().code;
  let r = await load("a", `code,title\n${code},renamed\n`);
  assert.deepEqual([r.updated, r.errors.length], [0, 1]);
  r = await load("a", `code,status\n${code},progress\n`);
  assert.deepEqual([r.updated, r.errors], [1, []]);
  r = await load("a", `code,title\n${hidden},stolen\n`);
  assert.deepEqual([r.updated, r.created, r.errors.length], [0, 0, 1]);
  r = await load("head", `code,assignees,pct\n${code},b؛a؛head,30\n`);
  assert.deepEqual([r.updated, r.errors], [1, []]);
  const rows = db.prepare("select u.name,x.weight,x.note from task_assignees x join users u on u.id=x.user_id join tasks t on t.id=x.task_id where t.code=? order by x.rowid").all(code);
  assert.deepEqual(rows.map((x) => [x.name, x.weight, x.note]), [["a", 3, "n"], ["b", 1, ""], ["head", 1, ""]]);
});

test("a failing row leaves no partial write; limits and bad files", async () => {
  const code = db.prepare("select code from tasks where notes like 'line1%'").get().code;
  const before = snapshot();
  const r = await load("head", `code,title,pct\n${code},half,500\n`);
  assert.equal(r.errors.length, 1);
  assert.equal(snapshot(), before);
  assert.equal((await call("gm", "POST", "/api/import", { csv: "title,unit\n" + "x,Mine\n".repeat(2001) })).status, 400);
  assert.equal((await call("gm", "POST", "/api/import", { csv: 'title\n"open' })).status, 400);
  assert.equal((await call("gm", "POST", "/api/import", {})).status, 400);
});
