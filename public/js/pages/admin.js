import { h, api, toast, modal, field } from "../ui.js";
import { t, label } from "../i18n.js";
import { icon, num } from "../kit.js";

const ROLE = { gm: ["المدير العام", "General manager"], exec: ["المدير التنفيذي", "Executive director"], member: ["عضو تنفيذي", "Team member"] };
const RANK = Object.keys(ROLE);
const KIND = { office: ["المكتب", "Office"], circle: ["دائرة", "Circle"], department: ["إدارة", "Department"], section: ["قسم", "Section"] };
const KINDS = Object.keys(KIND); // highest rank first

/** form in a modal; save() throwing keeps it open */
function formModal(title, fields, save, done) {
  const submit = h("button", { class: "primary" }, t("حفظ", "Save"));
  const form = h("form", { onSubmit: async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const out = await save();
      dialog.close();
      await done(out);
    } catch (err) { toast(err.message, "err"); }
    submit.disabled = false;
  } }, fields, submit);
  const dialog = modal(title, form);
}

/** the only time a temporary password is visible */
function showPassword(email, password) {
  modal(t("كلمة مرور مؤقتة", "Temporary password"), h("div", {},
    h("p", {}, email),
    h("p", {}, h("code", { class: "secret", dir: "ltr" }, password)),
    h("p", { class: "mut" }, t("لن تظهر مرة أخرى. سيُطلب تغييرها عند أول دخول.", "It will not be shown again. It must be changed at first sign-in.")),
    h("button", { type: "button", onClick: async () => {
      try { await navigator.clipboard.writeText(password); toast(t("نُسخت", "Copied")); }
      catch { toast(t("انسخها يدوياً", "Copy it manually"), "err"); }
    } }, t("نسخ", "Copy"))));
}

/** units in tree order as [unit, depth] */
function tree(units) {
  const out = [];
  const walk = (parent, depth) => {
    for (const u of units.filter((x) => x.parent_id === parent)) {
      out.push([u, depth]);
      walk(u.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

const iconButton = (name, iconName, onClick, props = {}) => h("button", { type: "button", title: name, "aria-label": name, onClick, ...props,
  class: "icon" + (props.class ? " " + props.class : "") }, icon(iconName));

function shield() {
  const svg = icon("lock");
  svg.children[0].setAttribute("d", "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z");
  return svg;
}

async function patch(path, body, reload) {
  try { await api(path, { method: "PATCH", body }); toast(t("تم", "Done")); await reload(); }
  catch (err) { toast(err.message, "err"); }
}

export async function users(main, me) {
  const my = me.user;
  const gm = my.role === "gm";
  const [dir, data] = await Promise.all([api("/api/directory"), api("/api/users")]);
  const ordered = tree(dir.units);
  const unitName = new Map(dir.units.map((u) => [u.id, u.name]));
  const reload = () => users(main, me).catch((err) => toast(err.message, "err"));

  // mirrors the server rules, only to hide what would be refused
  const below = new Set((me.scope || []).filter((id) => id !== my.unit_id));
  const manageable = (u) => gm || (u.role === "member" && (my.role === "exec" || below.has(u.unit_id)));
  const placeable = ordered.filter(([u]) => !u.archived && (gm || my.role === "exec" || below.has(u.id)));

  function userForm(user) {
    const self = user?.id === my.id;
    const name = h("input", { required: true, maxlength: 120, value: user?.name ?? "" });
    const email = h("input", { type: "email", required: true, maxlength: 120, dir: "ltr" });
    const role = h("select", { value: user?.role ?? "member", disabled: !gm || self },
      Object.keys(ROLE).map((r) => h("option", { value: r }, label(ROLE, r))));
    const options = placeable.map(([u, depth]) => h("option", { value: u.id }, "— ".repeat(depth) + u.name));
    // an inactive account may sit in an archived unit; keep it selectable so saving does not move it
    if (user?.unit_id && !placeable.some(([u]) => u.id === user.unit_id)) {
      options.push(h("option", { value: user.unit_id }, unitName.get(user.unit_id)));
    }
    const unit = h("select", { required: true, value: user?.unit_id ?? placeable[0]?.[0].id, disabled: self }, options);
    const head = h("input", { type: "checkbox", checked: !!user?.is_head, disabled: self });

    formModal(user ? t("تعديل مستخدم", "Edit user") : t("مستخدم جديد", "New user"), [
      field(t("الاسم", "Name"), name),
      user ? null : field(t("البريد", "Email"), email),
      field(t("الدور", "Role"), role),
      field(t("الوحدة", "Unit"), unit),
      h("label", { class: "field" }, head, " ", t("مسؤول الوحدة", "Head of the unit")),
    ], () => {
      const body = { name: name.value };
      if (!self) Object.assign(body, { unit_id: unit.value, is_head: head.checked });
      if (gm && !self) body.role = role.value;
      if (user) return api("/api/users/" + user.id, { method: "PATCH", body });
      return api("/api/users", { method: "POST", body: { ...body, email: email.value } });
    }, async (out) => {
      if (!user) showPassword(email.value, out.password);
      else toast(t("تم", "Done"));
      await reload();
    });
  }

  async function reset(user) {
    if (!confirm(t("إعادة تعيين كلمة مرور ", "Reset the password of ") + user.name + "?")) return;
    try {
      const { password } = await api(`/api/users/${user.id}/reset-password`, { method: "POST" });
      showPassword(user.email, password);
    } catch (err) { toast(err.message, "err"); }
  }

  function toggle(user) {
    if (user.active && !confirm(t("إيقاف حساب ", "Deactivate ") + user.name + "?")) return;
    patch("/api/users/" + user.id, { active: !user.active }, reload);
  }

  const userCard = (u) => {
    const self = u.id === my.id;
    const can = manageable(u);
    return h("article", { class: `card user-card role-${u.role}${u.active ? "" : " inactive"}` },
      h("div", { class: "user-top" },
        h("span", { class: "user-avatar", "aria-hidden": "true" }, [...u.name.trim()][0] ?? ""),
        h("span", { class: "tag user-role" }, icon(u.role === "gm" ? "crown" : "users"), label(ROLE, u.role) + (u.is_head ? " · " + t("مدير إدارة", "Department head") : ""))),
      h("h3", { dir: "auto" }, u.name),
      h("div", { class: "user-unit", dir: "auto" }, unitName.get(u.unit_id) ?? "—"),
      h("div", { class: "user-email" }, h("bdi", { dir: "ltr" }, u.email)),
      u.active ? null : h("span", { class: "tag rejected" }, t("موقوف", "Inactive")),
      h("div", { class: "user-actions" },
        can ? iconButton(t("تعديل", "Edit"), "edit", () => userForm(u)) : null,
        can && !self ? iconButton(t("كلمة مرور جديدة", "Reset password"), "key", () => reset(u)) : null,
        can && !self ? iconButton(u.active ? t("إيقاف", "Deactivate") : t("تفعيل", "Activate"), u.active ? "eyeOff" : "eye", () => toggle(u)) : null));
  };

  const sorted = [...data.users].sort((a, b) => b.active - a.active || RANK.indexOf(a.role) - RANK.indexOf(b.role));
  main.replaceChildren(
    h("div", { class: "toolbar" },
      h("span", { class: "user-note" }, shield(), t("إنشاء وتعيين الأدوار متاح حسب الصلاحيات", "Creating accounts and assigning roles depends on your permissions")),
      h("span", { class: "spacer" }),
      placeable.length ? h("button", { type: "button", class: "primary", onClick: () => userForm() }, icon("plus"), t("مستخدم جديد", "New user")) : null),
    h("div", { class: "user-grid" }, sorted.map(userCard)));
}

export async function units(main, me) {
  const gm = me.user.role === "gm";
  const dir = await api("/api/directory");
  const reload = () => units(main, me).catch((err) => toast(err.message, "err"));

  function addUnit(parent) {
    const kinds = KINDS.slice(KINDS.indexOf(parent.kind) + 1);
    const name = h("input", { required: true, maxlength: 120 });
    const kind = h("select", {}, kinds.map((k) => h("option", { value: k }, label(KIND, k))));
    formModal(t("وحدة تحت ", "New unit under ") + parent.name, [field(t("الاسم", "Name"), name), field(t("النوع", "Type"), kind)],
      () => api("/api/units", { method: "POST", body: { name: name.value, kind: kind.value, parent_id: parent.id } }), reload);
  }

  function renameUnit(unit) {
    const name = h("input", { required: true, maxlength: 120, value: unit.name });
    formModal(t("إعادة تسمية", "Rename"), [field(t("الاسم", "Name"), name)],
      () => api("/api/units/" + unit.id, { method: "PATCH", body: { name: name.value } }), reload);
  }

  const parentArchived = (unit) => !!dir.units.find((u) => u.id === unit.parent_id)?.archived;
  const inUse = (unit) => dir.units.some((u) => u.parent_id === unit.id && !u.archived) || dir.users.some((u) => u.unit_id === unit.id && u.active);

  const unitRow = ([unit, depth]) => {
    const busy = !unit.archived && inUse(unit);
    const people = dir.users.filter((u) => u.unit_id === unit.id && u.active).length;
    return h("div", { class: `unit-row kind-${unit.kind}${unit.archived ? " archived" : ""}`, style: `margin-inline-start:${depth * 28}px` },
      h("span", { class: "unit-mark" }, icon("layers")),
      h("span", { class: "unit-name", dir: "auto" }, unit.name), h("span", { class: "tag unit-kind" }, label(KIND, unit.kind)),
      unit.archived ? h("span", { class: "tag rejected" }, t("مؤرشفة", "Archived")) : null,
      h("span", { class: "spacer" }),
      h("span", { class: "unit-people mut", title: t("الحسابات النشطة", "Active accounts") }, icon("users"), num(people)),
      gm ? h("span", { class: "row-actions" },
        !unit.archived && unit.kind !== "section" ? iconButton(t("إضافة فرعية", "Add sub-unit"), "plus", () => addUnit(unit)) : null,
        iconButton(t("إعادة تسمية", "Rename"), "edit", () => renameUnit(unit)),
        unit.kind === "office" || (unit.archived && parentArchived(unit)) ? null : iconButton(
          busy ? t("أرشفة — انقل الأشخاص والوحدات الفرعية أولاً", "Archive — move its people and sub-units first") : unit.archived ? t("استعادة", "Restore") : t("أرشفة", "Archive"),
          unit.archived ? "upload" : "archive",
          () => { if (unit.archived || confirm(t("أرشفة ", "Archive ") + unit.name + "?")) patch("/api/units/" + unit.id, { archived: !unit.archived }, reload); },
          { class: unit.archived ? null : "danger", disabled: busy })) : null);
  };

  main.replaceChildren(h("div", { class: "card unit-tree" }, tree(dir.units).map(unitRow)));
}
