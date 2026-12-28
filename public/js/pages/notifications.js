/** Notifications: due-date reminders first, then the stored notices. */
import { h, api, toast } from "../ui.js";
import { t } from "../i18n.js";
import { num } from "../kit.js";
import { tag, when, day } from "./matrix-common.js";

const KINDS = {
  assigned: ["تكليف", "Assignment"], proposal: ["مقترح", "Proposal"], decision: ["قرار", "Decision"],
  comment: ["تعليق", "Comment"], done: ["اكتمال", "Completed"], letter: ["خطاب", "Letter"],
};
const DUE = { delayed: ["متأخرة", "Overdue"], progress: ["تستحق قريباً", "Due soon"] };

// kept while the user moves between pages
let unreadOnly = false;

/** the menu badge is drawn by app.js; keep it in step without a reload */
function setBadge(unread) {
  const badge = document.querySelector(".bell .badge");
  if (!badge) return;
  if (unread) badge.textContent = num(unread);
  else badge.remove();
}

export default async function notifications(main) {
  let data = await api("/api/notifications");
  const go = (link) => { if (link?.startsWith("#")) location.hash = link; };

  async function markRead(id) {
    await api("/api/notifications/read", { method: "POST", body: id === undefined ? {} : { id } });
    data = await api("/api/notifications");
    setBadge((await api("/api/notifications/count")).unread);
    draw();
  }
  const run = (fn) => async () => { try { await fn(); } catch (err) { toast(err.message, "err"); } };

  const row = (kind, title, meta, onClick, extra) => h("li", { class: extra },
    h("button", { type: "button", class: "nt-item", onClick }, kind, h("span", { class: "nt-title", dir: "auto" }, title), meta));

  const item = (n) => row(
    h("span", { class: "tag" }, KINDS[n.kind] ? t(...KINDS[n.kind]) : t("إشعار", "Notice")),
    n.title,
    h("span", { class: "nt-meta" }, n.read ? null : h("span", { class: "nt-new" }, t("جديد", "New")), when(n.created_at)),
    run(async () => {
      if (!n.read) await markRead(n.id);
      go(n.link);
    }),
    n.read ? null : "nt-unread");

  const reminder = (r) => row(
    tag(DUE, r.kind === "overdue" ? "delayed" : "progress"),
    r.title,
    h("span", { class: "nt-meta mut" }, t("الاستحقاق", "Due"), " ", day(r.due_date)),
    () => go(r.link));

  function draw() {
    const unread = data.items.filter((n) => !n.read).length;
    const shown = unreadOnly ? data.items.filter((n) => !n.read) : data.items;
    const filter = (value, name, count) => h("button", { type: "button", "aria-pressed": String(unreadOnly === value), onClick: () => { unreadOnly = value; draw(); } }, name, h("b", {}, num(count)));
    main.replaceChildren(
      data.reminders.length ? h("section", { class: "card" },
        h("h3", {}, `${t("مواعيد تحتاج انتباهك", "Deadlines that need you")} (${num(data.reminders.length)})`),
        h("ul", { class: "nt-list" }, data.reminders.map(reminder))) : "",
      h("div", { class: "toolbar" },
        h("div", { class: "tabs" }, filter(false, t("الكل", "All"), data.items.length), filter(true, t("غير المقروءة", "Unread"), unread)),
        h("span", { class: "spacer" }),
        h("button", { type: "button", disabled: !unread, onClick: run(() => markRead()) }, t("تعليم الكل كمقروء", "Mark all as read"))),
      shown.length ? h("section", { class: "card" }, h("ul", { class: "nt-list" }, shown.map(item)))
        : h("div", { class: "card mut" }, unreadOnly ? t("لا توجد إشعارات غير مقروءة.", "Nothing unread.")
          : t("لا توجد إشعارات بعد. ستظهر هنا التكليفات والاعتمادات والتعليقات التي تخصك.", "No notifications yet. Assignments, approvals and comments that concern you will appear here.")));
  }

  draw();
}
