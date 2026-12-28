/** Create / edit form. Only changed fields are sent on edit. */
import { h, api, modal, field, toast } from "../ui.js";
import { t, STATUS, PRIORITY } from "../i18n.js";
import { isTop, managesUnit, orderedAssignees, unitTree, unitOption, options, unitName, errorBox, showError, taskRef } from "./matrix-common.js";

/** checkbox list with an optional filter; items: [{id, text}] */
function checklist(title, items, selected) {
  const chosen = new Set(selected);
  const summary = h("summary", {});
  const count = () => summary.replaceChildren(`${title} (${chosen.size})`);
  const rows = items.map(({ id, text }) => ({
    text: text.toLowerCase(),
    el: h("label", { class: "mx-check" }, h("input", { type: "checkbox", checked: chosen.has(id), onChange: (e) => { e.target.checked ? chosen.add(id) : chosen.delete(id); count(); } }), h("span", { dir: "auto" }, text)),
  }));
  const search = items.length > 8 ? h("input", { type: "search", placeholder: t("تصفية…", "Filter…"), onInput: (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const r of rows) r.el.hidden = !!q && !r.text.includes(q);
  } }) : null;
  count();
  const el = h("details", { class: "field mx-checklist" }, summary, search,
    h("div", { class: "mx-checks" }, rows.length ? rows.map((r) => r.el) : h("span", { class: "mut" }, t("لا يوجد", "None available"))));
  return { el, value: () => [...chosen] };
}

function assigneeEditor(ctx, initial, onChange) {
  const { me, users } = ctx;
  const rows = initial.map((a) => ({ user_id: a.user_id, weight: a.weight, note: a.note || "" }));
  const assignable = [...users.values()].filter((u) => u.active && (isTop(me.user) || me.scope.includes(u.unit_id)));
  const list = h("div", {});
  const picker = h("select", { "aria-label": t("إضافة مكلّف", "Add assignee"), onChange: () => {
    if (!picker.value) return;
    rows.push({ user_id: picker.value, weight: 1, note: "" });
    draw();
  } });
  const describe = (u) => `${u.name} — ${unitName(ctx, u.unit_id)} (${t("مفتوحة", "open")}: ${u.open_count ?? 0})`;
  function draw() {
    list.replaceChildren(...rows.map((row, i) => {
      const u = users.get(row.user_id);
      return h("div", { class: "mx-assignee" },
        h("div", { class: "mx-who" }, h("strong", { dir: "auto" }, u?.name ?? "—"),
          i === 0 ? h("span", { class: "tag" }, t("المسؤول", "Owner")) : null,
          h("span", { class: "mut" }, `${t("تكليفات مفتوحة", "Open tasks")}: ${u?.open_count ?? 0}`)),
        h("input", { type: "number", min: "0.01", step: "any", required: true, class: "mx-weight", value: row.weight, title: t("الوزن", "Weight"), "aria-label": t("الوزن", "Weight"), onInput: (e) => { row.weight = e.target.value; } }),
        h("input", { class: "mx-note", dir: "auto", value: row.note, placeholder: t("ملاحظة", "Note"), "aria-label": t("ملاحظة", "Note"), onInput: (e) => { row.note = e.target.value; } }),
        h("button", { type: "button", class: "icon danger", "aria-label": t("إزالة", "Remove"), onClick: () => { rows.splice(i, 1); draw(); } }, "✕"));
    }));
    const free = assignable.filter((u) => !rows.some((r) => r.user_id === u.id));
    picker.replaceChildren(h("option", { value: "" }, t("+ إضافة مكلّف…", "+ Add assignee…")), ...free.map((u) => h("option", { value: u.id }, describe(u))));
    picker.value = "";
    onChange(rows.length);
  }
  const el = h("fieldset", { class: "mx-set" }, h("legend", {}, t("المكلّفون (الأول هو المسؤول) والأوزان", "Assignees (first is the owner) and weights")), list, picker);
  return { el, draw, value: () => rows.map((r) => ({ user_id: r.user_id, weight: Number(r.weight), note: r.note.trim() })) };
}

export function openForm(ctx, task, onSaved) {
  const { me } = ctx;
  const own = me.user.unit_id;
  const units = unitTree(ctx).filter(({ unit }) => unit.id === task?.unit_id || (!unit.archived && (managesUnit(me, unit.id) || (!task && unit.id === own))));
  const unit = h("select", { required: true, value: task?.unit_id ?? (units.some((x) => x.unit.id === own) ? own : units[0]?.unit.id), onChange: () => sync() }, units.map(unitOption));
  const title = h("input", { required: true, dir: "auto", value: task?.title ?? "" });
  const priority = h("select", { value: task?.priority ?? "medium" }, options(PRIORITY));
  const { delayed, ...stored } = STATUS;
  const status = h("select", { value: task?.status ?? "notstarted", onChange: () => { if (status.value === "done") pct.value = 100; } }, options(stored));
  const pct = h("input", { type: "number", min: 0, max: 100, step: 1, value: task?.pct ?? 0 });
  const start = h("input", { type: "date", value: task?.start_date ?? "" });
  const due = h("input", { type: "date", value: task?.due_date ?? "" });
  const notes = h("textarea", { dir: "auto", value: task?.notes ?? "" });

  const sharedIds = task?.units ?? [];
  const shared = checklist(t("وحدات مشاركة", "Shared units"),
    unitTree(ctx).filter(({ unit: u }) => !u.archived || sharedIds.includes(u.id)).map(({ unit: u }) => ({ id: u.id, text: u.name })), sharedIds);
  const depIds = task?.deps ?? [];
  const depChoices = [...ctx.tasks.values()].filter((x) => x.id !== task?.id && (!x.archived || depIds.includes(x.id))).map((x) => x.id);
  const deps = checklist(t("يعتمد على", "Depends on"), [...new Set([...depChoices, ...depIds])].map((id) => ({ id, text: taskRef(ctx, id) })), depIds);

  let count = 0;
  const assignees = assigneeEditor(ctx, task ? orderedAssignees(task) : [], (n) => { count = n; sync(); });
  const statusField = field(t("الحالة", "Status"), status);
  const pctField = field(t("نسبة الإنجاز %", "Progress %"), pct);
  const hint = h("p", { class: "mx-hint" });
  const sharedWrap = h("div", {}, shared.el);

  const proposing = () => !task && !managesUnit(me, unit.value);
  const ownPending = () => !task && !isTop(me.user) && assignees.value()[0]?.user_id === me.user.id;
  function sync() {
    const proposal = proposing();
    const locked = !!task && task.approval !== "approved";
    assignees.el.hidden = sharedWrap.hidden = proposal;
    statusField.hidden = pctField.hidden = proposal || locked || ownPending();
    pct.disabled = count > 1;
    pct.title = count > 1 ? t("تُحسب من الحصص", "Calculated from shares") : "";
    hint.hidden = !(proposal || (!task && !isTop(me.user)));
    hint.replaceChildren(proposal
      ? t("سيُرسل هذا كمقترح باسمك وينتظر اعتماد المدير.", "This is sent as a proposal under your name and waits for a manager's approval.")
      : t("إذا كنت من المكلّفين بالتكليف فسينتظر الاعتماد.", "If you are one of the assignees it will wait for approval."));
  }
  assignees.draw();

  const error = errorBox();
  const save = h("button", { class: "primary", type: "submit" }, task ? t("حفظ", "Save") : managesUnit(me, unit.value) ? t("إنشاء", "Create") : t("إرسال المقترح", "Send proposal"));

  function read() {
    return {
      title: title.value.trim(), unit_id: unit.value, priority: priority.value, status: status.value, pct: Number(pct.value),
      start_date: start.value || null, due_date: due.value || null, notes: notes.value,
      assignees: assignees.value(), units: shared.value().filter((id) => id !== unit.value), deps: deps.value(),
    };
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const initial = task ? read() : null;

  async function submit(e) {
    e.preventDefault();
    showError(error);
    let body = read();
    if (task) {
      body = Object.fromEntries(Object.entries(body).filter(([k, v]) => !same(v, initial[k])));
      // computed or implied by the server
      if (count > 1 || body.status === "done") delete body.pct;
      if (!Object.keys(body).length) return dialog.close();
    } else if (proposing()) {
      for (const k of ["assignees", "units", "status", "pct"]) delete body[k];
    } else if (ownPending()) {
      delete body.status;
      delete body.pct;
    } else if (count > 1) delete body.pct;
    save.disabled = true;
    try {
      const out = await api(task ? "/api/tasks/" + task.id : "/api/tasks", { method: task ? "PATCH" : "POST", body });
      dialog.close();
      toast(t("تم الحفظ", "Saved"));
      await onSaved(task?.id ?? out.id);
    } catch (err) {
      showError(error, err.message);
      save.disabled = false;
    }
  }

  const form = h("form", { onSubmit: submit },
    field(t("العنوان", "Title"), title),
    h("div", { class: "grid" }, field(t("الوحدة المالكة", "Owning unit"), unit), field(t("الأولوية", "Priority"), priority),
      field(t("تاريخ البدء", "Start date"), start), field(t("تاريخ الاستحقاق", "Due date"), due), statusField, pctField),
    hint, assignees.el, sharedWrap, deps.el,
    field(t("ملاحظات", "Notes"), notes),
    error,
    h("div", { class: "toolbar" }, save));
  const dialog = modal(task ? `${t("تعديل", "Edit")} ${task.code}` : managesUnit(me, unit.value) ? t("تكليف جديد", "New task") : t("اقتراح تكليف", "Propose a task"), form);
  return dialog;
}
