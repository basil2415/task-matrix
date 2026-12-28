/** Shared helpers for the task matrix page. */
import { h } from "../ui.js";
import { percent } from "../kit.js";
import { t, STATUS, PRIORITY, label, displayStatus } from "../i18n.js";

export const APPROVAL = { pending: ["بانتظار الاعتماد", "Pending approval"], rejected: ["مرفوض", "Rejected"] };

export const isTop = (user) => user.role === "gm" || user.role === "exec";
export const managesUnit = (me, unitId) => isTop(me.user) || me.scope.includes(unitId);

export const userName = (ctx, id) => ctx.users.get(id)?.name ?? "—";
export const unitName = (ctx, id) => ctx.units.get(id)?.name ?? "—";

/** assignees with the owner first */
export const orderedAssignees = (task) => [...task.assignees].sort((a, b) => (b.user_id === task.owner_id) - (a.user_id === task.owner_id));

/** units in tree order as [{unit, depth}] */
export function unitTree(ctx) {
  const all = [...ctx.units.values()], out = [], seen = new Set();
  const walk = (unit, depth) => {
    if (seen.has(unit.id)) return;
    seen.add(unit.id);
    out.push({ unit, depth });
    for (const child of all) if (child.parent_id === unit.id) walk(child, depth + 1);
  };
  for (const u of all) if (!ctx.units.has(u.parent_id)) walk(u, 0);
  return out;
}

export function subtreeIds(ctx, id) {
  const out = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const u of ctx.units.values()) if (!out.has(u.id) && out.has(u.parent_id)) { out.add(u.id); grew = true; }
  }
  return out;
}

export const unitOption = ({ unit, depth }) => h("option", { value: unit.id }, "\u00a0\u00a0".repeat(depth) + unit.name);
export const options = (map) => Object.keys(map).map((k) => h("option", { value: k }, label(map, k)));

export const tag = (map, key) => h("span", { class: "tag " + key }, label(map, key));
export const statusTag = (task) => tag(STATUS, displayStatus(task));
export const priorityTag = (task) => tag(PRIORITY, task.priority);
export const approvalTag = (task) => (APPROVAL[task.approval] ? h("span", { class: "tag " + (task.approval === "rejected" ? "rejected" : "progress") }, label(APPROVAL, task.approval)) : null);

export const progressBar = (pct) => h("div", { class: "mx-progress" + (pct >= 100 ? " full" : ""), role: "progressbar", "aria-valuenow": pct, "aria-valuemin": 0, "aria-valuemax": 100 },
  h("i", { style: `width:${Number(pct) || 0}%` }), h("span", {}, percent(pct)));

export const when = (iso) => (iso ? h("bdi", { class: "mut" }, new Date(iso).toLocaleString("sv").slice(0, 16)) : null);
export const day = (date) => (date ? h("bdi", {}, date) : "—");

export const errorBox = () => h("div", { class: "mx-error", role: "alert", hidden: true });
export function showError(box, message) {
  box.hidden = !message;
  box.replaceChildren(message || "");
  if (message) box.scrollIntoView?.({ block: "nearest" });
}

export const taskRef = (ctx, id) => {
  const task = ctx.tasks.get(id);
  return task ? `${task.code} · ${task.title}` : t("تكليف غير ظاهر لك", "A task you cannot see");
};

const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w.replace(/^ال/, "")][0] ?? "").join("\u200c");
export const avatar = (name) => h("span", { class: "avatar", title: name, "aria-hidden": "true" }, initials(name));
export function people(names) {
  if (!names.length) return h("span", { class: "mut" }, t("غير مسند", "Unassigned"));
  return h("span", { class: "people", title: names.join("، ") },
    h("span", { class: "stack" }, names.slice(0, 3).map(avatar)),
    h("span", { dir: "auto" }, names[0] + (names.length > 1 ? ` +${names.length - 1}` : "")));
}

/** whole days a task is past its due date (0 = not late) */
export function daysLate(task) {
  if (displayStatus(task) !== "delayed") return 0;
  return Math.round((Date.parse(new Date().toLocaleDateString("sv")) - Date.parse(task.due_date)) / 864e5);
}

/** one bar for done / in progress / not started / late; each key filters when onPick is given */
export function statusLedger(tasks, active, onPick) {
  const keys = ["done", "progress", "notstarted", "delayed"];
  const count = Object.fromEntries(keys.map((k) => [k, tasks.filter((x) => displayStatus(x) === k).length]));
  return h("div", { class: "ledger" },
    h("div", { class: "ledger-bar", "aria-hidden": "true" }, keys.map((k) => (count[k] ? h("i", { class: "s-" + k, style: `flex:${count[k]}` }) : null))),
    h("div", { class: "ledger-keys" }, keys.map((k) => h("button", { type: "button", "aria-pressed": String(active === k), disabled: !onPick, onClick: () => onPick?.(active === k ? "" : k) },
      h("s", { class: "s-" + k }), h("b", {}, count[k]), h("span", {}, label(STATUS, k))))));
}

/** activity.detail holds server keys (status, field names, decision): make them readable */
const FIELDS = {
  title: ["العنوان", "title"], unit_id: ["الوحدة", "unit"], priority: ["الأولوية", "priority"], pct: ["النسبة", "progress"],
  start_date: ["تاريخ البدء", "start date"], due_date: ["تاريخ الاستحقاق", "due date"], notes: ["الملاحظات", "notes"],
  assignees: ["المكلفون", "assignees"], units: ["الوحدات المشاركة", "shared units"], deps: ["الاعتماديات", "dependencies"],
  "share done": ["أنجز حصته", "share done"], "share reopened": ["أعاد فتح حصته", "share reopened"],
};

export function activityDetail({ action, detail: d }) {
  if (action === "status") return label(STATUS, d);
  if (action === "decide") return d === "approved" ? t("اعتماد", "Approved") : d.replace(/^rejected:/, t("رفض:", "Rejected:"));
  return d ? d.split(",").map((k) => label(FIELDS, k)).join(t("، ", ", ")) : "";
}
