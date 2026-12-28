/** Planning dialogs: objective create/edit and task linking. */
import { h, api, modal, field, toast } from "../ui.js";
import { t } from "../i18n.js";
import { isTop, managesUnit, unitTree, unitOption, subtreeIds, errorBox, showError, statusTag } from "./matrix-common.js";

/** mirrors the server: may this person see objectives of the unit? */
function personSees(ctx, person, unitId) {
  if (isTop(person) || ctx.units.get(unitId)?.kind === "office") return true;
  for (let u = ctx.units.get(person.unit_id); u; u = ctx.units.get(u.parent_id)) if (u.id === unitId) return true;
  return !!person.is_head && !!person.unit_id && subtreeIds(ctx, person.unit_id).has(unitId);
}

const quarterSelect = (value) => h("select", { "aria-label": t("الربع", "Quarter"), value }, [1, 2, 3, 4].map((q) => h("option", { value: q }, t(`الربع ${q}`, `Q${q}`))));

/** title + quarter + add button; add(title, quarter) */
export function milestoneInput(add) {
  const title = h("input", { dir: "auto", maxlength: 300, placeholder: t("مرحلة جديدة…", "New milestone…"), "aria-label": t("مرحلة جديدة", "New milestone") });
  const quarter = quarterSelect(Math.floor(new Date().getMonth() / 3) + 1);
  const submit = () => {
    const value = title.value.trim();
    if (!value) return title.focus();
    add(value, Number(quarter.value));
    title.value = "";
  };
  title.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
  return h("div", { class: "plan-add no-print" }, title, quarter, h("button", { type: "button", onClick: submit }, t("إضافة", "Add")));
}

export function objectiveForm(ctx, objective, year, onSaved) {
  const { me } = ctx;
  const o = objective;
  const units = unitTree(ctx).filter(({ unit }) => unit.id === o?.unit_id || (!unit.archived && managesUnit(me, unit.id)));
  const title = h("input", { required: true, maxlength: 300, dir: "auto", value: o?.title ?? "" });
  const description = h("textarea", { dir: "auto", maxlength: 5000, value: o?.description ?? "" });
  const unit = h("select", { required: true, value: o?.unit_id ?? (units.some((x) => x.unit.id === me.user.unit_id) ? me.user.unit_id : units[0]?.unit.id), onChange: () => owners() }, units.map(unitOption));
  const yearInput = h("input", { type: "number", required: true, min: 2000, max: 2100, value: o?.year ?? year });
  const weight = h("input", { type: "number", required: true, min: "0.01", max: 1000, step: "any", value: o?.weight ?? 1 });
  const due = h("input", { type: "date", value: o?.due_date ?? "" });
  const owner = h("select", {});
  function owners(selected = owner.value) {
    const list = [...ctx.users.values()].filter((u) => u.id === o?.owner_id ||
      (u.active && (isTop(me.user) || me.scope.includes(u.unit_id)) && personSees(ctx, u, unit.value)));
    owner.replaceChildren(h("option", { value: "" }, t("بدون مسؤول", "No owner")), ...list.map((u) => h("option", { value: u.id }, u.name)));
    owner.value = list.some((u) => u.id === selected) ? selected : "";
  }
  owners(o?.owner_id ?? "");

  const drafts = [];
  const draftList = h("ul", { class: "mx-list" });
  const drawDrafts = () => draftList.replaceChildren(...drafts.map((m, i) => h("li", {},
    h("span", { class: "tag" }, t(`الربع ${m.quarter}`, `Q${m.quarter}`)), h("span", { dir: "auto" }, m.title), h("span", { class: "spacer" }),
    h("button", { type: "button", class: "danger", "aria-label": t("إزالة", "Remove"), onClick: () => { drafts.splice(i, 1); drawDrafts(); } }, "✕"))));

  const error = errorBox();
  const save = h("button", { class: "primary", type: "submit" }, o ? t("حفظ", "Save") : t("إنشاء الهدف", "Create objective"));
  const form = h("form", { onSubmit: async (e) => {
    e.preventDefault();
    showError(error);
    const body = {
      title: title.value.trim(), description: description.value.trim(), unit_id: unit.value, year: Number(yearInput.value),
      weight: Number(weight.value), due_date: due.value || null, owner_id: owner.value || null,
    };
    if (!o) body.milestones = drafts;
    save.disabled = true;
    try {
      await api(o ? "/api/plan/objectives/" + o.id : "/api/plan/objectives", { method: o ? "PATCH" : "POST", body });
      dialog.close();
      toast(t("تم الحفظ", "Saved"));
      await onSaved(body.year);
    } catch (err) { showError(error, err.message); save.disabled = false; }
  } },
    field(t("الهدف", "Objective"), title),
    field(t("الوصف", "Description"), description),
    h("div", { class: "grid" }, field(t("الوحدة", "Unit"), unit), field(t("المسؤول", "Owner"), owner),
      field(t("السنة", "Year"), yearInput), field(t("الوزن", "Weight"), weight), field(t("تاريخ الاستحقاق", "Due date"), due)),
    o ? null : h("fieldset", { class: "mx-set" }, h("legend", {}, t("المراحل الربعية", "Quarterly milestones")), draftList,
      milestoneInput((text, quarter) => { drafts.push({ title: text, quarter }); drawDrafts(); })),
    error, h("div", { class: "toolbar" }, save));
  const dialog = modal(o ? t("تعديل الهدف", "Edit objective") : t("هدف جديد", "New objective"), form);
}

export async function linkTaskDialog(ctx, objective, onLinked) {
  const { tasks } = await api("/api/tasks?archived=0");
  const linked = new Set(objective.tasks.map((x) => x.id));
  const free = tasks.filter((x) => !linked.has(x.id));
  const list = h("ul", { class: "mx-list plan-pick" });
  const error = errorBox();
  const search = h("input", { type: "search", class: "mx-search", placeholder: t("بحث بالعنوان أو الرمز…", "Search title or code…"), "aria-label": t("بحث", "Search"), onInput: () => draw() });
  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = free.filter((x) => !q || `${x.code} ${x.title}`.toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map((x) => h("li", {},
      h("bdi", { class: "mut" }, x.code), h("span", { dir: "auto" }, x.title), statusTag(x), h("span", { class: "spacer" }),
      h("button", { type: "button", onClick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;
        showError(error);
        try {
          await api(`/api/plan/objectives/${objective.id}/tasks`, { method: "POST", body: { task_id: x.id } });
          free.splice(free.indexOf(x), 1);
          draw();
          await onLinked();
        } catch (err) { showError(error, err.message); button.disabled = false; }
      } }, t("ربط", "Link")))) : [h("li", { class: "mut" }, t("لا توجد تكليفات متاحة للربط.", "No tasks available to link."))]));
  }
  draw();
  modal(t("ربط تكليف بالهدف", "Link a task"), h("div", {}, h("p", { class: "mut", dir: "auto" }, objective.title), h("div", { class: "toolbar" }, search), error, list));
}
