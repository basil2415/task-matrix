/** Task matrix: the main screen, and "my tasks" (the same table limited to the signed-in user). */
import { h, api, modal, toast } from "../ui.js";
import { icon, num, fdate } from "../kit.js";
import { t, label, STATUS, PRIORITY, displayStatus } from "../i18n.js";
import { isTop, userName, unitName, unitTree, unitOption, subtreeIds, orderedAssignees, options, statusTag, priorityTag, approvalTag, progressBar, errorBox, showError, daysLate } from "./matrix-common.js";
import { openDetail } from "./matrix-detail.js";
import { openForm } from "./matrix-form.js";

// kept while the user moves between pages
const freshFilters = () => ({ q: "", status: "", unit: "", priority: "", sort: "newest", archived: false });
const allFilters = freshFilters(), myFilters = freshFilters();

const RANK = { urgent: 0, high: 1, medium: 2, low: 3 };
const SORTS = {
  due: [["الأقرب استحقاقاً", "Due date"], (a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999")],
  priority: [["الأولوية", "Priority"], (a, b) => RANK[a.priority] - RANK[b.priority]],
  newest: [["الأحدث", "Newest"], (a, b) => String(b.created_at).localeCompare(String(a.created_at))],
  updated: [["آخر تحديث", "Recently updated"], (a, b) => String(b.updated_at).localeCompare(String(a.updated_at))],
  progress: [["نسبة الإنجاز", "Progress"], (a, b) => a.pct - b.pct],
  title: [["العنوان", "Title"], (a, b) => a.title.localeCompare(b.title, "ar")],
};

export function visibleTasks(ctx, f) {
  const q = f.q.trim().toLowerCase();
  const units = f.unit ? subtreeIds(ctx, f.unit) : null;
  return [...ctx.tasks.values()].filter((task) =>
    !!task.archived === f.archived &&
    (!f.status || displayStatus(task) === f.status) &&
    (!f.priority || task.priority === f.priority) &&
    (!units || units.has(task.unit_id) || task.units.some((u) => units.has(u))) &&
    (!q || [task.code, task.title, task.notes, ...task.assignees.map((a) => userName(ctx, a.user_id))].join("\n").toLowerCase().includes(q)),
  ).sort((SORTS[f.sort] ?? SORTS.newest)[1]);
}

function importFlow(ctx, file) {
  const body = h("div", {}, h("p", { class: "mut" }, t("جارٍ الفحص…", "Checking…")));
  const dialog = modal(t("استيراد CSV", "Import CSV"), body);
  const error = errorBox();
  const report = (result) => [
    h("p", {}, `${t("جديد", "New")}: ${result.created} · ${t("تحديث", "Updated")}: ${result.updated} · ${t("أخطاء", "Errors")}: ${result.errors.length}`),
    result.errors.length ? h("ul", { class: "mx-errors" }, result.errors.map((e) => h("li", { dir: "auto" }, `${t("سطر", "Row")} ${e.row}: ${e.message}`))) : "",
  ];
  const fail = (err) => { showError(error, err.message); body.replaceChildren(error); };
  const send = async (csv, dryRun) => api("/api/import", { method: "POST", body: { csv, dryRun } });

  return (async () => {
    try {
      const csv = await file.text();
      const preview = await send(csv, true);
      const total = preview.created + preview.updated;
      const apply = h("button", { type: "button", class: "primary", disabled: !total, onClick: async () => {
        apply.disabled = true;
        try {
          const result = await send(csv, false);
          body.replaceChildren(h("p", {}, h("strong", {}, t("اكتمل الاستيراد", "Import finished"))), ...report(result));
          await ctx.reload();
        } catch (err) { fail(err); }
      } }, t("تأكيد الاستيراد", "Confirm import"));
      body.replaceChildren(h("p", { dir: "auto" }, file.name), h("p", { class: "mut" }, t("معاينة فقط، لم يتغير شيء بعد.", "Preview only, nothing has changed yet.")), ...report(preview),
        preview.errors.length && total ? h("p", { class: "mut" }, t("سيتم تجاوز الأسطر التي بها أخطاء.", "Rows with errors will be skipped.")) : "",
        h("div", { class: "toolbar" }, apply, h("button", { type: "button", onClick: () => dialog.close() }, t("إلغاء", "Cancel"))));
    } catch (err) { fail(err); }
  })();
}

export default function matrix(main, me) {
  return taskTable(main, me, allFilters, false);
}

/** tasks the signed-in user owns or is assigned to */
export function mine(main, me) {
  return taskTable(main, me, myFilters, true);
}

async function taskTable(main, me, filters, own) {
  const ctx = { me, units: new Map(), users: new Map(), tasks: new Map() };
  const results = h("div", {});
  const count = h("span", { class: "mut mx-count", "aria-live": "polite" });
  const expanded = new Set();
  const isMine = (task) => task.owner_id === me.user.id || task.assignees.some((a) => a.user_id === me.user.id);
  const listed = (f) => visibleTasks(ctx, f).filter((task) => !own || isMine(task));

  async function load() {
    const [directory, active, archived] = await Promise.all([api("/api/directory"), api("/api/tasks?archived=0"), api("/api/tasks?archived=1")]);
    ctx.units = new Map(directory.units.map((u) => [u.id, u]));
    ctx.users = new Map(directory.users.map((u) => [u.id, u]));
    ctx.tasks = new Map([...active.tasks, ...archived.tasks].map((x) => [x.id, x]));
  }

  const open = (id) => openDetail(ctx, id);
  const edit = (task) => openForm(ctx, task, ctx.reload);
  const HEADS = () => [t("الرقم", "Code"), t("التكليف", "Task"), t("الإدارة", "Department"), t("المكلّفون", "Assignees"), t("الحالة", "Status"), t("الإنجاز", "Progress"), t("الاستحقاق", "Due"), t("إجراء", "Action")];

  function row(task) {
    const [, , unitHead, peopleHead, statusHead, progressHead, dueHead] = HEADS();
    const cell = (cls, name, ...kids) => h("td", { class: cls, "data-label": name }, h("div", {}, ...kids));
    const late = daysLate(task);
    const names = orderedAssignees(task).map((a) => userName(ctx, a.user_id));
    const shown = expanded.has(task.id);
    const action = (name, iconName, props, run) => h("button", { type: "button", class: "icon " + (props.class || ""), "aria-label": `${name}: ${task.code}`, title: name,
      "aria-expanded": props.expanded, onClick: (e) => { e.stopPropagation(); run(); } }, icon(iconName));
    return h("tr", { class: "mx-row " + displayStatus(task), onClick: () => open(task.id) },
      h("td", { class: "mx-code" }, h("bdi", { class: "ref" }, task.code)),
      // the button gives keyboard access; its click reaches the row handler
      h("td", { class: "mx-title" }, h("button", { type: "button", class: "mx-link", dir: "auto", title: task.title }, task.title), approvalTag(task)),
      cell("", unitHead, h("span", { dir: "auto" }, unitName(ctx, task.unit_id)),
        task.units.length ? h("bdi", { title: task.units.map((u) => unitName(ctx, u)).join("، ") }, ` +${num(task.units.length)}`) : null),
      cell("mx-people", peopleHead, names.length
        ? [h("span", { class: "mx-name", dir: "auto", title: names.join("، ") }, names[0]), names.length > 1 ? h("bdi", {}, ` +${num(names.length - 1)}`) : null]
        : h("span", { class: "mut" }, "—")),
      cell("", statusHead, statusTag(task)),
      cell("", progressHead, progressBar(task.pct)),
      cell("mx-due", dueHead, h("span", { title: late ? t(`متأخر ${late} يوم`, `${late} ${late === 1 ? "day" : "days"} late`) : null }, fdate(task.due_date))),
      h("td", { class: "mx-act" }, h("div", {},
        task.can.edit ? action(t("تعديل", "Edit"), "edit", {}, () => edit(task)) : null,
        action(t("عرض المزيد", "Expand"), "chevron", { class: shown ? "mx-open" : "mx-toggle", expanded: String(shown) }, () => {
          if (!expanded.delete(task.id)) expanded.add(task.id);
          draw();
        }))));
  }

  function more(task) {
    const late = daysLate(task);
    const fact = (name, value) => h("div", {}, h("div", { class: "mut" }, name), h("div", { dir: "auto" }, value));
    return h("tr", { class: "mx-more" }, h("td", { colspan: 8 },
      h("div", { class: "grid" },
        fact(t("الأولوية", "Priority"), priorityTag(task)),
        fact(t("تاريخ البدء", "Start date"), fdate(task.start_date)),
        fact(t("المكلّفون", "Assignees"), orderedAssignees(task).map((a) => userName(ctx, a.user_id)).join("، ") || "—"),
        late ? fact(t("التأخير", "Overdue"), h("span", { class: "mx-late" }, t(`متأخر ${late} يوم`, `${late} ${late === 1 ? "day" : "days"} late`))) : null),
      task.notes ? h("p", { class: "mx-text", dir: "auto" }, task.notes) : null,
      h("button", { type: "button", onClick: () => open(task.id) }, t("فتح التفاصيل", "Open details"))));
  }

  function draw() {
    const list = listed(filters);
    count.replaceChildren(`${t("العدد", "Tasks")}: ${num(list.length)}`);
    // each status choice carries how many tasks it would show
    const pool = listed({ ...filters, status: "" });
    for (const o of statusOptions) {
      const n = o.value ? pool.filter((x) => displayStatus(x) === o.value).length : pool.length;
      o.replaceChildren(`${o.value ? label(STATUS, o.value) : t("كل الحالات", "All statuses")} (${num(n)})`);
    }
    results.replaceChildren(list.length
      ? h("div", { class: "table-wrap mx-wrap" }, h("table", { class: "mx-table mx-tasks" },
        h("thead", {}, h("tr", {}, HEADS().map((x) => h("th", {}, x)))),
        h("tbody", {}, list.flatMap((task) => (expanded.has(task.id) ? [row(task), more(task)] : [row(task)])))))
      : h("div", { class: "card mut" }, filters.archived ? t("لا توجد تكليفات مؤرشفة مطابقة.", "No matching archived tasks.") : t("لا توجد تكليفات مطابقة.", "No matching tasks.")));
  }

  ctx.reload = async () => {
    try { await load(); draw(); } catch (err) { toast(err.message, "err"); }
  };

  await load();

  const set = (key, value) => { filters[key] = value; draw(); };
  const select = (key, name, items) => h("select", { "aria-label": name, value: filters[key], onChange: (e) => set(key, e.target.value) }, items);
  if (filters.unit && !ctx.units.has(filters.unit)) filters.unit = "";

  const statusOptions = [h("option", { value: "" }), ...options(STATUS)];
  const archive = h("button", { type: "button", class: "mx-archive", "aria-pressed": String(filters.archived), onClick: () => {
    set("archived", !filters.archived);
    archive.setAttribute("aria-pressed", String(filters.archived));
    setExport();
  } }, icon("archive"), t("الأرشيف", "Archive"));

  // the server's CSV covers every visible task, so "my tasks" offers neither direction
  const exportLink = own ? null : h("a", { class: "btn", download: "tasks.csv" }, icon("download"), t("تصدير", "Export"));
  const setExport = () => exportLink?.setAttribute("href", `/api/export.csv?archived=${filters.archived ? 1 : 0}`);
  setExport();

  const fileInput = own ? null : h("input", { type: "file", accept: ".csv,text/csv", hidden: true, onChange: async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) await importFlow(ctx, file);
  } });

  const manager = isTop(me.user) || me.scope.length > 0;
  const filterBar = h("div", { class: "toolbar mx-toolbar" },
    h("div", { class: "mx-searchbox" }, icon("search"),
      h("input", { type: "search", class: "mx-search", value: filters.q, placeholder: t("بحث في التكليفات…", "Search tasks…"), "aria-label": t("بحث", "Search"), onInput: (e) => set("q", e.target.value) })),
    select("status", t("الحالة", "Status"), statusOptions),
    select("unit", t("الإدارة", "Department"), [h("option", { value: "" }, t("كل الإدارات", "All departments")), ...unitTree(ctx).filter((x) => !x.unit.archived).map(unitOption)]),
    select("priority", t("الأولوية", "Priority"), [h("option", { value: "" }, t("كل الأولويات", "All priorities")), ...options(PRIORITY)]),
    select("sort", t("الترتيب", "Sort"), Object.entries(SORTS).map(([k, [name]]) => h("option", { value: k }, t(...name)))),
    h("button", { type: "button", class: "mx-print", onClick: () => print() }, icon("print"), t("طباعة / PDF", "Print / PDF")));
  const actionBar = h("div", { class: "toolbar mx-toolbar" },
    own ? null : h("button", { type: "button", onClick: () => fileInput.click() }, icon("upload"), t("استيراد", "Import")),
    fileInput,
    exportLink,
    archive,
    manager || me.user.unit_id ? h("button", { type: "button", class: "primary", onClick: () => openForm(ctx, null, ctx.reload) }, icon("plus"), manager ? t("تكليف جديد", "New task") : t("اقتراح تكليف", "Propose task")) : null,
    count);

  main.replaceChildren(filterBar, actionBar, results);
  draw();
}
