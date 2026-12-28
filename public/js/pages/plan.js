/** Yearly plan: weighted progress, objective cards, milestones and linked tasks. */
import { h, api, toast } from "../ui.js";
import { t } from "../i18n.js";
import { icon, num, percent, fdate } from "../kit.js";
import { userName, unitName, unitTree, unitOption, subtreeIds, statusTag, approvalTag, avatar } from "./matrix-common.js";
import { TOLERANCE, weighted } from "./plan-math.js";
import { objectiveForm, linkTaskDialog, milestoneInput } from "./plan-forms.js";

// kept while the user moves between pages
const filters = { year: new Date().getFullYear(), q: "", unit: "", track: "", archived: false };

const TRACK = {
  on: [["على المسار", "On track"], "done"],
  off: [["متعثر", "Off track"], "delayed"],
  done: [["مكتمل", "Achieved"], "done"],
  upcoming: [["لم يبدأ العام", "Not started yet"], ""],
};
const trackTag = (k) => h("span", { class: "tag " + TRACK[k][1] }, t(...TRACK[k][0]));
const BASIS = {
  tasks: ["من متوسط إنجاز التكليفات المرتبطة", "Average of linked tasks"],
  milestones: ["من المراحل المنجزة", "From milestones done"],
  none: ["لا توجد تكليفات أو مراحل للقياس", "No tasks or milestones to measure yet"],
};

const bar = (pct, expected, track) => h("div", { class: "plan-progress" },
  h("div", { class: "plan-bar " + track, role: "progressbar", "aria-valuenow": pct, "aria-valuemin": 0, "aria-valuemax": 100 },
    h("i", { style: `width:${pct}%` }),
    h("s", { style: `inset-inline-start:${expected}%`, title: `${t("المتوقع حتى اليوم", "Expected by today")}: ${percent(expected)}` })),
  h("b", {}, h("bdi", {}, percent(pct))));

export default async function plan(main, me) {
  const ctx = { me, units: new Map(), users: new Map() };
  const summary = h("div", {}), results = h("div", { class: "plan-list" });
  let data = { objectives: [], years: [filters.year], can: {} };
  let latest = 0;

  async function load() {
    const request = ++latest;
    const [directory, next] = await Promise.all([api("/api/directory"), api(`/api/plan?year=${filters.year}&archived=${filters.archived ? 1 : 0}`)]);
    if (request !== latest) return false;
    ctx.units = new Map(directory.units.map((u) => [u.id, u]));
    ctx.users = new Map(directory.users.map((u) => [u.id, u]));
    data = next;
    return true;
  }
  const reload = async () => {
    try { if (await load()) draw(); } catch (err) { toast(err.message, "err"); }
  };
  const saved = async (year) => { filters.year = year; filters.archived = false; await reload(); };
  /** run one change, then re-read whether it worked or not */
  const change = async (path, method, body) => {
    try { await api(path, { method, body }); } catch (err) { toast(err.message, "err"); }
    await reload();
  };

  function milestones(o) {
    const manage = o.can.manage && !o.archived;
    const done = o.milestones.filter((m) => m.done).length;
    return h("section", {},
      h("h4", {}, t("المراحل", "Milestones"), " ", h("span", { class: "mut" }, o.milestones.length ? `${num(done)}/${num(o.milestones.length)}` : "")),
      o.milestones.length ? h("ul", { class: "mx-list" }, o.milestones.map((m) => h("li", { class: m.done ? "plan-done" : null },
        h("span", { class: "tag" }, t(`الربع ${num(m.quarter)}`, `Q${m.quarter}`)),
        h("label", { class: "mx-check" },
          h("input", { type: "checkbox", checked: m.done, disabled: !manage, onChange: (e) => change("/api/plan/milestones/" + m.id, "PATCH", { done: e.target.checked }) }),
          h("span", { dir: "auto" }, m.title)),
        h("span", { class: "spacer" }),
        manage ? h("button", { type: "button", class: "danger plan-x no-print", "aria-label": t("حذف المرحلة", "Delete milestone"), onClick: () => {
          if (confirm(t("حذف هذه المرحلة؟", "Delete this milestone?"))) change("/api/plan/milestones/" + m.id, "DELETE");
        } }, "✕") : null))) : h("p", { class: "mut" }, t("لا توجد مراحل.", "No milestones.")),
      manage ? milestoneInput((title, quarter) => change(`/api/plan/objectives/${o.id}/milestones`, "POST", { title, quarter })) : null);
  }

  function linked(o) {
    const manage = o.can.manage && !o.archived;
    return h("section", {},
      h("h4", {}, t("التكليفات المرتبطة", "Linked tasks")),
      o.tasks.length ? h("ul", { class: "mx-list" }, o.tasks.map((x) => {
        const excluded = x.archived || x.approval !== "approved";
        return h("li", {},
          h("bdi", { class: "mut" }, x.code), h("span", { class: "plan-task", dir: "auto" }, x.title),
          statusTag(x), approvalTag(x),
          excluded ? h("span", { class: "tag", title: t("لا يدخل في النسبة", "Not counted in the percentage") }, x.archived ? t("مؤرشف · غير محتسب", "Archived · not counted") : t("غير محتسب", "Not counted")) : null,
          h("span", { class: "spacer" }), h("bdi", { class: "mut" }, percent(x.pct)),
          manage ? h("button", { type: "button", class: "danger plan-x no-print", "aria-label": t("فك الربط", "Unlink"), title: t("فك الربط", "Unlink"), onClick: () => change(`/api/plan/objectives/${o.id}/tasks/${x.id}`, "DELETE") }, "✕") : null);
      })) : h("p", { class: "mut" }, t("لا توجد تكليفات مرتبطة ظاهرة لك.", "No linked tasks visible to you.")),
      manage ? h("button", { type: "button", class: "no-print", onClick: () => linkTaskDialog(ctx, o, reload).catch((err) => toast(err.message, "err")) }, t("+ ربط تكليف", "+ Link task")) : null);
  }

  function card(o) {
    const owner = o.owner_id ? userName(ctx, o.owner_id) : null;
    return h("article", { class: "card plan-card " + o.track },
      h("header", { class: "plan-head" },
        h("h3", { dir: "auto" }, o.title), trackTag(o.track), h("span", { class: "spacer" }),
        o.can.manage ? h("span", { class: "plan-actions no-print" },
          h("button", { type: "button", onClick: () => objectiveForm(ctx, o, filters.year, saved) }, t("تعديل", "Edit")),
          h("button", { type: "button", onClick: () => {
            if (o.archived || confirm(t("أرشفة هذا الهدف؟", "Archive this objective?"))) change("/api/plan/objectives/" + o.id, "PATCH", { archived: !o.archived });
          } }, o.archived ? t("استعادة", "Restore") : t("أرشفة", "Archive"))) : null),
      h("div", { class: "plan-meta" },
        h("span", { class: "tag", dir: "auto" }, unitName(ctx, o.unit_id)),
        owner ? h("span", { class: "people" }, avatar(owner), h("span", { dir: "auto" }, owner)) : h("span", { class: "mut" }, t("بدون مسؤول", "No owner")),
        h("span", { class: "mut" }, `${t("الوزن", "Weight")}: ${num(o.weight)}`),
        h("span", { class: "mut" }, `${t("الاستحقاق", "Due")}: `, h("bdi", {}, fdate(o.due_date)))),
      o.description ? h("p", { class: "mx-text", dir: "auto" }, o.description) : null,
      bar(o.progress, o.expected, o.track),
      h("p", { class: "mut plan-basis" }, `${t(...BASIS[o.basis])} · ${t("المتوقع", "Expected")} ${percent(o.expected)}`),
      h("div", { class: "plan-cols" }, milestones(o), linked(o)));
  }

  function draw() {
    yearSelect.replaceChildren(...[...new Set([...data.years, filters.year, new Date().getFullYear() + 1])].sort((a, b) => b - a)
      .map((y) => h("option", { value: y }, y)));
    yearSelect.value = filters.year;
    if (filters.unit && !ctx.units.has(filters.unit)) filters.unit = "";
    unitSelect.replaceChildren(h("option", { value: "" }, t("كل الوحدات", "All units")), ...unitTree(ctx).filter((x) => !x.unit.archived).map(unitOption));
    unitSelect.value = filters.unit;
    add.hidden = !data.can.create;

    const q = filters.q.trim().toLowerCase();
    const units = filters.unit ? subtreeIds(ctx, filters.unit) : null;
    const scoped = data.objectives.filter((o) => (!units || units.has(o.unit_id)) &&
      (!q || [o.title, o.description, o.owner_id ? userName(ctx, o.owner_id) : ""].join("\n").toLowerCase().includes(q)));
    const shown = scoped.filter((o) => !filters.track || o.track === filters.track);

    const overall = weighted(scoped, "progress"), expected = weighted(scoped, "expected");
    const count = (k) => scoped.filter((o) => o.track === k).length;
    summary.replaceChildren(!scoped.length || filters.archived ? "" : h("div", { class: "ledger" },
      h("p", { class: "dash-headline" }, t(`الإنجاز الموزون لخطة ${filters.year}`, `Weighted progress, ${filters.year}`), h("b", {}, h("bdi", {}, percent(overall))),
        h("span", { class: "mut" }, `${t("المتوقع حتى اليوم", "Expected by today")} ${percent(expected)} · ${num(scoped.length)} ${t("هدف", "objectives")}`)),
      bar(overall, expected, overall >= expected - TOLERANCE ? "on" : "off"),
      h("div", { class: "ledger-keys no-print" }, ["done", "on", "off", "upcoming"].filter((k) => k !== "upcoming" || count(k) || filters.track === k).map((k) =>
        h("button", { type: "button", "aria-pressed": String(filters.track === k), onClick: () => { filters.track = filters.track === k ? "" : k; draw(); } },
          h("s", { class: k === "off" ? "s-delayed" : k === "upcoming" ? "s-notstarted" : k === "on" ? "s-progress" : "s-done" }), h("b", {}, num(count(k))), h("span", {}, t(...TRACK[k][0]))))),
      h("p", { class: "mut plan-note" }, t(
        `نسبة الهدف هي متوسط إنجاز تكليفاته المعتمدة غير المؤرشفة (وقد تشمل تكليفات لا تظهر لك)، وإن لم توجد فنسبة المراحل المنجزة. «على المسار» يعني ألا يتأخر أكثر من ${TOLERANCE} نقاط عن الزمن المنقضي.`,
        `An objective's percentage is the average of its approved, unarchived linked tasks (which may include tasks you cannot see); with none, the share of milestones done. On track means no more than ${TOLERANCE} points behind the time elapsed.`))));

    results.replaceChildren(...(shown.length ? shown.map(card) : [h("div", { class: "card plan-empty" },
      h("h3", {}, data.objectives.length ? t("لا توجد أهداف مطابقة", "No matching objectives")
        : filters.archived ? t("لا توجد أهداف مؤرشفة", "No archived objectives") : t(`لا توجد أهداف لعام ${filters.year}`, `No objectives for ${filters.year}`)),
      h("p", { class: "mut" }, data.objectives.length ? t("غيّر البحث أو عوامل التصفية.", "Change the search or filters.")
        : data.can.create ? t("ابدأ بإضافة هدف وحدد وزنه ومراحله، ثم اربط به التكليفات.", "Add an objective with a weight and milestones, then link tasks to it.")
          : t("ستظهر هنا أهداف المكتب ووحدتك عند إضافتها.", "Office and unit objectives appear here once they are added.")))]));
  }

  const set = (key, value) => { filters[key] = value; draw(); };
  const yearSelect = h("select", { "aria-label": t("السنة", "Year"), onChange: (e) => { filters.year = Number(e.target.value); reload(); } });
  const unitSelect = h("select", { "aria-label": t("الوحدة", "Unit"), onChange: (e) => set("unit", e.target.value) });
  const add = h("button", { type: "button", class: "primary", hidden: true, onClick: () => objectiveForm(ctx, null, filters.year, saved) }, icon("plus"), t("هدف جديد", "New objective"));
  const toolbar = h("div", { class: "toolbar mx-toolbar" }, yearSelect,
    h("input", { type: "search", class: "mx-search", value: filters.q, placeholder: t("بحث في الأهداف…", "Search objectives…"), "aria-label": t("بحث", "Search"), onInput: (e) => set("q", e.target.value) }),
    unitSelect,
    h("label", { class: "mx-check" }, h("input", { type: "checkbox", checked: filters.archived, onChange: (e) => { filters.archived = e.target.checked; filters.track = ""; reload(); } }), h("span", {}, t("الأرشيف", "Archive"))),
    h("div", { class: "mx-actions" }, h("button", { type: "button", onClick: () => print() }, t("طباعة", "Print")), add));

  await load();
  main.replaceChildren(toolbar, summary, results);
  draw();
}
