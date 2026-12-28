/** Correspondence (default) and decisions: register by direction, detail with delivery status, compose, print. */
import { h, api, modal, toast } from "../ui.js";
import { t } from "../i18n.js";
import { icon, num, fdate } from "../kit.js";
import { userName, unitName, avatar, when, errorBox, showError } from "./matrix-common.js";
import { kindName, partyLabel, numberText, receiptTag } from "./letters-common.js";
import { openLetterForm } from "./letters-form.js";

const SHOW = {
  unread: [["لم أطّلع عليها", "Unread by me"], (l) => !!l.mine && !l.mine.seen_at],
  ack: [["بانتظار إقراري", "Awaiting my acknowledgement"], (l) => l.can.ack],
  waiting: [["بانتظار إقرار المستلمين", "Awaiting recipients"], (l) => !!l.delivery && l.delivery.ack < l.delivery.total],
};

/** print one letter on its own sheet, leaving the app out of the page */
function printLetter(ctx, letter) {
  const sheet = h("article", { class: "letters-sheet" },
    h("h2", {}, kindName(letter.kind)),
    h("p", {}, t("الرقم: ", "Number: "), numberText(letter.number), " · ", t("التاريخ: ", "Date: "), h("bdi", {}, fdate(letter.date))),
    letter.party ? h("p", { dir: "auto" }, `${partyLabel(letter.kind)}: ${letter.party}`) : null,
    h("h3", { dir: "auto" }, letter.subject),
    h("div", { class: "mx-text", dir: "auto" }, letter.body),
    h("p", { class: "letters-sign", dir: "auto" }, userName(ctx, letter.created_by)));
  const clean = () => { document.body.classList.remove("letters-printing"); sheet.remove(); removeEventListener("afterprint", clean); };
  document.body.append(sheet);
  document.body.classList.add("letters-printing");
  addEventListener("afterprint", clean);
  print();
}

async function openLetter(ctx, id) {
  const url = "/api/letters/" + id;
  const box = h("div", { class: "mx-detail" });
  let letter = await api(url);
  const dialog = modal(kindName(letter.kind), box);
  await ctx.reload(); // opening it marked it seen

  const fact = (name, value) => h("div", {}, h("div", { class: "mut" }, name), h("div", { dir: "auto" }, value));

  function render() {
    const error = errorBox();
    const act = (button, request) => async () => {
      showError(error);
      button.disabled = true;
      try {
        await request();
        toast(t("تم", "Done"));
        letter = await api(url);
        await ctx.reload();
        render();
      } catch (err) {
        showError(error, err.message);
        button.disabled = false;
      }
    };
    const actions = [];
    if (letter.can.ack) {
      const b = h("button", { type: "button", class: "primary" }, t("أقرّ بالاستلام", "Acknowledge"));
      b.addEventListener("click", act(b, () => api(url + "/ack", { method: "POST" })));
      actions.push(b);
    }
    if (letter.can.edit) {
      actions.push(h("button", { type: "button", onClick: () => { dialog.close(); openLetterForm(ctx, letter, letter.kind, ctx.sent).catch((e) => toast(e.message, "err")); } }, t("تعديل", "Edit")));
      const b = h("button", { type: "button" }, letter.archived ? t("استعادة", "Restore") : t("أرشفة", "Archive"));
      b.addEventListener("click", act(b, () => api(url, { method: "PATCH", body: { archived: !letter.archived } })));
      actions.push(b);
    }
    actions.push(h("button", { type: "button", onClick: () => printLetter(ctx, letter) }, t("طباعة", "Print")));

    let delivery = null;
    if (letter.recipients) {
      const { total, seen, ack } = letter.delivery;
      delivery = h("section", {}, h("h4", {}, t("المستلمون وحالة التسليم", "Recipients and delivery")),
        total ? [
          h("p", { class: "mut" }, t(`اطّلع ${num(seen)} من ${num(total)} · أقرّ ${num(ack)} من ${num(total)}`, `${seen} of ${total} seen · ${ack} of ${total} acknowledged`)),
          h("div", { class: "bar" }, h("i", { style: `width:${Math.round((100 * ack) / total)}%` })),
          h("ul", { class: "mx-list" }, letter.recipients.map((r) => h("li", {},
            avatar(userName(ctx, r.user_id)), h("strong", { dir: "auto" }, userName(ctx, r.user_id)),
            h("span", { class: "mut", dir: "auto" }, unitName(ctx, ctx.users.get(r.user_id)?.unit_id)),
            h("span", { class: "spacer" }), receiptTag(r), when(r.ack_at || r.seen_at)))),
        ] : h("p", { class: "mut" }, t("لم يُرسل إلى أحد داخل النظام.", "Not addressed to anyone in the system.")));
    }

    box.replaceChildren(...[
      h("div", { class: "mx-tags" }, h("span", { class: "tag" }, kindName(letter.kind)),
        letter.archived ? h("span", { class: "tag" }, t("مؤرشف", "Archived")) : null,
        letter.mine ? receiptTag(letter.mine) : null),
      h("h3", { dir: "auto" }, letter.subject),
      h("div", { class: "grid mx-facts" },
        fact(t("الرقم", "Number"), numberText(letter.number)),
        fact(t("التاريخ", "Date"), h("bdi", {}, fdate(letter.date))),
        fact(partyLabel(letter.kind), letter.party || "—"),
        fact(t("المُرسل", "Sender"), userName(ctx, letter.created_by))),
      letter.body ? h("div", { class: "mx-text", dir: "auto" }, letter.body) : h("p", { class: "mut" }, t("لا يوجد نص.", "No text.")),
      letter.task ? h("p", {}, t("تكليف مرتبط: ", "Linked task: "), h("a", { href: "#matrix", onClick: () => dialog.close(), dir: "auto" }, `${letter.task.code} · ${letter.task.title}`)) : null,
      error,
      h("div", { class: "toolbar" }, actions),
      delivery,
    ].filter(Boolean));
  }
  render();
}

/** the register's status column: my own receipt, else how far the recipients are */
function statusCell(l) {
  if (l.archived) return h("span", { class: "tag" }, t("مؤرشف", "Archived"));
  const d = l.delivery;
  const progress = d?.total ? h("small", { class: "mut", title: t("أقرّ من المستلمين", "Recipients who acknowledged") }, t(`أقرّ ${num(d.ack)} من ${num(d.total)}`, `${d.ack}/${d.total} acknowledged`)) : null;
  if (l.mine) return [receiptTag(l.mine), progress];
  return [d?.total && d.ack === d.total ? h("span", { class: "tag done" }, t("مكتمل", "Complete")) : h("span", { class: "tag open" }, t("مفتوح", "Open")), progress];
}

/** one register page; `dirs` are its two kinds, incoming first */
function register(dirs) {
  // kept while the user moves between pages
  const filters = { kind: dirs[0], q: "", show: "", year: "", archived: false };

  return async function (main, me) {
    const ctx = { me, units: new Map(), users: new Map(), letters: [], compose: null };
    const tabs = h("div", { class: "tabs letters-tabs" });
    const results = h("div", {});

    async function load() {
      const [directory, data] = await Promise.all([api("/api/directory"), api("/api/letters?archived=" + (filters.archived ? 1 : 0))]);
      ctx.units = new Map(directory.units.map((u) => [u.id, u]));
      ctx.users = new Map(directory.users.map((u) => [u.id, u]));
      ctx.letters = data.letters.filter((l) => dirs.includes(l.kind));
      ctx.compose = data.compose;
    }
    ctx.reload = async () => {
      try { await load(); draw(); } catch (err) { toast(err.message, "err"); }
    };
    ctx.sent = async (kind) => { filters.kind = kind; await ctx.reload(); };

    const fail = (err) => toast(err.message, "err");
    const open = (id) => openLetter(ctx, id).catch(fail);
    /** edit and print need the text, which the list does not carry */
    const withLetter = async (id, fn) => {
      const letter = await api("/api/letters/" + id);
      await fn(letter);
      await ctx.reload();
    };

    function actions(l) {
      const button = (name, iconName, run, extra = "") => h("button", { type: "button", class: "icon " + extra, title: name, "aria-label": name,
        onClick: (e) => { e.stopPropagation?.(); Promise.resolve(run()).catch(fail); } }, icon(iconName));
      return h("div", { class: "letters-actions" },
        l.delivery ? h("button", { type: "button", class: "letters-people", title: t("المستلمون", "Recipients"), "aria-label": t("المستلمون", "Recipients"),
          onClick: (e) => { e.stopPropagation?.(); open(l.id); } }, icon("users"), num(l.delivery.total)) : null,
        l.can.ack ? button(t("أقرّ بالاستلام", "Acknowledge"), "check", async () => {
          await api(`/api/letters/${l.id}/ack`, { method: "POST" });
          toast(t("تم", "Done"));
          await ctx.reload();
        }, "letters-ack") : null,
        button(t("عرض", "Open"), "eye", () => open(l.id)),
        button(t("طباعة", "Print"), "print", () => withLetter(l.id, (letter) => printLetter(ctx, letter))),
        l.can.edit ? [
          button(t("تعديل", "Edit"), "edit", () => withLetter(l.id, (letter) => openLetterForm(ctx, letter, letter.kind, ctx.sent))),
          button(l.archived ? t("استعادة", "Restore") : t("أرشفة", "Archive"), l.archived ? "upload" : "archive", async () => {
            if (!l.archived && !confirm(t("أرشفة ", "Archive ") + l.number + "?")) return;
            await api("/api/letters/" + l.id, { method: "PATCH", body: { archived: !l.archived } });
            toast(t("تم", "Done"));
            await ctx.reload();
          }, l.archived ? "" : "danger"),
        ] : null);
    }

    function row(l) {
      const unread = !!l.mine && !l.mine.seen_at;
      const cell = (name, cls, ...kids) => h("td", { "data-label": name, class: cls }, ...kids);
      return h("tr", { class: "letters-row" + (unread ? " letters-unread" : ""), onClick: () => open(l.id) },
        cell(t("المرجع", "Reference"), "letters-ref", h("bdi", { class: "ref" }, l.number)),
        cell(t("الموضوع", "Subject"), "letters-subject", h("button", { type: "button", class: "letters-link", dir: "auto" }, l.subject),
          unread ? h("span", { class: "tag progress" }, t("جديد", "New")) : null),
        cell(t("الجهة", "Party"), "letters-party", h("span", { dir: "auto" }, l.party || "—")),
        cell(t("التاريخ", "Date"), "letters-date", h("bdi", {}, fdate(l.date))),
        cell(t("الحالة", "Status"), "letters-status", statusCell(l)),
        cell(t("إجراء", "Action"), "no-print", actions(l)));
    }

    function draw() {
      const inTab = ctx.letters.filter((l) => l.kind === filters.kind);
      const years = [...new Set(ctx.letters.map((l) => l.date.slice(0, 4)))].sort().reverse();
      if (!years.includes(filters.year)) filters.year = "";
      yearSelect.replaceChildren(h("option", { value: "" }, t("كل السنوات", "All years")), ...years.map((y) => h("option", { value: y }, y)));
      yearSelect.value = filters.year;

      tabs.replaceChildren(...dirs.map((kind) => {
        const all = ctx.letters.filter((l) => l.kind === kind);
        const fresh = all.filter((l) => l.mine && !l.mine.seen_at).length;
        return h("button", { type: "button", "aria-pressed": String(filters.kind === kind), onClick: () => { filters.kind = kind; draw(); } },
          h("span", { class: "letters-dir " + (kind.endsWith("_in") ? "in" : "out") }, icon(kind.endsWith("_in") ? "inbox" : "outbox")),
          kindName(kind), h("b", {}, num(all.length)),
          fresh ? h("span", { class: "letters-new", title: t("لم أطّلع عليها", "Unread by me") }, num(fresh)) : null);
      }));

      showSelect.replaceChildren(h("option", { value: "" }, t("كل السجلات", "All records")), ...Object.entries(SHOW)
        .filter(([k]) => k !== "waiting" || filters.show === k || inTab.some((l) => l.delivery))
        .map(([k, [name, test]]) => h("option", { value: k }, `${t(...name)} (${num(inTab.filter(test).length)})`)));
      showSelect.value = filters.show;

      const q = filters.q.trim().toLowerCase();
      const list = inTab.filter((l) =>
        (!filters.show || SHOW[filters.show][1](l)) &&
        (!filters.year || l.date.startsWith(filters.year)) &&
        (!q || [l.number, l.subject, l.party, userName(ctx, l.created_by)].join("\n").toLowerCase().includes(q)));
      const heads = [t("المرجع", "Reference"), t("الموضوع", "Subject"), t("الجهة", "Party"), t("التاريخ", "Date"), t("الحالة", "Status")];
      results.replaceChildren(list.length
        ? h("div", { class: "table-wrap letters-wrap" }, h("table", { class: "letters-table" },
          h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)), h("th", { class: "no-print" }, t("إجراء", "Action")))), h("tbody", {}, list.map(row))))
        : h("div", { class: "card letters-empty" },
          h("strong", {}, inTab.length ? t("لا توجد نتائج مطابقة.", "Nothing matches.") : filters.archived ? t("الأرشيف فارغ.", "The archive is empty.") : t("لا توجد سجلات بعد.", "Nothing here yet.")),
          h("p", { class: "mut" }, inTab.length ? t("غيّر البحث أو المرشحات.", "Change the search or filters.")
            : ctx.compose ? t("أضف سجلاً بزر «تسجيل جديد».", "Add a record with “New record”.")
              : t("ستظهر هنا السجلات الموجهة إليك.", "Records addressed to you will appear here."))));
    }

    const yearSelect = h("select", { "aria-label": t("السنة", "Year"), onChange: () => { filters.year = yearSelect.value; draw(); } });
    const showSelect = h("select", { "aria-label": t("المتابعة", "Follow-up"), onChange: () => { filters.show = showSelect.value; draw(); } });
    await load();

    main.replaceChildren(
      h("div", { class: "toolbar" }, tabs, h("span", { class: "spacer" }),
        ctx.compose ? h("button", { type: "button", class: "primary", onClick: () => openLetterForm(ctx, null, filters.kind, ctx.sent).catch(fail) }, icon("plus"), t("تسجيل جديد", "New record")) : null),
      h("div", { class: "toolbar letters-filters" },
        h("input", { type: "search", class: "letters-search", value: filters.q, placeholder: t("بحث بالرقم أو الموضوع أو الجهة…", "Search number, subject or party…"), "aria-label": t("بحث", "Search"), onInput: (e) => { filters.q = e.target.value; draw(); } }),
        yearSelect, showSelect,
        h("label", { class: "letters-archive" }, h("input", { type: "checkbox", checked: filters.archived, onChange: async (e) => { filters.archived = e.target.checked; await ctx.reload(); } }), h("span", {}, t("الأرشيف", "Archive"))),
        h("span", { class: "spacer" }),
        h("button", { type: "button", class: "icon", title: t("طباعة السجل", "Print register"), "aria-label": t("طباعة السجل", "Print register"), onClick: () => print() }, icon("print"))),
      results);
    draw();
  };
}

export default register(["letter_in", "letter_out"]);
export const decisions = register(["decision_in", "decision_out"]);
