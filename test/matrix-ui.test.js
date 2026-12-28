import test from "node:test";
import assert from "node:assert/strict";

/* ---- just enough DOM ---- */
class El {
  nodeType = 1; children = []; attrs = {}; listeners = {}; parent = null; hidden = false; disabled = false; className = "";
  constructor(tag) { this.tagName = tag.toUpperCase(); }
  append(...kids) { for (const k of kids) { const n = typeof k === "string" ? { nodeType: 3, text: k } : k; n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; if (this.tagName === "SELECT") this._value = undefined; this.append(...kids); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; if (k === "disabled") this.disabled = true; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async fire(type) { const e = { target: this, preventDefault() {}, stopPropagation() {} }; for (const fn of this.listeners[type] ?? []) await fn(e); }
  get options() { return this.all((n) => n.tagName === "OPTION"); }
  get value() {
    if (this.tagName === "OPTION") return this._value ?? this.attrs.value ?? this.textContent;
    if (this.tagName === "SELECT") return this._value ?? this.options[0]?.value ?? "";
    return this._value ?? this.attrs.value ?? "";
  }
  set value(v) { this._value = String(v); }
  get textContent() { return this.children.map((c) => c.text ?? c.textContent).join(""); }
  all(match, out = []) { for (const c of this.children) if (c.nodeType === 1) { if (match(c)) out.push(c); c.all(match, out); } return out; }
  showModal() { this.open = true; }
  close() { this.open = false; for (const fn of this.listeners.close ?? []) fn({ target: this }); }
  click() {}
}
const body = new El("body"), toasts = new El("div");
globalThis.document = { createElement: (tag) => new El(tag), createElementNS: (_, tag) => new El(tag), body, documentElement: new El("html"), getElementById: () => toasts };
globalThis.location = { reload() {} };
globalThis.confirm = () => true;
globalThis.setTimeout = ((real) => (fn, ms) => real(fn, ms).unref())(globalThis.setTimeout);

/* ---- fake server ---- */
const directory = {
  units: [
    { id: "o", name: "Office", parent_id: null, kind: "office", archived: 0 },
    { id: "d", name: "Dept", parent_id: "o", kind: "department", archived: 0 },
    { id: "s", name: "Section", parent_id: "d", kind: "section", archived: 0 },
  ],
  users: [
    { id: "u1", name: "Head", unit_id: "d", role: "member", is_head: 1, active: 1, open_count: 2 },
    { id: "u2", name: "Worker", unit_id: "s", role: "member", is_head: 0, active: 1, open_count: 5 },
  ],
};
const make = (over) => ({
  id: "t1", code: "T-AAAAAA", title: "First <b>task</b>", unit_id: "s", owner_id: "u2", priority: "high", status: "progress", pct: 50,
  start_date: null, due_date: "2000-01-01", notes: "n", approval: "approved", rejection_reason: null, requested_by: null, archived: 0,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", completed_at: null,
  assignees: [{ user_id: "u2", weight: 1, done: 0, note: "" }, { user_id: "u1", weight: 2, done: 1, note: "x" }], units: ["d"], deps: ["t2", "hidden"],
  can: { edit: true, decide: false, manage: true, complete: true, purge: false }, ...over,
});
const tasks = [
  make(),
  make({ id: "t2", code: "T-BBBBBB", title: "Second", unit_id: "d", units: [], deps: [], status: "done", pct: 100, approval: "pending", can: { edit: false, decide: true, manage: true, complete: false, purge: false } }),
  make({ id: "t3", code: "T-CCCCCC", title: "Old", archived: 1, deps: [], can: { edit: true, decide: false, manage: true, complete: false, purge: true } }),
];
const calls = [];
globalThis.fetch = async (path, init) => {
  calls.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
  let data = {};
  if (path === "/api/directory") data = directory;
  else if (path.startsWith("/api/tasks?")) data = { tasks: tasks.filter((x) => String(x.archived) === path.at(-1)) };
  else if (path.endsWith("/comments")) data = { comments: [{ id: "c", user_id: "u1", body: "hello", created_at: "2026-01-01T10:00:00Z" }], activity: [{ user_id: "u1", action: "create", detail: "", created_at: "2026-01-01T10:00:00Z" }] };
  else if (path === "/api/import") data = { created: 1, updated: 2, errors: [{ row: 3, message: "bad unit" }] };
  else if (init.method === "POST") data = { id: "t1" };
  return { ok: true, status: 200, json: async () => data };
};

const { default: matrix, mine } = await import("../public/js/pages/matrix.js");

const tick = () => new Promise((r) => setImmediate(r));
const find = (root, tag, text) => root.all((n) => n.tagName === tag.toUpperCase() && (text == null || n.textContent.includes(text)));
const dialogs = () => find(body, "dialog");
const lastDialog = () => dialogs().at(-1);
const closeAll = () => { for (const d of [...dialogs()]) d.close(); };
const head = { user: { id: "u1", name: "Head", role: "member", unit_id: "d", is_head: 1 }, scope: ["d", "s"] };
const member = { user: { id: "u2", name: "Worker", role: "member", unit_id: "s", is_head: 0 }, scope: [] };

async function render(me) {
  closeAll();
  const main = new El("main");
  await matrix(main, me);
  return main;
}

test("renders the active tasks and filters them", async () => {
  const main = await render(head);
  assert.equal(find(main, "tbody")[0].children.length, 2);
  assert.ok(main.textContent.includes("First <b>task</b>"));
  const search = find(main, "input").find((i) => i.attrs.type === "search");
  search.value = "second";
  await search.fire("input");
  assert.equal(find(main, "tbody")[0].children.length, 1);
  search.value = "";
  await search.fire("input");
  const archive = find(main, "button", "الأرشيف")[0];
  await archive.fire("click");
  assert.ok(main.textContent.includes("Old"));
  assert.ok(find(main, "a")[0].attrs.href.endsWith("archived=1"));
  await archive.fire("click");
});

test("create form sends the chosen assignees", async () => {
  const main = await render(head);
  await find(main, "button", "تكليف جديد")[0].fire("click");
  const d = lastDialog();
  const form = find(d, "form")[0];
  find(form, "input")[0].value = "New one";
  const picker = find(form, "select").find((s) => s.attrs["aria-label"] === "إضافة مكلّف");
  assert.ok(picker.textContent.includes("5"), "open_count shown");
  picker.value = "u2";
  await picker.fire("change");
  calls.length = 0;
  await form.fire("submit");
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.path, "/api/tasks");
  assert.equal(post.body.title, "New one");
  assert.equal(post.body.unit_id, "d");
  assert.deepEqual(post.body.assignees, [{ user_id: "u2", weight: 1, note: "" }]);
});

test("a member proposes without assignees or status", async () => {
  const main = await render(member);
  await find(main, "button", "اقتراح تكليف")[0].fire("click");
  const form = find(lastDialog(), "form")[0];
  find(form, "input")[0].value = "Idea";
  calls.length = 0;
  await form.fire("submit");
  const { body: sent } = calls.find((c) => c.method === "POST");
  assert.equal(sent.unit_id, "s");
  assert.ok(!("assignees" in sent) && !("status" in sent) && !("units" in sent));
});

test("detail follows can flags, and editing sends only changes", async () => {
  const main = await render(head);
  const rows = find(main, "tbody")[0].children;
  await rows.find((r) => r.textContent.includes("T-AAAAAA")).fire("click");
  await tick();
  let d = lastDialog();
  assert.ok(d.textContent.includes("hello"));
  assert.ok(d.textContent.includes("التراجع عن إنجاز حصتي"));
  assert.ok(!find(d, "button", "حذف نهائي").length && !find(d, "button", "اعتماد").length);
  await find(d, "button", "تعديل")[0].fire("click");
  const form = find(lastDialog(), "form")[0];
  calls.length = 0;
  find(form, "input")[0].value = "Renamed";
  await form.fire("submit");
  assert.deepEqual(calls.find((c) => c.method === "PATCH").body, { title: "Renamed" });

  closeAll();
  await rows.find((r) => r.textContent.includes("T-BBBBBB")).fire("click");
  d = lastDialog();
  assert.ok(find(d, "button", "اعتماد").length);
  assert.ok(!find(d, "button", "تعديل").length);
  calls.length = 0;
  await find(d, "button", "رفض")[0].fire("click");
  assert.ok(!calls.some((c) => c.path.endsWith("/decide")), "reason required");
});

test("import previews first and applies on confirm", async () => {
  const main = await render(head);
  const input = find(main, "input").find((i) => i.attrs.type === "file");
  input.files = [{ name: "a.csv", text: async () => "code,title\n" }];
  calls.length = 0;
  await input.fire("change");
  assert.deepEqual(calls.map((c) => c.body?.dryRun), [true]);
  assert.ok(lastDialog().textContent.includes("bad unit"));
  await find(lastDialog(), "button", "تأكيد الاستيراد")[0].fire("click");
  assert.equal(calls.find((c) => c.body?.dryRun === false).path, "/api/import");
  closeAll();
});

test("row actions follow can.edit, and the chevron expands the row", async () => {
  const main = await render(head);
  const rows = () => find(main, "tbody")[0].children;
  const row = (code) => rows().find((r) => r.textContent.includes(code));
  const labels = (code) => find(row(code), "button").map((b) => b.attrs["aria-label"]).filter(Boolean);
  assert.ok(labels("T-AAAAAA").some((l) => l.startsWith("تعديل")));
  assert.ok(!labels("T-BBBBBB").some((l) => l.startsWith("تعديل")));
  await find(row("T-AAAAAA"), "button").at(-1).fire("click");
  assert.equal(rows().length, 3);
  assert.ok(main.textContent.includes("فتح التفاصيل"));
  await find(row("T-AAAAAA"), "button").at(-1).fire("click");
  assert.equal(rows().length, 2);
});

test("my tasks lists only what the user owns or is assigned to", async () => {
  tasks.push(make({ id: "t4", code: "T-DDDDDD", title: "Not mine", owner_id: "u1", assignees: [{ user_id: "u1", weight: 1, done: 0, note: "" }] }));
  try {
    closeAll();
    const main = new El("main");
    await mine(main, member);
    assert.ok(main.textContent.includes("T-AAAAAA"));
    assert.ok(!main.textContent.includes("T-DDDDDD"));
    assert.equal(find(main, "a").length, 0, "no export of other people's tasks");
  } finally { tasks.pop(); }
});

test("kanban groups by status or department and moves only movable cards", async () => {
  const { default: kanban } = await import("../public/js/pages/kanban.js");
  const main = new El("main");
  await kanban(main, head);
  const columns = () => find(main, "section");
  assert.equal(columns().length, 3);
  // t2 is pending approval, so only t1 is on the board
  assert.equal(find(main, "article").length, 1);
  assert.equal(find(main, "article")[0].attrs.draggable, "true");
  const drop = async (column, id) => {
    const e = { preventDefault() {}, currentTarget: { classList: { remove() {} } }, dataTransfer: { getData: () => id } };
    for (const fn of column.listeners.drop ?? []) await fn(e);
    await tick();
  };
  calls.length = 0;
  await drop(columns()[2], "t1");
  assert.deepEqual(calls.find((c) => c.method === "PATCH").body, { status: "done" });
  await find(main, "button", "حسب الإدارة")[0].fire("click");
  assert.equal(columns().length, 1);
  assert.ok(columns()[0].textContent.includes("Section"));
  assert.ok(!columns()[0].listeners.drop);
  assert.equal(find(main, "article")[0].attrs.draggable, undefined);
});
