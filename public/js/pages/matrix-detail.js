/** Task detail dialog: facts, shares, approval, dependencies, comments, activity. */
import { h, api, modal, field, toast } from "../ui.js";
import { t, STATUS, label } from "../i18n.js";
import { userName, unitName, orderedAssignees, options, statusTag, priorityTag, approvalTag, progressBar, when, day, errorBox, showError, taskRef, activityDetail } from "./matrix-common.js";
import { openForm } from "./matrix-form.js";

const ACTIONS = {
  create: ["أنشأ التكليف", "created the task"], update: ["عدّل", "updated"], decide: ["قرار اعتماد", "approval decision"],
  approve: ["اعتمد", "approved"], reject: ["رفض", "rejected"], archive: ["أرشف", "archived"], restore: ["استعاد", "restored"],
  status: ["غيّر الحالة", "changed status"], share: ["حدّث حصته", "updated their share"], comment: ["علّق", "commented"],
};

export function openDetail(ctx, id) {
  const box = h("div", { class: "mx-detail" });
  const dialog = modal(ctx.tasks.get(id)?.code ?? "", box);
  let current = id, draft = "";

  const fact = (name, value) => h("div", {}, h("div", { class: "mut" }, name), h("div", { dir: "auto" }, value));
  const section = (title, ...kids) => h("section", {}, h("h4", {}, title), ...kids);

  function show(nextId) { current = nextId; draft = ""; render(); }

  /** run an action, then reload the data and redraw this dialog */
  async function act(button, error, request, message) {
    showError(error);
    button.disabled = true;
    try {
      await request();
      toast(message ?? t("تم", "Done"));
      await ctx.reload();
      render();
    } catch (err) {
      showError(error, err.message);
      button.disabled = false;
    }
  }

  function render() {
    const task = ctx.tasks.get(current);
    if (!task) return dialog.close();
    const url = "/api/tasks/" + task.id;
    const can = task.can;
    const error = errorBox();
    const button = (text, props, run, message) => {
      const b = h("button", { type: "button", ...props, onClick: () => run && act(b, error, run, message) }, text);
      return b;
    };
    const team = orderedAssignees(task);

    const shares = section(t("الحصص", "Shares"), team.length ? h("ul", { class: "mx-list" }, team.map((a) => h("li", {},
      h("span", { class: "tag " + (a.done ? "done" : "") }, a.done ? "✓ " + t("أنجز", "Done") : t("لم ينجز", "Not done")),
      h("strong", { dir: "auto" }, userName(ctx, a.user_id)),
      h("span", { class: "mut" }, `${t("الوزن", "Weight")}: ${a.weight}`),
      a.note ? h("span", { class: "mut", dir: "auto" }, a.note) : null))) : h("p", { class: "mut" }, t("لا يوجد مكلّفون", "No assignees")));
    const mine = team.find((a) => a.user_id === ctx.me.user.id);
    if (can.complete && mine) shares.append(button(mine.done ? t("التراجع عن إنجاز حصتي", "Undo my share") : t("أنجزت حصتي", "My share is done"),
      { class: mine.done ? "" : "primary" }, () => api(url + "/share", { method: "POST", body: { done: !mine.done } })));

    // assignees who do not manage the task may still move status / progress
    let progress = null;
    if (can.complete && !can.edit) {
      const { delayed, ...stored } = STATUS;
      const status = h("select", { value: task.status }, options(stored));
      const pct = h("input", { type: "number", min: 0, max: 100, value: task.pct, disabled: team.length > 1 });
      progress = section(t("تحديث التقدم", "Update progress"), h("div", { class: "grid" }, field(t("الحالة", "Status"), status), field(t("نسبة الإنجاز %", "Progress %"), pct)),
        button(t("حفظ التقدم", "Save progress"), {}, () => {
          const body = {};
          if (status.value !== task.status) body.status = status.value;
          if (Number(pct.value) !== task.pct && status.value !== "done") body.pct = Number(pct.value);
          return api(url, { method: "PATCH", body });
        }));
    }

    let decision = null;
    if (can.decide) {
      const reason = h("textarea", { dir: "auto", placeholder: t("سبب الرفض (مطلوب عند الرفض)", "Reason (required to reject)") });
      const reject = button(t("رفض", "Reject"), { class: "danger" });
      reject.addEventListener("click", () => {
        if (!reason.value.trim()) return showError(error, t("اكتب سبب الرفض", "Write the reason for rejecting"));
        act(reject, error, () => api(url + "/decide", { method: "POST", body: { approve: false, reason: reason.value.trim() } }));
      });
      decision = section(t("الاعتماد", "Approval"), reason, h("div", { class: "toolbar" },
        button(t("اعتماد", "Approve"), { class: "primary" }, () => api(url + "/decide", { method: "POST", body: { approve: true } })), reject));
    }

    const actions = h("div", { class: "toolbar" },
      can.edit ? h("button", { type: "button", onClick: () => openForm(ctx, task, async () => { await ctx.reload(); render(); }) }, t("تعديل", "Edit")) : null,
      can.edit ? button(task.archived ? t("استعادة", "Restore") : t("أرشفة", "Archive"), {}, () => api(url, { method: "PATCH", body: { archived: !task.archived } })) : null,
      can.purge ? h("button", { type: "button", class: "danger", onClick: async (e) => {
        if (!confirm(t("حذف نهائي لا يمكن التراجع عنه. متابعة؟", "Permanently delete this task? This cannot be undone."))) return;
        e.target.disabled = true;
        try {
          await api(url, { method: "DELETE" });
          dialog.close();
          toast(t("حُذف", "Deleted"));
          await ctx.reload();
        } catch (err) { showError(error, err.message); e.target.disabled = false; }
      } }, t("حذف نهائي", "Delete permanently")) : null);

    const comments = h("div", {}, h("p", { class: "mut" }, t("جارٍ التحميل…", "Loading…")));
    const activity = h("ul", { class: "mx-list" });
    const text = h("textarea", { dir: "auto", required: true, value: draft, placeholder: t("اكتب تعليقاً…", "Write a comment…"), onInput: (e) => { draft = e.target.value; } });
    const send = h("button", { type: "submit" }, t("إرسال", "Send"));
    const commentForm = h("form", { onSubmit: (e) => {
      e.preventDefault();
      const body = text.value.trim();
      if (body) act(send, error, async () => { await api(url + "/comments", { method: "POST", body: { body } }); draft = ""; }, t("أضيف التعليق", "Comment added"));
    } }, text, send);

    box.replaceChildren(
      h("h3", { dir: "auto" }, task.title),
      h("div", { class: "mx-tags" }, statusTag(task), priorityTag(task), approvalTag(task), task.archived ? h("span", { class: "tag" }, t("مؤرشف", "Archived")) : null),
      progressBar(task.pct),
      task.approval === "rejected" && task.rejection_reason ? h("p", { class: "mx-error", dir: "auto" }, `${t("سبب الرفض", "Rejection reason")}: ${task.rejection_reason}`) : "",
      h("div", { class: "grid mx-facts" },
        fact(t("الوحدة", "Unit"), unitName(ctx, task.unit_id)),
        fact(t("وحدات مشاركة", "Shared units"), task.units.map((u) => unitName(ctx, u)).join("، ") || "—"),
        fact(t("المسؤول", "Owner"), task.owner_id ? userName(ctx, task.owner_id) : "—"),
        fact(t("تاريخ البدء", "Start date"), day(task.start_date)),
        fact(t("الاستحقاق", "Due date"), day(task.due_date)),
        task.requested_by ? fact(t("مقدّم الطلب", "Requested by"), userName(ctx, task.requested_by)) : null,
        task.completed_at ? fact(t("تاريخ الإنجاز", "Completed"), when(task.completed_at)) : null),
      task.notes ? h("p", { class: "mx-text", dir: "auto" }, task.notes) : "",
      actions, error, decision ?? "", shares, progress ?? "",
      task.deps.length ? section(t("يعتمد على", "Depends on"), h("ul", { class: "mx-list" }, task.deps.map((depId) => {
        const dep = ctx.tasks.get(depId);
        return h("li", {}, dep ? statusTag(dep) : null,
          dep ? h("button", { type: "button", class: "mx-link", dir: "auto", onClick: () => show(depId) }, taskRef(ctx, depId)) : h("span", { class: "mut" }, taskRef(ctx, depId)));
      }))) : "",
      section(t("التعليقات", "Comments"), comments, commentForm),
      h("details", {}, h("summary", {}, t("سجل النشاط", "Activity")), activity));

    api(url + "/comments").then((data) => {
      comments.replaceChildren(...(data.comments.length ? data.comments.map((c) => h("div", { class: "mx-comment" },
        h("div", {}, h("strong", { dir: "auto" }, userName(ctx, c.user_id)), " ", when(c.created_at)),
        h("div", { class: "mx-text", dir: "auto" }, c.body))) : [h("p", { class: "mut" }, t("لا توجد تعليقات", "No comments yet"))]));
      activity.replaceChildren(...(data.activity ?? []).map((a) => h("li", {}, when(a.created_at),
        h("strong", { dir: "auto" }, userName(ctx, a.user_id)), h("span", {}, label(ACTIONS, a.action)),
        a.detail ? h("span", { class: "mut", dir: "auto" }, activityDetail(a)) : null)));
    }).catch((err) => comments.replaceChildren(h("p", { class: "mx-error" }, err.message)));
  }

  render();
  return dialog;
}
