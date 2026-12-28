/** Meetings: upcoming and previous, each an expandable row with agenda, attendees, minutes and recommendations. */
import { h, api, modal, field, toast } from "../ui.js";
import { t, lang, label, PRIORITY } from "../i18n.js";
import { icon, num, fdate } from "../kit.js";

const STATUSES = { scheduled: ["مجدول", "Scheduled"], held: ["منعقد", "Held"], cancelled: ["ملغى", "Cancelled"] };
const AGENDA = {
  overdue: ["الالتزامات المتأخرة", "Overdue commitments"],
  pending: ["الاعتمادات المعلّقة", "Pending approvals"],
  risks: ["المخاطر العالية", "High-priority risks"],
};

/** `at` is wall-clock time, so format it as UTC to show it unchanged */
const clock = (at) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(new Date(at + "Z"));
const localNow = () => new Date().toLocaleString("sv").slice(0, 16).replace(" ", "T");

export default async function meetings(main) {
  let data, users, units;
  const open = new Set();
  const list = h("div", {});
  const create = h("div", {});

  const name = (id) => users.get(id)?.name ?? "—";
  const unit = (id) => units.get(users.get(id)?.unit_id)?.name ?? "";

  async function load() {
    const [directory, next] = await Promise.all([api("/api/directory"), api("/api/meetings")]);
    users = new Map(directory.users.map((u) => [u.id, u]));
    units = new Map(directory.units.map((u) => [u.id, u]));
    data = next;
  }
  async function reload() {
    await load();
    draw();
  }
  const failed = (err) => toast(err.message, "err");

  /** submit a dialog form, keeping it open with the message when the server refuses */
  function dialogForm(title, fields, submitText, request) {
    const error = h("div", { class: "meetings-error", role: "alert", hidden: true });
    const save = h("button", { class: "primary" }, submitText);
    let dialog;
    const form = h("form", { onSubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      save.disabled = true;
      try {
        await request();
        dialog.close();
        toast(t("تم الحفظ", "Saved"));
        await reload().catch(failed);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        save.disabled = false;
      }
    } }, fields, error, h("div", { class: "toolbar" }, save, h("button", { type: "button", onClick: () => dialog.close() }, t("إلغاء", "Cancel"))));
    dialog = modal(title, form);
  }

  function editForm(meeting) {
    const title = h("input", { required: true, maxlength: 300, dir: "auto", value: meeting?.title ?? "" });
    const at = h("input", { type: "datetime-local", required: true, value: meeting?.at ?? "" });
    const place = h("input", { maxlength: 300, dir: "auto", value: meeting?.place ?? "" });
    const description = h("textarea", { maxlength: 5000, rows: 3, dir: "auto" });
    description.value = meeting?.description ?? "";
    const picked = new Set(meeting?.attendees ?? []);
    const invitable = meeting ? meeting.invitable : data.compose.user_ids;
    const ids = [...new Set([...picked, ...invitable])].sort((a, b) => name(a).localeCompare(name(b), "ar"));
    const rows = ids.map((id) => h("label", { class: "meetings-check" },
      h("input", { type: "checkbox", checked: picked.has(id), onChange: (e) => { e.target.checked ? picked.add(id) : picked.delete(id); } }),
      h("span", { dir: "auto" }, name(id)), h("span", { class: "mut", dir: "auto" }, unit(id))));
    const find = h("input", { type: "search", class: "meetings-find", placeholder: t("ابحث عن شخص…", "Find a person…"), "aria-label": t("ابحث عن شخص", "Find a person"), onInput: () => {
      const q = find.value.trim().toLowerCase();
      rows.forEach((row) => { row.hidden = !!q && !row.textContent.toLowerCase().includes(q); });
    } });

    dialogForm(meeting ? t("تعديل الاجتماع", "Edit meeting") : t("اجتماع جديد", "New meeting"), [
      field(t("العنوان", "Title"), title),
      h("div", { class: "grid" }, field(t("الموعد", "Date and time"), at), field(t("المكان", "Place"), place)),
      field(t("الوصف", "Description"), description),
      h("fieldset", { class: "meetings-set" }, h("legend", {}, t("المدعوون", "Invitees")),
        ids.length ? [find, h("div", { class: "meetings-checks" }, rows)] : h("p", { class: "mut" }, t("لا يوجد أشخاص يمكنك دعوتهم.", "There is nobody you can invite."))),
    ], meeting ? t("حفظ التعديلات", "Save changes") : t("جدولة ودعوة", "Schedule and invite"), () => {
      const body = { title: title.value, at: at.value, place: place.value, description: description.value, users: [...picked] };
      return api(meeting ? "/api/meetings/" + meeting.id : "/api/meetings", { method: meeting ? "PATCH" : "POST", body });
    });
  }

  function minutesForm(meeting) {
    const area = (value) => {
      const el = h("textarea", { maxlength: 20000, rows: 7, dir: "auto" });
      el.value = value;
      return el;
    };
    const minutes = area(meeting.minutes), recommendations = area(meeting.recommendations);
    dialogForm(t("محضر الاجتماع", "Minutes"), [
      field(t("المحضر", "Minutes"), minutes),
      field(t("التوصيات والمهام", "Recommendations and actions"), recommendations),
    ], t("حفظ", "Save"), () => api("/api/meetings/" + meeting.id, { method: "PATCH", body: { minutes: minutes.value, recommendations: recommendations.value } }));
  }

  const block = (title, ...kids) => h("section", {}, h("h4", {}, title), ...kids);
  const textBlock = (title, value) => (value ? block(title, h("div", { class: "meetings-text", dir: "auto" }, value)) : null);

  function agendaView(agenda) {
    return block(t("جدول الأعمال", "Agenda"),
      h("div", { class: "meetings-agenda" }, Object.keys(AGENDA).map((key) => h("div", { class: "meetings-topic " + key },
        h("h5", {}, label(AGENDA, key), h("b", {}, num(agenda[key].length))),
        agenda[key].length
          ? h("ul", {}, agenda[key].map((x) => h("li", {},
            h("a", { href: "#matrix", dir: "auto" }, x.title),
            h("span", { class: "mut" }, h("bdi", { class: "ref" }, x.code), " · ", label(PRIORITY, x.priority), x.due_date ? " · " + fdate(x.due_date) : ""))))
          : h("p", { class: "mut" }, t("لا يوجد.", "None."))))));
  }

  async function fill(box, id) {
    const url = "/api/meetings/" + id;
    const meeting = await api(url);
    const setStatus = (status, text, cls) => h("button", { type: "button", class: cls, onClick: async (e) => {
      e.currentTarget.disabled = true;
      try { await api(url, { method: "PATCH", body: { status } }); toast(t("تم", "Done")); } catch (err) { failed(err); }
      await reload().catch(failed);
    } }, text);
    const scheduled = meeting.status === "scheduled";
    box.replaceChildren(...[
      h("p", { class: "mut" }, t("المنظِّم: ", "Organiser: "), h("bdi", {}, name(meeting.organiser_id)), meeting.place ? [" · ", t("المكان: ", "Place: "), h("bdi", {}, meeting.place)] : null),
      meeting.description ? h("div", { class: "meetings-text", dir: "auto" }, meeting.description) : null,
      block(t("المدعوون", "Invitees"), meeting.attendees.length
        ? h("div", { class: "meetings-people" }, meeting.attendees.map((uid) => h("span", { class: "tag", dir: "auto" }, name(uid))))
        : h("p", { class: "mut" }, t("لم يُدعَ أحد.", "Nobody invited."))),
      meeting.agenda ? agendaView(meeting.agenda) : null,
      textBlock(t("المحضر", "Minutes"), meeting.minutes),
      textBlock(t("التوصيات والمهام", "Recommendations and actions"), meeting.recommendations),
      meeting.can.edit ? h("div", { class: "toolbar meetings-actions" },
        meeting.status === "cancelled" ? null : h("button", { type: "button", onClick: () => minutesForm(meeting) }, t("تسجيل المحضر", "Record minutes")),
        h("button", { type: "button", onClick: () => editForm(meeting) }, t("تعديل", "Edit")),
        scheduled ? [setStatus("held", t("تم الانعقاد", "Mark as held")), setStatus("cancelled", t("إلغاء الاجتماع", "Cancel meeting"), "danger")]
          : setStatus("scheduled", t("إعادة الجدولة", "Reschedule"))) : null,
    ].filter(Boolean));
  }

  function row(m) {
    const box = h("div", { class: "meetings-body", id: "meeting-" + m.id, hidden: true }, h("p", { class: "mut" }, "…"));
    const head = h("button", { type: "button", class: "meetings-head", "aria-expanded": "false", "aria-controls": "meeting-" + m.id },
      h("strong", { dir: "auto" }, m.title),
      h("span", { class: "meetings-when" }, icon("clock"), h("bdi", {}, fdate(m.at)), h("bdi", {}, clock(m.at))),
      h("span", { class: "tag " + m.status }, label(STATUSES, m.status)),
      icon("chevron"));
    const show = (on) => {
      head.setAttribute("aria-expanded", String(on));
      box.hidden = !on;
      on ? open.add(m.id) : open.delete(m.id);
      if (on) fill(box, m.id).catch(failed);
    };
    head.addEventListener("click", () => show(box.hidden));
    if (open.has(m.id)) show(true);
    return h("article", { class: "card meetings-item" }, head, box);
  }

  function draw() {
    const current = localNow();
    const upcoming = data.meetings.filter((m) => m.status === "scheduled" && m.at >= current);
    const previous = data.meetings.filter((m) => !upcoming.includes(m)).reverse();
    const section = (title, items) => (items.length ? [h("h2", {}, title), items.map(row)] : []);
    create.replaceChildren(...(data.compose ? [h("button", { type: "button", class: "primary", onClick: () => editForm(null) }, icon("plus"), t("اجتماع جديد", "New meeting"))] : []));
    const sections = [...section(t("قادمة", "Upcoming"), upcoming), ...section(t("سابقة", "Previous"), previous)].flat();
    list.replaceChildren(...(sections.length ? sections : [h("div", { class: "card meetings-empty" },
      h("strong", {}, t("لا توجد اجتماعات بعد.", "No meetings yet.")),
      h("p", { class: "mut" }, data.compose ? t("جدوِل أول اجتماع بزر «اجتماع جديد».", "Schedule the first one with “New meeting”.") : t("ستظهر هنا الاجتماعات التي تُدعى إليها.", "Meetings you are invited to will appear here.")))]));
  }

  await load();
  main.replaceChildren(
    h("div", { class: "meetings-intro" },
      h("p", {}, icon("bolt"), h("span", {}, t("جدول الأعمال يُبنى تلقائياً من بيانات الخطة الحيّة — الانحرافات، الاعتمادات المعلّقة، الالتزامات المتأخرة، والمخاطر العالية.",
        "The agenda is built automatically from live plan data — deviations, pending approvals, overdue commitments and high-priority risks."))),
      create),
    list);
  draw();
}
