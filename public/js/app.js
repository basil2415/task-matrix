import { h, api, toast, field } from "./ui.js";
import { t, lang, setLang, applyDir } from "./i18n.js";
import { num } from "./kit.js";
import matrix, { mine } from "./pages/matrix.js";
import kanban from "./pages/kanban.js";
import overview from "./pages/dashboard.js";
import { units, users } from "./pages/admin.js";
import notifications from "./pages/notifications.js";
import letters, { decisions } from "./pages/letters.js";
import meetings from "./pages/meetings.js";
import plan from "./pages/plan.js";
import analytics, { audit } from "./pages/reports.js";
import { avatar } from "./pages/matrix-common.js";
import { icon } from "./kit.js";

const ORG = () => t("نظام سير العمل", "Workflow System");
const CENTRE = () => t("إدارة ومتابعة التكليفات", "Task follow-up");
const brand = () => h("div", { class: "brand" }, h("div", {}, ORG(), h("small", {}, CENTRE())));

const root = document.getElementById("app");
let me = null; // { user, scope }

const manages = () => me.user.role !== "member" || !!me.user.is_head;
const roleName = () => {
  const u = me.user, head = t("مدير إدارة", "Department head");
  if (u.role === "gm") return t("المدير العام", "General manager");
  if (u.role === "exec") return t("المدير التنفيذي", "Executive director");
  return u.is_head ? head : t("عضو تنفيذي", "Team member");
};

// [group, [[key, title, render, icon, visible]]]
const groups = () => [
  [t("الأعمال", "Work"), [
    ["overview", t("النظرة التنفيذية", "Executive overview"), overview, "overview", true],
    ["matrix", t("مصفوفة التكليفات", "Task matrix"), matrix, "matrix", true],
    ["kanban", t("لوحة كانبان", "Kanban board"), kanban, "kanban", true],
    ["mine", t("مهامي الخاصة", "My tasks"), mine, "mine", true],
    ["plan", t("الخطة الاستراتيجية", "Strategic plan"), plan, "plan", true],
  ]],
  [t("التواصل", "Communication"), [
    ["meetings", t("الاجتماعات", "Meetings"), meetings, "meetings", true],
    ["notifications", t("سجل التنبيهات", "Alerts"), notifications, "bell", true],
    ["letters", t("المراسلات", "Correspondence"), letters, "mail", true],
    ["decisions", t("القرارات", "Decisions"), decisions, "gavel", true],
  ]],
  [t("الحوكمة والأداء", "Governance"), [
    ["analytics", t("تحليلات الوحدات", "Unit analysis"), analytics, "chart", true],
    ["audit", t("سجل التدقيق", "Audit log"), audit, "history", manages()],
  ]],
  [t("إدارة النظام", "Administration"), [
    ["units", t("الإدارات", "Departments"), units, "layers", manages()],
    ["users", t("إدارة المستخدمين", "User management"), users, "users", manages()],
  ]],
];
const pages = () => groups().flatMap(([, list]) => list).filter((p) => p[4]);

function loginView() {
  const email = h("input", { type: "email", required: true, autocomplete: "username" });
  const pw = h("input", { type: "password", required: true, autocomplete: "current-password" });
  const form = h("form", { class: "login", onSubmit: async (e) => {
    e.preventDefault();
    try { await api("/api/login", { method: "POST", body: { email: email.value, password: pw.value } }); await start(); }
    catch (err) { toast(err.message, "err"); }
  } }, h("h2", {}, t("تسجيل الدخول", "Sign in")), field(t("البريد", "Email"), email), field(t("كلمة المرور", "Password"), pw), h("button", { class: "primary" }, t("دخول", "Sign in")));
  root.replaceChildren(h("div", { class: "signin" },
    h("aside", { class: "signin-side" }, brand(), h("p", {}, t("كل تكليف: من يتولاه، ومتى يستحق، وأين وصل.", "Every task: who has it, when it is due, and how far it is."))),
    form));
}

function passwordView() {
  const cur = h("input", { type: "password", required: true, autocomplete: "current-password" });
  const next = h("input", { type: "password", required: true, minlength: 8, autocomplete: "new-password" });
  return h("form", { class: "card login", onSubmit: async (e) => {
    e.preventDefault();
    try { await api("/api/password", { method: "POST", body: { current: cur.value, next: next.value } }); toast(t("تم", "Done")); location.hash = ""; await start(); }
    catch (err) { toast(err.message, "err"); }
  } }, h("h3", {}, t("تغيير كلمة المرور", "Change password")), field(t("الحالية", "Current"), cur), field(t("الجديدة", "New"), next), h("button", { class: "primary" }, t("حفظ", "Save")));
}

async function route() {
  if (!me) return;
  const [hashKey] = location.hash.slice(1).split("/");
  const key = hashKey || (manages() ? "overview" : "matrix");
  const page = pages().find((p) => p[0] === key) || pages()[0];
  const password = key === "password" || me.user.must_change;
  const main = h("main");
  const nav = h("div", { class: "nav" }, me.user.must_change ? [] : groups().map(([name, list]) => {
    const shown = list.filter((p) => p[4]);
    return shown.length ? [h("h6", {}, name), shown.map(([k, title, , ic]) => h("a", { href: "#" + k, class: !password && k === page[0] ? "active" : null }, icon(ic), h("span", {}, title)))] : [];
  }));
  const rail = h("nav", { class: "rail" }, brand(), nav,
    h("div", { class: "who" }, avatar(me.user.name), h("b", { dir: "auto" }, me.user.name), h("small", {}, roleName())),
    h("div", { class: "rail-foot" },
      h("a", { href: "#password" }, icon("lock"), t("كلمة المرور", "Password")),
      h("button", { onClick: () => { setLang(lang === "ar" ? "en" : "ar"); location.reload(); } }, icon("globe"), lang === "ar" ? "English" : "العربية"),
      h("button", { class: "out", onClick: async () => { await api("/api/logout", { method: "POST" }); location.reload(); } }, icon("out"), t("تسجيل الخروج", "Sign out"))));
  const bell = h("a", { class: "bell", href: "#notifications", "aria-label": t("سجل التنبيهات", "Alerts") }, icon("bell"));
  const head = h("header", { class: "pagehead" },
    h("div", { class: "title" }, h("small", {}, ORG() + " — " + CENTRE()), h("h1", {}, password ? t("كلمة المرور", "Password") : page[1])),
    me.user.must_change ? [] : bell,
    h("span", { class: "role" }, icon(manages() ? "crown" : "users"), roleName()));
  root.replaceChildren(h("div", { class: "shell" }, rail, h("div", { class: "content" }, head, main)));
  nav.querySelector("a.active")?.scrollIntoView({ block: "nearest" });
  if (!me.user.must_change) api("/api/notifications/count").then(({ unread }) => {
    if (unread) bell.append(h("b", { class: "badge" }, num(unread)));
  }).catch(() => {});
  if (password) return void main.append(passwordView());
  try { await page[2](main, me); } catch (err) { toast(err.message, "err"); }
}

async function start() {
  const res = await fetch("/api/me");
  if (res.status === 401) { me = null; return loginView(); }
  me = await res.json();
  await route();
}

applyDir();
addEventListener("hashchange", route);
start();
