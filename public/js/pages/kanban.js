import { h, api, toast } from "../ui.js";
import { icon, num, fdate } from "../kit.js";
import { unitTree, unitName } from "./matrix-common.js";
import { t, label, STATUS, PRIORITY, displayStatus } from "../i18n.js";

const COLUMNS = ["notstarted", "progress", "done"];
const RANK = Object.keys(PRIORITY);
const order = (a, b) => RANK.indexOf(a.priority) - RANK.indexOf(b.priority) || (a.due_date || "9999").localeCompare(b.due_date || "9999");

let view = "status"; // kept while the user moves between pages

export default async function (main) {
  const board = h("div", { class: "kanban" });
  const summary = h("span", { class: "mut", "aria-live": "polite" });
  const ctx = { units: new Map() };
  let tasks = [], names = new Map(), busy = false;

  async function load() {
    const [list, dir] = await Promise.all([api("/api/tasks?archived=0"), api("/api/directory")]);
    names = new Map(dir.users.map((u) => [u.id, u.name]));
    ctx.units = new Map(dir.units.map((u) => [u.id, u]));
    tasks = list.tasks.filter((x) => x.approval === "approved" && !x.archived).sort(order);
    render();
  }

  const movable = (task) => task.can.edit || task.can.complete;

  async function move(id, status) {
    const task = tasks.find((x) => x.id === id);
    if (busy || !task || !movable(task) || task.status === status) return;
    busy = true;
    board.setAttribute("aria-busy", "true");
    try {
      await api("/api/tasks/" + encodeURIComponent(id), { method: "PATCH", body: { status } });
    } catch (err) {
      toast(err.message, "err");
    }
    // reload either way: success may change pct/shares, a refusal must reset the select
    try {
      await load();
      board.querySelector(`[data-id="${CSS.escape(id)}"] select`)?.focus();
    } catch (err) {
      toast(err.message, "err");
      render();
    } finally {
      busy = false;
      board.removeAttribute("aria-busy");
    }
  }

  function card(task) {
    const byStatus = view === "status";
    const can = byStatus && movable(task);
    const people = task.assignees.map((a) => names.get(a.user_id)).filter(Boolean);
    const details = [`${t("الإنجاز", "Progress")}: ${task.pct}%`, task.due_date && `${t("الاستحقاق", "Due")}: ${fdate(task.due_date)}`, people.join("، ")];
    return h("article", {
      class: "card", "data-id": task.id, draggable: can ? "true" : null, title: details.filter(Boolean).join("\n"),
      onDragstart: (e) => { e.dataTransfer.setData("text/plain", task.id); e.dataTransfer.effectAllowed = "move"; },
    },
      h("div", { class: "kanban-meta" },
        h("bdi", { class: "kanban-code" }, task.code),
        h("span", { class: "spacer" }),
        displayStatus(task) === "delayed" && h("span", { class: "tag delayed" }, label(STATUS, "delayed")),
        !byStatus && h("span", { class: "tag " + task.status }, label(STATUS, task.status)),
        h("span", { class: "tag " + task.priority }, label(PRIORITY, task.priority))),
      h("strong", { dir: "auto" }, task.title),
      h("div", { class: "mut", dir: "auto" }, unitName(ctx, task.unit_id)),
      // keyboard and touch way to move a card; shown on focus and on touch screens
      byStatus && h("select", {
        class: "kanban-move", value: task.status, disabled: !can, "aria-label": t("الحالة", "Status") + ": " + task.title,
        onChange: (e) => move(task.id, e.target.value),
      }, COLUMNS.map((s) => h("option", { value: s }, label(STATUS, s)))));
  }

  /** a column; only the status view accepts dropped cards */
  function column(key, title, items, status) {
    const drop = status ? {
      onDragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); },
      onDragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove("over"); },
      onDrop: (e) => {
        e.preventDefault();
        e.currentTarget.classList.remove("over");
        move(e.dataTransfer.getData("text/plain"), status);
      },
    } : {};
    return h("section", { class: "kanban-col " + key, ...drop },
      h("h3", {}, h("s", { class: "dot" }), h("span", { dir: "auto" }, title), h("span", { class: "spacer" }), h("b", {}, num(items.length))),
      h("div", { class: "kanban-list" }, items.map(card),
        !items.length && h("p", { class: "mut" }, t("لا توجد تكليفات", "No tasks"))));
  }

  function render() {
    const byStatus = view === "status";
    board.className = "kanban" + (byStatus ? "" : " by-unit");
    summary.replaceChildren(t(`${num(tasks.length)} تكليف`, `${num(tasks.length)} ${tasks.length === 1 ? "task" : "tasks"}`),
      byStatus ? t(" · اسحب البطاقة لتغيير حالتها", " · drag a card to change its status") : "");
    board.replaceChildren(...(byStatus
      ? COLUMNS.map((s) => column(s, label(STATUS, s), tasks.filter((x) => x.status === s), s))
      : unitTree(ctx).map(({ unit }) => [unit, tasks.filter((x) => x.unit_id === unit.id)])
        .filter(([, items]) => items.length)
        .map(([unit, items]) => column("unit", unit.name, items))));
  }

  const tab = (key, iconName, text) => h("button", { type: "button", "aria-pressed": String(view === key), onClick: () => {
    view = key;
    for (const [k, b] of tabs) b.setAttribute("aria-pressed", String(k === key));
    render();
  } }, icon(iconName), text);
  const tabs = [];
  tabs.push(["status", tab("status", "overview", t("حسب الحالة", "By status"))]);
  tabs.push(["unit", tab("unit", "layers", t("حسب الإدارة", "By department"))]);

  await load();
  main.replaceChildren(h("div", { class: "toolbar" }, h("div", { class: "tabs" }, tabs.map(([, b]) => b)), h("span", { class: "spacer" }), summary), board);
}
