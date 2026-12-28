/** Letters & decisions: a register with addressed delivery, seen and acknowledgement records. */
import { readJson, bad, forbidden, notFound } from "../http.js";
import { newId, now, tx } from "../db.js";
import { isTop, scope, subtree, canSeeTask, assignableIds } from "../perms.js";
import { notify } from "../notify.js";

const KINDS = { letter_in: "خطاب وارد", letter_out: "خطاب صادر", decision_in: "قرار وارد", decision_out: "قرار صادر" };

const mayCompose = (user) => isTop(user) || !!(user.is_head && user.unit_id);
/** top edits everything; a head only what they sent */
const mayEdit = (user, letter) => isTop(user) || (mayCompose(user) && letter.created_by === user.id);
/** delivery status belongs to the sender and top, never to other recipients */
const seesDelivery = (user, letter) => isTop(user) || letter.created_by === user.id;
const receipt = (db, letterId, userId) => db.prepare("select seen_at,ack_at from letter_recipients where letter_id=? and user_id=?").get(letterId, userId);
const recipientRows = (db, id) => db.prepare("select user_id,seen_at,ack_at from letter_recipients where letter_id=? order by rowid").all(id);

function visibleLetter(db, user, id) {
  const letter = db.prepare("select * from letters where id=?").get(id);
  if (!letter || !(seesDelivery(user, letter) || receipt(db, id, user.id))) throw notFound();
  return letter;
}

/** list shape: no body (reading it goes through GET /:id, which records "seen") and no task link */
function summary(db, user, letter) {
  const { body, task_id, ...fields } = letter;
  const mine = receipt(db, letter.id, user.id) ?? null;
  const out = {
    ...fields,
    archived: !!letter.archived,
    mine,
    can: { edit: mayEdit(user, letter), ack: !!mine && !mine.ack_at && !letter.archived },
  };
  if (seesDelivery(user, letter)) {
    const rows = recipientRows(db, letter.id);
    out.delivery = { total: rows.length, seen: rows.filter((r) => r.seen_at).length, ack: rows.filter((r) => r.ack_at).length };
  }
  return out;
}

function detail(db, user, letter) {
  const task = letter.task_id && db.prepare("select * from tasks where id=?").get(letter.task_id);
  const out = {
    ...summary(db, user, letter),
    body: letter.body,
    task: task && canSeeTask(db, user, task) ? { id: task.id, code: task.code, title: task.title } : null,
  };
  if (seesDelivery(user, letter)) out.recipients = recipientRows(db, letter.id);
  return out;
}

/** who and what the caller may address */
function addressable(db, user) {
  if (!mayCompose(user)) return null;
  const mine = isTop(user) ? null : scope(db, user);
  return {
    user_ids: [...assignableIds(db, user)].filter((id) => id !== user.id),
    unit_ids: db.prepare("select id from units where archived=0").all().map((u) => u.id).filter((id) => !mine || mine.has(id)),
  };
}

/* ---------- input ---------- */
function text(v, max, label, required = false) {
  if (typeof v !== "string" || v.length > max) throw bad(`${label}: نص غير صالح`);
  const s = v.replace(/\r\n?/g, "\n").trim();
  if (required && !s) throw bad(`${label} مطلوب`);
  return s;
}
function date(v) {
  const d = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad("تاريخ غير صالح");
  return v;
}
function ids(v, label) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 5000 || v.some((x) => typeof x !== "string")) throw bad(`${label}: قائمة غير صالحة`);
  return [...new Set(v)];
}
const PARSE = {
  number: (v) => text(v ?? "", 50, "الرقم"),
  subject: (v) => text(v, 300, "الموضوع", true),
  body: (v) => text(v ?? "", 20000, "النص"),
  party: (v) => text(v ?? "", 300, "الجهة"),
  date,
};

function checkTask(db, user, id) {
  if (id === null || id === "") return null;
  const task = typeof id === "string" && db.prepare("select * from tasks where id=?").get(id);
  if (!task || !canSeeTask(db, user, task)) throw notFound("التكليف غير موجود");
  return task.id;
}

/** people + units -> the set of user ids; `present` recipients may stay even if no longer addressable */
function expand(db, user, input, present) {
  const people = ids(input.users, "المستلمون");
  const units = ids(input.units, "الوحدات");
  const allowed = addressable(db, user);
  const users = new Set(allowed.user_ids), okUnits = new Set(allowed.unit_ids);
  if (people.some((id) => id !== user.id && !present.has(id) && !users.has(id))) throw forbidden("لا يمكنك مخاطبة هذا الشخص");
  if (units.some((id) => !okUnits.has(id))) throw forbidden("لا يمكنك مخاطبة هذه الوحدة");
  const out = new Set(people);
  const members = db.prepare("select id from users where unit_id=? and active=1");
  // a unit means everyone active in it and beneath it, as of now
  for (const unit of units) for (const u of subtree(db, unit)) for (const m of members.all(u)) if (users.has(m.id)) out.add(m.id);
  out.delete(user.id);
  return out;
}

/** next "2026/014" for this kind and year */
function nextNumber(db, kind, year) {
  let max = 0;
  for (const { number } of db.prepare("select number from letters where kind=? and number like ?").all(kind, `${year}/%`)) {
    const n = /^\d{4}\/(\d{1,9})$/.exec(number);
    if (n) max = Math.max(max, Number(n[1]));
  }
  return `${year}/${String(max + 1).padStart(3, "0")}`;
}

const announce = (db, user, userIds, letter, updated = false) =>
  notify(db, user.id, userIds, "letter", `${updated ? "تحديث: " : ""}${KINDS[letter.kind]} ${letter.number}: ${letter.subject}`,
    letter.kind.startsWith("decision_") ? "#decisions" : "#letters");

/* ---------- writing ---------- */
function createLetter(db, user, input) {
  if (!mayCompose(user)) throw forbidden();
  return tx(db, () => {
    if (!Object.hasOwn(KINDS, input.kind)) throw bad("النوع غير صالح");
    const f = { kind: input.kind };
    for (const k of Object.keys(PARSE)) f[k] = PARSE[k](input[k]);
    f.number ||= nextNumber(db, f.kind, f.date.slice(0, 4));
    const taskId = checkTask(db, user, input.task_id ?? null);
    const to = expand(db, user, input, new Set());
    const id = newId(), at = now();
    db.prepare("insert into letters(id,number,kind,subject,body,party,date,task_id,created_by,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, f.number, f.kind, f.subject, f.body, f.party, f.date, taskId, user.id, at, at);
    const add = db.prepare("insert into letter_recipients(letter_id,user_id) values(?,?)");
    for (const uid of to) add.run(id, uid);
    announce(db, user, to, f);
    return { id, number: f.number, recipients: to.size };
  });
}

function updateLetter(db, user, id, input) {
  return tx(db, () => {
    const letter = visibleLetter(db, user, id);
    if (!mayEdit(user, letter)) throw forbidden();
    if (input.kind !== undefined && input.kind !== letter.kind) throw bad("لا يمكن تغيير النوع");
    const next = { ...letter };
    for (const k of Object.keys(PARSE)) if (input[k] !== undefined) next[k] = PARSE[k](input[k]);
    next.number ||= nextNumber(db, next.kind, next.date.slice(0, 4));
    // an unchanged link is kept even if the editor can no longer see that task
    if (input.task_id !== undefined && input.task_id !== letter.task_id) next.task_id = checkTask(db, user, input.task_id);
    if (input.archived !== undefined) {
      if (typeof input.archived !== "boolean") throw bad("قيمة الأرشفة غير صالحة");
      next.archived = input.archived ? 1 : 0;
    }

    const current = new Map(recipientRows(db, id).map((r) => [r.user_id, r]));
    let to = new Set(current.keys()), added = [];
    if (input.users !== undefined || input.units !== undefined) {
      to = expand(db, user, input, current);
      const removed = [...current.keys()].filter((uid) => !to.has(uid));
      if (removed.some((uid) => current.get(uid).ack_at)) throw bad("لا يمكن حذف مستلم أقرّ بالاستلام");
      for (const uid of removed) db.prepare("delete from letter_recipients where letter_id=? and user_id=?").run(id, uid);
      added = [...to].filter((uid) => !current.has(uid));
      for (const uid of added) db.prepare("insert into letter_recipients(letter_id,user_id) values(?,?)").run(id, uid);
    }

    db.prepare("update letters set number=?,subject=?,body=?,party=?,date=?,task_id=?,archived=?,updated_at=? where id=?")
      .run(next.number, next.subject, next.body, next.party, next.date, next.task_id, next.archived, now(), id);

    // an acknowledgement covers the text that was read: a new text needs a new one
    const rewritten = next.subject !== letter.subject || next.body !== letter.body;
    if (rewritten) db.prepare("update letter_recipients set seen_at=null, ack_at=null where letter_id=?").run(id);
    if (!next.archived) {
      announce(db, user, added, next);
      if (rewritten) announce(db, user, [...to].filter((uid) => !added.includes(uid)), next, true);
    }
  });
}

const markSeen = (db, user, id) =>
  db.prepare("update letter_recipients set seen_at=? where letter_id=? and user_id=? and seen_at is null").run(now(), id, user.id);

export default function (router, db) {
  router.add("GET", "/api/letters", ({ user, query }) => {
    const rows = db.prepare("select * from letters where archived=? order by date desc, created_at desc, rowid desc")
      .all(query.get("archived") === "1" ? 1 : 0)
      .filter((l) => seesDelivery(user, l) || receipt(db, l.id, user.id));
    return { letters: rows.map((l) => summary(db, user, l)), compose: addressable(db, user) };
  });

  router.add("GET", "/api/letters/:id", ({ user, params }) => {
    const letter = visibleLetter(db, user, params.id);
    markSeen(db, user, letter.id);
    return detail(db, user, letter);
  });

  router.add("POST", "/api/letters", async ({ req, user }) => createLetter(db, user, await readJson(req)));

  router.add("PATCH", "/api/letters/:id", async ({ req, user, params }) => {
    updateLetter(db, user, params.id, await readJson(req));
  });

  router.add("POST", "/api/letters/:id/ack", ({ user, params }) => {
    const letter = visibleLetter(db, user, params.id);
    if (!receipt(db, letter.id, user.id)) throw forbidden("الإقرار للمستلم فقط");
    if (letter.archived) throw bad("الخطاب مؤرشف");
    markSeen(db, user, letter.id);
    db.prepare("update letter_recipients set ack_at=? where letter_id=? and user_id=? and ack_at is null").run(now(), letter.id, user.id);
  });
}
