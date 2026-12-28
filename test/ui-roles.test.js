/** UI regressions per role, against a live in-process server under a tiny fake DOM. */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { seed } from "../server/seed.js";

class El {
  nodeType = 1; children = []; attrs = {}; listeners = {}; hidden = false; disabled = false; className = "";
  constructor(tag) { this.tagName = tag.toUpperCase(); }
  append(...kids) { for (const k of kids) { const n = typeof k === "object" ? k : { nodeType: 3, text: String(k) }; n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this.append(...kids); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "disabled") this.disabled = true; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async fire(type) { for (const fn of this.listeners[type] ?? []) await fn({ target: this, preventDefault() {} }); }
  get options() { return this.all((n) => n.tagName === "OPTION"); }
  get value() {
    if (this._value !== undefined) return this._value;
    return this.attrs.value ?? (this.tagName === "SELECT" ? this.options[0]?.value ?? "" : "");
  }
  set value(v) { this._value = String(v); }
  get textContent() { return this.children.map((c) => c.text ?? c.textContent).join(""); }
  all(match, out = []) { for (const c of this.children) if (c.nodeType === 1) { if (match(c)) out.push(c); c.all(match, out); } return out; }
  showModal() {}
  close() {}
}
const body = new El("body"), toasts = new El("div");
globalThis.document = { createElement: (tag) => new El(tag), createElementNS: (_, tag) => new El(tag), body, getElementById: () => toasts };
globalThis.setTimeout = ((real) => (fn, ms) => real(fn, ms).unref())(globalThis.setTimeout);

const db = openDb(":memory:");
seed(db, "demo-password");
const server = createApp(db);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
test.after(() => { server.close(); server.closeAllConnections(); });

const real = globalThis.fetch;
let cookie = "", pending = 0;
const failed = [];
globalThis.fetch = async (path, init = {}) => {
  pending++;
  try {
    const res = await real(`http://127.0.0.1:${server.address().port}${path}`, { ...init, headers: { ...init.headers, cookie } });
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    if (!res.ok) failed.push(`${init.method} ${path} ${res.status}`);
    return new Response(await res.arrayBuffer(), { status: res.status });
  } finally { pending--; }
};
async function settle() {
  for (let quiet = 0; quiet < 3;) { await new Promise((r) => setImmediate(r)); quiet = pending ? 0 : quiet + 1; }
}
const { api } = await import("../public/js/ui.js");
async function signIn(email) {
  cookie = "";
  await api("/api/login", { method: "POST", body: { email, password: "demo-password" } });
  return api("/api/me");
}
async function render(page, me, name = "default") {
  body.children = [];
  const main = new El("main");
  await (await import(`../public/js/pages/${page}.js`))[name](main, me);
  return main;
}
const find = (root, tag, text = "") => root.all((n) => n.tagName === tag.toUpperCase() && n.textContent.includes(text));

test("a head creating their own task sends no progress the server would refuse", async () => {
  const main = await render("matrix", await signIn("head.it@demo.test"));
  await find(main, "button", "تكليف جديد")[0].fire("click");
  const form = find(body, "form")[0];
  find(form, "input")[0].value = "Mine";
  const status = find(form, "select").find((s) => s.options.some((o) => o.value === "notstarted"));
  status.value = "progress";
  const picker = find(form, "select").find((s) => s.attrs["aria-label"] === "إضافة مكلّف");
  picker.value = picker.options.find((o) => o.textContent.startsWith("مستخدم ب")).value;
  await picker.fire("change");
  await form.fire("submit");
  await settle();
  assert.deepEqual(failed, []);
});

test("task activity shows words, not server field keys", async () => {
  const me = await signIn("head.it@demo.test");
  const { tasks } = await api("/api/tasks?archived=0");
  const task = tasks.find((x) => x.code === "T-DEMO001");
  await api("/api/tasks/" + task.id, { method: "PATCH", body: { notes: "changed", due_date: "2030-01-01" } });
  const main = await render("matrix", me);
  await find(main, "tr", task.code)[0].fire("click");
  await settle();
  const log = find(body, "details", "سجل النشاط")[0].textContent;
  assert.ok(log.includes("الملاحظات") && !log.includes("due_date"), log);
});

test("the unit tree does not offer to archive a unit that still has people", async () => {
  const main = await render("admin", await signIn("gm@demo.test"), "units");
  const buttons = main.all((n) => n.tagName === "BUTTON" && n.attrs["aria-label"]?.startsWith("أرشفة"));
  assert.ok(buttons.length && buttons.every((b) => b.disabled));
});

test("a head gets user cards without role-changing or unit-editing they would be refused", async () => {
  const me = await signIn("head.it@demo.test");
  const main = await render("admin", me, "users");
  assert.ok(main.all((n) => n.tagName === "ARTICLE").length);
  assert.ok(!find(main, "button", "نسخة احتياطية").length);
  const tree = await render("admin", me, "units");
  assert.equal(find(tree, "button").length, 0);
  assert.deepEqual(failed, []);
});

test("correspondence and decisions are separate pages with their own tabs", async () => {
  const me = await signIn("gm@demo.test");
  for (const [name, own, other] of [["default", "خطاب وارد", "قرار وارد"], ["decisions", "قرار وارد", "خطاب وارد"]]) {
    const main = await render("letters", me, name);
    assert.ok(find(main, "button", own).length && !find(main, "button", other).length);
    assert.equal(find(main, "button", "تسجيل جديد").length, 1);
  }
  assert.deepEqual(failed, []);
});
