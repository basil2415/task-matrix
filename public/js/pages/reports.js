/** Unit analysis (scoped by the server) and the audit log. */
import { h, api, toast } from "../ui.js";
import { t, label, STATUS, PRIORITY } from "../i18n.js";
import { icon, kpi, donut, num, percent } from "../kit.js";
import { when, errorBox, showError, activityDetail } from "./matrix-common.js";

// kept while the user moves between pages
const state = { from: "", to: "", unit: "", member: "", group: "" };
const logState = { from: "", to: "" };

const ACTIONS = {
  create: ["أنشأ التكليف", "Created"], update: ["عدّل التكليف", "Edited"], status: ["غيّر الحالة", "Changed status"],
  decide: ["بتّ في الطلب", "Decided"], archive: ["أرشف", "Archived"], restore: ["استعاد", "Restored"],
};
const STATUS_COLORS = { done: "green", progress: "amber", notstarted: "idle", delayed: "red" };
const PRIORITY_COLORS = { urgent: "red", high: "amber", medium: "blue", low: "idle" };
const GROUPS = [["", ["الكل", "All"]], ["circle", ["الدوائر", "Circles"]], ["department", ["الإدارات", "Departments"]], ["section", ["الأقسام", "Sections"]]];
const COUNTS = ["assigned", "done", "done_on_time", "done_with_due", "overdue", "open", "in_progress"];
const ratio = (part, whole) => (whole ? Math.round((100 * part) / whole) : null);

const card = (title, iconName, ...body) => h("section", { class: "card" },
  h("div", { class: "card-head" }, h("h3", {}, title), icon(iconName)), ...body);

/** units of one kind, each carrying the totals of everything beneath it */
function grouped(data, kind) {
  if (!kind) return data.units;
  const byId = new Map(data.unit_options.map((u) => [u.id, u]));
  const rows = new Map(data.unit_options.filter((u) => u.kind === kind).map((u) => [u.id, { ...u, ...Object.fromEntries(COUNTS.map((k) => [k, 0])) }]));
  const shown = new Set();
  for (const unit of data.units) {
    for (let at = byId.get(unit.id); at; at = byId.get(at.parent_id)) {
      const row = rows.get(at.id);
      if (!row) continue;
      for (const k of COUNTS) row[k] += unit[k];
      shown.add(at.id);
      break;
    }
  }
  return [...rows.values()].filter((r) => shown.has(r.id))
    .map((r) => ({ ...r, completion_pct: ratio(r.done, r.assigned), on_time_pct: ratio(r.done_on_time, r.done_with_due) }));
}

const figure = (value, color) => h("td", { class: value && color ? "ov-" + color : null }, num(value));
const rate = (value) => h("td", { class: value === null ? "mut" : "ov-" + (value >= 50 ? "green" : value >= 25 ? "amber" : "red") },
  value === null ? "—" : percent(value));

function statTable(nameHead, rows, nameCell) {
  const heads = [nameHead, t("إجمالي", "Total"), t("منفذ", "Done"), t("قيد التنفيذ", "In progress"), t("متأخر", "Late"), t("الإنجاز", "Completion")];
  return h("div", { class: "ov-scroll" }, h("table", { class: "ov-table" },
    h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)))),
    h("tbody", {}, rows.length
      ? rows.map((r) => h("tr", {}, h("td", {}, nameCell(r)), figure(r.assigned), figure(r.done, "green"), figure(r.in_progress, "amber"), figure(r.overdue, "red"), rate(r.completion_pct)))
      : h("tr", {}, h("td", { colspan: heads.length, class: "mut" }, t("لا توجد بيانات", "No data"))))));
}

function statusCard(counts) {
  const keys = Object.keys(STATUS_COLORS);
  return card(t("توزيع الحالات", "Status distribution"), "pulse",
    h("div", { class: "legend" }, keys.map((k) => h("span", {}, h("s", { style: `--c:var(--${STATUS_COLORS[k]})` }), label(STATUS, k), " ", num(counts[k])))),
    donut(keys.map((k) => [counts[k], `var(--${STATUS_COLORS[k]})`])));
}

function priorityCard(counts) {
  const keys = Object.keys(PRIORITY_COLORS);
  // four equal gridlines ending on a round number at or above the largest bar
  const step = Math.max(1, Math.ceil(Math.max(...keys.map((k) => counts[k])) / 4));
  const top = step * 4;
  return card(t("توزيع الأولويات", "Priority distribution"), "chart",
    h("div", { class: "ov-chart", role: "img", "aria-label": keys.map((k) => `${label(PRIORITY, k)} ${counts[k]}`).join(", ") },
      h("div", { class: "ov-axis" }, [4, 3, 2, 1, 0].map((i) => h("span", {}, String(i * step)))),
      keys.map((k) => h("div", { class: "ov-col", title: `${label(PRIORITY, k)}: ${counts[k]}` },
        h("div", {}, h("i", { style: `height:${(100 * counts[k]) / top}%;background:var(--${PRIORITY_COLORS[k]})` })),
        h("span", {}, label(PRIORITY, k))))));
}

// a cell a spreadsheet would run as a formula gets a leading quote
const safe = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

function exportCsv(data) {
  const line = (cells) => cells.map(safe).join(",");
  const row = (type, name, r) => line([type, name, r.assigned, r.done, r.in_progress, r.overdue, r.completion_pct]);
  const text = [
    line([t("النوع", "Type"), t("الاسم", "Name"), t("إجمالي", "Total"), t("منفذ", "Done"), t("قيد التنفيذ", "In progress"), t("متأخر", "Late"), t("نسبة الإنجاز", "Completion %")]),
    ...grouped(data, state.group).map((u) => row(t("وحدة", "Unit"), u.name, u)),
    ...data.people.map((p) => row(t("شخص", "Person"), p.name, p)),
  ].join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" }));
  h("a", { href: url, download: "unit-analysis.csv" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const dateInput = (store, key, name, onPick) => h("label", { class: "ov-date" }, h("span", {}, name),
  h("input", { type: "date", value: store[key], onChange: (e) => { store[key] = e.target.value; onPick(); } }));

const query = (store, keys) => new URLSearchParams(keys.filter((k) => store[k]).map((k) => [k, store[k]]));

/** fetch-and-draw that ignores answers to superseded requests */
function loader(results, error, fetch, draw) {
  let latest = 0;
  return async () => {
    const turn = ++latest;
    try {
      const data = await fetch();
      if (turn !== latest) return;
      showError(error, "");
      draw(data);
    } catch (err) {
      if (turn !== latest) return;
      results.replaceChildren();
      showError(error, err.message);
      toast(err.message, "err");
    }
  };
}

export default async function (main) {
  const results = h("div");
  const error = errorBox();
  let current = null;
  const excel = h("button", { type: "button", disabled: true, onClick: () => current && exportCsv(current) }, t("تصدير Excel", "Export Excel"));
  const pick = (key, all) => h("select", { "aria-label": all, hidden: true, onChange: (e) => { state[key] = e.target.value; load(); } }, h("option", { value: "" }, all));
  const unitPick = pick("unit", t("كل الوحدات", "All units"));
  const memberPick = pick("member", t("كل الأعضاء", "All members"));
  const fill = (select, key, items) => {
    if (select.options.length === 1) select.append(...items.map((x) => h("option", { value: x.id }, x.name)));
    select.value = state[key];
    select.hidden = items.length < 2;
  };

  function draw(data) {
    current = data;
    excel.disabled = false;
    fill(unitPick, "unit", data.unit_options.filter((u) => !u.archived));
    fill(memberPick, "member", data.members);
    const s = data.summary;
    const table = h("div");
    const tabs = h("div", { class: "tabs" });
    const drawUnits = () => {
      tabs.replaceChildren(...GROUPS.map(([key, name]) => h("button", { type: "button", "aria-pressed": String(state.group === key), onClick: () => {
        state.group = key;
        drawUnits();
        tabs.querySelector('[aria-pressed="true"]').focus();
      } }, t(...name))));
      table.replaceChildren(statTable(t("الوحدة", "Unit"), grouped(data, state.group), (r) => h("b", { dir: "auto" }, r.name)));
    };
    drawUnits();

    results.replaceChildren(
      h("div", { class: "kpi-row" },
        kpi("blue", "target", num(s.assigned), t("إجمالي التكليفات", "Total tasks")),
        kpi("green", "check", s.completion_pct === null ? "—" : percent(s.completion_pct), t("نسبة الإنجاز", "Completion")),
        kpi("red", "alert", num(s.overdue), t("المتأخرة", "Late")),
        kpi("amber", "clock", num(data.due_soon), t("تستحق خلال ٧ أيام", "Due within 7 days"))),
      h("div", { class: "ov-pair" }, statusCard(data.statuses), priorityCard(data.priorities)),
      // a member without a unit scope only gets their own scorecard below
      data.scope === "self" ? "" : h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, icon("layers"), " ", t("الوحدات", "Units")),
          h("div", { class: "ov-group" }, h("span", {}, t("التجميع حسب", "Group by")), tabs)),
        table),
      card(data.scope === "self" ? t("بطاقة أدائي", "My scorecard") : t("الأعضاء", "Members"), "users",
        statTable(t("الشخص", "Person"), data.people, (r) => h("span", {}, h("b", { dir: "auto" }, r.name), h("div", { class: "mut", dir: "auto" }, r.unit)))),
      h("p", { class: "mut" }, t(
        "تُحتسب التكليفات المعتمدة حسب تاريخ استحقاقها (أو تاريخ إنجازها أو إنشائها إن لم يكن لها موعد). التكليف المشترك يُحسب لكل مكلّف. صف الوحدة يشمل تكليفاتها المباشرة، وعند التجميع يشمل ما تحتها.",
        "Approved tasks are counted by due date (completion or creation date when there is none). A shared task counts for every assignee. A unit row covers its own tasks; when grouped it includes the units beneath it.")));
  }

  const load = loader(results, error, () => api(`/api/reports?${query(state, ["from", "to", "unit", "member"])}`), draw);

  main.replaceChildren(
    h("div", { class: "toolbar ov-filters" }, icon("meetings"),
      dateInput(state, "from", t("من", "From"), () => load()),
      dateInput(state, "to", t("إلى", "To"), () => load()),
      unitPick, memberPick, h("span", { class: "spacer" }), excel,
      h("button", { type: "button", onClick: () => print() }, icon("print"), t("طباعة / PDF", "Print / PDF"))),
    error, results);
  await load();
}

function logTable(items) {
  if (!items.length) return h("div", { class: "card mut" }, t("لا يوجد نشاط في هذه الفترة.", "No activity in this period."));
  const heads = [t("الوقت", "When"), t("الشخص", "Person"), t("الإجراء", "Action"), t("التكليف", "Task"), t("التفاصيل", "Details")];
  return h("div", { class: "table-wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)))),
    h("tbody", {}, items.map((a) => h("tr", {},
      h("td", {}, when(a.created_at)),
      h("td", { dir: "auto" }, a.user),
      h("td", {}, label(ACTIONS, a.action)),
      h("td", { class: "ov-wrap" }, a.code ? [h("bdi", { class: "ref" }, a.code), " ", h("span", { dir: "auto" }, a.title)] : "—"),
      h("td", { class: "ov-wrap", dir: "auto" }, activityDetail(a)))))));
}

export async function audit(main) {
  const results = h("div");
  const error = errorBox();
  const load = loader(results, error, () => api(`/api/reports/activity?${query(logState, ["from", "to"])}`),
    (data) => results.replaceChildren(logTable(data.items)));
  main.replaceChildren(
    h("div", { class: "toolbar ov-filters" }, icon("history"),
      dateInput(logState, "from", t("من", "From"), () => load()),
      dateInput(logState, "to", t("إلى", "To"), () => load()),
      h("span", { class: "mut" }, t("أحدث ٢٠٠ إجراء", "Latest 200 actions"))),
    error, results);
  await load();
}
