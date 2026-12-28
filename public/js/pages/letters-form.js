/** Compose / edit dialog. */
import { h, api, modal, field, toast } from "../ui.js";
import { t } from "../i18n.js";
import { errorBox, showError, unitTree, unitName, userName, options } from "./matrix-common.js";
import { KINDS, partyLabel } from "./letters-common.js";

export async function openLetterForm(ctx, letter, kind, done) {
  const { tasks } = await api("/api/tasks?archived=0");
  const present = new Map((letter?.recipients ?? []).map((r) => [r.user_id, r]));
  const picked = new Set(present.keys()), pickedUnits = new Set();

  const kindSelect = h("select", { value: letter?.kind ?? kind, disabled: !!letter, onChange: () => { partyText.textContent = partyLabel(kindSelect.value); } }, options(Object.fromEntries(Object.entries(KINDS).filter(([k]) => k.split("_")[0] === (letter?.kind ?? kind).split("_")[0]))));
  const number = h("input", { maxlength: 50, dir: "ltr", value: letter?.number ?? "", placeholder: t("يُولَّد تلقائياً", "Automatic") });
  const date = h("input", { type: "date", required: true, value: letter?.date ?? new Date().toLocaleDateString("sv") });
  const party = h("input", { maxlength: 300, dir: "auto", value: letter?.party ?? "" });
  const partyText = h("span", {}, partyLabel(kindSelect.value));
  const subject = h("input", { maxlength: 300, required: true, dir: "auto", value: letter?.subject ?? "" });
  const body = h("textarea", { maxlength: 20000, rows: 7, dir: "auto" });
  body.value = letter?.body ?? "";

  const linked = letter?.task;
  const choices = linked && !tasks.some((x) => x.id === linked.id) ? [linked, ...tasks] : tasks;
  const task = h("select", { value: linked?.id ?? "" }, h("option", { value: "" }, t("بدون ربط", "None")),
    choices.map((x) => h("option", { value: x.id }, `${x.code} · ${x.title}`)));

  const total = h("span", { class: "mut", "aria-live": "polite" });
  const count = () => total.replaceChildren(t(`المختار: ${picked.size} شخص، ${pickedUnits.size} وحدة`, `Selected: ${picked.size} people, ${pickedUnits.size} units`));
  const check = (set, id, name, hint, locked) => h("label", { class: "mx-check" },
    h("input", { type: "checkbox", checked: set.has(id), disabled: locked, onChange: (e) => { e.target.checked ? set.add(id) : set.delete(id); count(); } }),
    h("span", { dir: "auto" }, name), hint ? h("span", { class: "mut", dir: "auto" }, hint) : null);

  const userIds = [...new Set([...present.keys(), ...ctx.compose.user_ids])].sort((a, b) => userName(ctx, a).localeCompare(userName(ctx, b), "ar"));
  const rows = userIds.map((id) => check(picked, id, userName(ctx, id), unitName(ctx, ctx.users.get(id)?.unit_id), !!present.get(id)?.ack_at));
  const find = h("input", { type: "search", class: "letters-find", placeholder: t("ابحث عن شخص…", "Find a person…"), "aria-label": t("ابحث عن شخص", "Find a person"), onInput: () => {
    const q = find.value.trim().toLowerCase();
    rows.forEach((row) => { row.hidden = !!q && !row.textContent.toLowerCase().includes(q); });
  } });
  const units = unitTree(ctx).filter((x) => ctx.compose.unit_ids.includes(x.unit.id));
  count();

  const error = errorBox();
  const save = h("button", { class: "primary" }, letter ? t("حفظ التعديلات", "Save changes") : t("تسجيل وإرسال", "Record and send"));
  let dialog;
  const form = h("form", { onSubmit: async (e) => {
    e.preventDefault();
    showError(error);
    save.disabled = true;
    const data = { kind: kindSelect.value, number: number.value, date: date.value, party: party.value, subject: subject.value, body: body.value, users: [...picked], units: [...pickedUnits] };
    // only send the link when it was changed, so a link the editor cannot see survives
    if (task.value !== (linked?.id ?? "")) data.task_id = task.value || null;
    try {
      await api(letter ? "/api/letters/" + letter.id : "/api/letters", { method: letter ? "PATCH" : "POST", body: data });
      toast(t("تم الحفظ", "Saved"));
      dialog.close();
      await done(data.kind);
    } catch (err) {
      showError(error, err.message);
      save.disabled = false;
    }
  } },
    h("div", { class: "grid" }, field(t("النوع", "Kind"), kindSelect), field(t("الرقم", "Number"), number), field(t("التاريخ", "Date"), date)),
    h("label", { class: "field" }, partyText, party),
    field(t("الموضوع", "Subject"), subject),
    field(t("النص", "Text"), body),
    field(t("تكليف مرتبط", "Linked task"), task),
    h("fieldset", { class: "mx-set" }, h("legend", {}, t("المستلمون", "Recipients")), total,
      units.length ? h("details", { class: "mx-checklist" }, h("summary", {}, t("وحدات كاملة (تشمل الوحدات الفرعية)", "Whole units (including sub-units)")),
        h("div", { class: "mx-checks" }, units.map((x) => check(pickedUnits, x.unit.id, "\u00a0\u00a0".repeat(x.depth) + x.unit.name)))) : null,
      userIds.length ? [find, h("div", { class: "mx-checks" }, rows)] : h("p", { class: "mut" }, t("لا يوجد أشخاص يمكنك مخاطبتهم.", "There is nobody you can address."))),
    letter ? h("p", { class: "mx-hint" }, t("تغيير الموضوع أو النص يلغي الاطلاع والإقرار السابقين ويعيد تنبيه المستلمين.", "Changing the subject or text clears earlier seen and acknowledgement records and notifies recipients again.")) : null,
    error,
    h("div", { class: "toolbar" }, save, h("button", { type: "button", onClick: () => dialog.close() }, t("إلغاء", "Cancel"))));

  dialog = modal(letter ? t("تعديل", "Edit") : (kind.startsWith("decision") ? t("قرار جديد", "New decision") : t("خطاب جديد", "New letter")), form);
}
