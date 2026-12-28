/** Executive overview: headline numbers, completion, efficiency score, unit ranking and alerts. */
import { h, api } from "../ui.js";
import { t, label, PRIORITY, displayStatus } from "../i18n.js";
import { icon, kpi, donut, num, percent } from "../kit.js";

const ratio = (part, whole) => (whole ? Math.round((100 * part) / whole) : 0);
const tone = (value, good, fair) => (value >= good ? "green" : value >= fair ? "amber" : "red");
const RANK = { urgent: 0, high: 1, medium: 2, low: 3 };

/**
 * Operating efficiency out of 100:
 *   completion % + half of the in-progress (not late) % - half of the late %, kept within 0..100.
 */
const efficiency = (total, done, running, late) =>
  Math.max(0, Math.min(100, Math.round((100 * (done + 0.5 * running - 0.5 * late)) / total)));

const card = (title, iconName, ...body) => h("section", { class: "card" },
  h("div", { class: "card-head" }, h("h3", {}, title), icon(iconName)), ...body);
const empty = () => h("p", { class: "mut" }, t("لا توجد بيانات", "No data"));

export default async function (main) {
  const [list, dir, mail] = await Promise.all([api("/api/tasks?archived=0"), api("/api/directory"), api("/api/letters?archived=0")]);
  const open = list.tasks.filter((x) => !x.archived);
  const tasks = open.filter((x) => x.approval === "approved");
  const pending = open.filter((x) => x.approval === "pending" && x.can.decide);
  const count = { done: 0, progress: 0, notstarted: 0, delayed: 0 };
  for (const task of tasks) count[displayStatus(task)]++;
  const total = tasks.length;
  const complete = ratio(count.done, total);
  const score = total ? efficiency(total, count.done, count.progress, count.delayed) : null;
  const unitNames = new Map(dir.units.map((u) => [u.id, u.name]));

  const legend = (color, name, value) => h("span", {}, h("s", { style: `--c:var(--${color})` }), name, " ", num(value));
  // late tasks are the uncoloured rest of the ring
  const execution = card(t("نسبة التنفيذ العامة", "Overall execution"), "pulse",
    donut([[count.done, "var(--green)"], [count.progress, "var(--amber)"], [count.notstarted, "var(--idle)"], [count.delayed, "transparent"]],
      percent(complete), t("مكتمل", "Complete")),
    h("div", { class: "legend" },
      legend("green", t("منفذ", "Done"), count.done),
      legend("amber", t("جارٍ", "In progress"), count.progress),
      legend("idle", t("لم تبدأ", "Not started"), count.notstarted)));

  const records = (kind, hash, iconName, name) => h("a", { class: "btn", href: "#" + hash }, icon(iconName),
    h("b", {}, num(mail.letters.filter((l) => l.kind === kind).length)), name);
  const operating = card(t("كفاءة التشغيل", "Operating efficiency"), "bolt",
    h("div", { class: "ov-score " + (score === null ? "" : tone(score, 70, 40)) },
      h("b", {}, score === null ? "—" : num(score)), h("bdi", {}, "/" + num(100))),
    h("div", { class: "bar ov-meter " + tone(score ?? 0, 70, 40), role: "meter", "aria-label": t("كفاءة التشغيل", "Operating efficiency"), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": score ?? 0 },
      h("i", { style: `width:${score ?? 0}%` })),
    h("p", { class: "mut", title: t("الإنجاز + نصف الجاري − نصف المتأخر (كنسب من الإجمالي)، بين ٠ و١٠٠", "Done + half of in progress − half of late (as shares of all tasks), from 0 to 100") },
      t("مؤشر مركّب: نسبة الإنجاز، التقدم الجاري، وخصم التأخير.", "Composite index: completion, work in progress, minus delay.")),
    h("div", { class: "ov-records" },
      records("letter_in", "letters", "mail", t("خطاب وارد", "Incoming letters")),
      records("letter_out", "letters", "mail", t("خطاب صادر", "Outgoing letters")),
      records("decision_in", "decisions", "gavel", t("قرار وارد", "Incoming decisions")),
      records("decision_out", "decisions", "gavel", t("قرار صادر", "Outgoing decisions"))));

  const groups = new Map();
  for (const task of tasks) {
    const g = groups.get(task.unit_id) ?? { total: 0, done: 0 };
    g.total++;
    if (task.status === "done") g.done++;
    groups.set(task.unit_id, g);
  }
  const ranked = [...groups].map(([id, g]) => ({ name: unitNames.get(id) ?? "—", ...g, pct: ratio(g.done, g.total) }))
    .sort((a, b) => b.pct - a.pct || b.done - a.done || b.total - a.total).slice(0, 8);
  const ranking = card(t("ترتيب أداء الإدارات", "Department ranking"), "trend",
    ranked.length ? h("ol", { class: "ov-rank" }, ranked.map((r) => h("li", { title: t(`${r.done} من ${r.total} تكليف`, `${r.done} of ${r.total} tasks`) },
      h("span", { dir: "auto" }, r.name),
      h("div", { class: "bar ov-meter " + tone(r.pct, 50, 25), "aria-hidden": "true" }, h("i", { style: `width:${r.pct}%` })),
      h("b", {}, percent(r.pct))))) : empty());

  const taskList = (items, note) => h("ul", { class: "ov-alerts" }, items.map((x) => h("li", {}, h("a", { href: "#matrix" },
    h("s", { class: "dot", style: `--c:var(--${displayStatus(x) === "delayed" ? "red" : "amber"})` }),
    h("div", {}, h("b", { dir: "auto" }, x.title), h("small", { class: "mut" }, h("span", { dir: "auto" }, unitNames.get(x.unit_id) ?? "—"), " · ", note(x))),
    h("span", { class: "tag " + x.priority }, label(PRIORITY, x.priority))))));
  const critical = tasks.filter((x) => x.status !== "done" && (x.priority === "urgent" || displayStatus(x) === "delayed"))
    .sort((a, b) => RANK[a.priority] - RANK[b.priority] || (a.due_date || "9999").localeCompare(b.due_date || "9999"));
  const alerts = card(t("تنبيهات حرجة", "Critical alerts"), "alert",
    critical.length ? taskList(critical.slice(0, 6), (x) => (displayStatus(x) === "delayed" ? t("متأخر", "Late") : t("عاجل", "Urgent"))) : empty(),
    critical.length > 6 ? h("a", { href: "#matrix" }, t(`عرض الكل (${num(critical.length)})`, `View all (${critical.length})`)) : null);

  main.replaceChildren(
    h("div", { class: "kpi-row" },
      kpi("blue", "target", num(total), t("إجمالي التكليفات", "Total tasks")),
      kpi("green", "check", num(count.done), t("المنفذة", "Done")),
      kpi("amber", "clock", num(count.progress), t("قيد التنفيذ", "In progress")),
      kpi("red", "alert", num(count.delayed), t("المتأخرة", "Late"))),
    h("div", { class: "ov-pair" }, execution, operating),
    h("div", { class: "ov-pair" }, ranking, alerts),
    pending.length ? card(t("بانتظار اعتمادي", "Awaiting my approval"), "inbox", taskList(pending, () => t("بانتظار الاعتماد", "Pending approval"))) : "");
}
