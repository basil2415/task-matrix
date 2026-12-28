/** Meetings: scheduling, invitations, minutes and recommendations, with an agenda built from live tasks. */
import { readJson, bad, forbidden, notFound } from "../http.js";
import { newId, now, tx } from "../db.js";
import { isTop, canSeeTask, assignableIds } from "../perms.js";
import { notify } from "../notify.js";

const STATUSES = ["scheduled", "held", "cancelled"];

const mayCreate = (user) => isTop(user) || !!(user.is_head && user.unit_id);
const mayEdit = (user, meeting) => isTop(user) || meeting.organiser_id === user.id;
const attendeesOf = (db, id) => db.prepare("select user_id from meeting_attendees where meeting_id=? order by rowid").all(id).map((r) => r.user_id);
const maySee = (user, meeting, attendees) => mayEdit(user, meeting) || attendees.includes(user.id);

function visibleMeeting(db, user, id) {
  const meeting = db.prepare("select * from meetings where id=?").get(id);
  if (!meeting || !maySee(user, meeting, attendeesOf(db, id))) throw notFound();
  return meeting;
}

/** list shape: no description, minutes or recommendations (those come from GET /:id) */
function summary(db, user, meeting) {
  const { description, minutes, recommendations, ...fields } = meeting;
  return { ...fields, attendees: attendeesOf(db, meeting.id), can: { edit: mayEdit(user, meeting) } };
}

/** what needs discussing, limited to the tasks THIS viewer may see: attendees can get different agendas */
function agenda(db, user) {
  const today = new Date().toLocaleDateString("sv");
  const tasks = db.prepare("select * from tasks where archived=0 and approval<>'rejected' order by due_date is null, due_date, code").all()
    .filter((task) => canSeeTask(db, user, task));
  const pick = (test) => tasks.filter(test).map(({ id, code, title, priority, due_date }) => ({ id, code, title, priority, due_date }));
  const open = (x) => x.approval === "approved" && x.status !== "done";
  return {
    overdue: pick((x) => open(x) && !!x.due_date && x.due_date < today),
    pending: pick((x) => x.approval === "pending"),
    risks: pick((x) => open(x) && (x.priority === "urgent" || x.priority === "high")),
  };
}

const detail = (db, user, meeting) => ({
  ...summary(db, user, meeting),
  description: meeting.description,
  minutes: meeting.minutes,
  recommendations: meeting.recommendations,
  agenda: meeting.status === "scheduled" ? agenda(db, user) : null,
});

/** who the caller may invite (same reach as letters: a head stays within their own scope) */
const invitable = (db, user) => (mayCreate(user) ? [...assignableIds(db, user)].filter((id) => id !== user.id) : []);

/* ---------- input ---------- */
function text(v, max, label, required = false) {
  if (typeof v !== "string" || v.length > max) throw bad(`${label}: نص غير صالح`);
  const s = v.replace(/\r\n?/g, "\n").trim();
  if (required && !s) throw bad(`${label} مطلوب`);
  return s;
}
/** local wall-clock time "YYYY-MM-DDTHH:MM" */
function dateTime(v) {
  const d = typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? new Date(v + "Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 16) !== v) throw bad("موعد غير صالح");
  return v;
}
const PARSE = {
  title: (v) => text(v, 300, "العنوان", true),
  at: dateTime,
  place: (v) => text(v ?? "", 300, "المكان"),
  description: (v) => text(v ?? "", 5000, "الوصف"),
  minutes: (v) => text(v ?? "", 20000, "المحضر"),
  recommendations: (v) => text(v ?? "", 20000, "التوصيات"),
};

/** the attendee list asked for; `present` attendees may stay even if no longer invitable */
function invitees(db, user, list, organiserId, present) {
  if (list === undefined) return new Set();
  if (!Array.isArray(list) || list.length > 5000 || list.some((x) => typeof x !== "string")) throw bad("المدعوون: قائمة غير صالحة");
  const allowed = new Set(invitable(db, user));
  const out = new Set(list);
  out.delete(organiserId);
  if ([...out].some((id) => id !== user.id && !present.has(id) && !allowed.has(id))) throw forbidden("لا يمكنك دعوة هذا الشخص");
  return out;
}

const announce = (db, user, userIds, meeting, prefix) =>
  notify(db, user.id, userIds, "meeting", `${prefix}: ${meeting.title} — ${meeting.at.replace("T", " ")}`, "#meetings");

/* ---------- writing ---------- */
function createMeeting(db, user, input) {
  if (!mayCreate(user)) throw forbidden();
  return tx(db, () => {
    const f = {};
    for (const k of ["title", "at", "place", "description"]) f[k] = PARSE[k](input[k]);
    const to = invitees(db, user, input.users, user.id, new Set());
    const id = newId(), at = now();
    db.prepare("insert into meetings(id,title,at,place,description,organiser_id,created_at,updated_at) values(?,?,?,?,?,?,?,?)")
      .run(id, f.title, f.at, f.place, f.description, user.id, at, at);
    const add = db.prepare("insert into meeting_attendees(meeting_id,user_id) values(?,?)");
    for (const uid of to) add.run(id, uid);
    announce(db, user, to, f, "دعوة إلى اجتماع");
    return { id };
  });
}

function updateMeeting(db, user, id, input) {
  return tx(db, () => {
    const meeting = visibleMeeting(db, user, id);
    if (!mayEdit(user, meeting)) throw forbidden();
    const next = { ...meeting };
    for (const k of Object.keys(PARSE)) if (input[k] !== undefined) next[k] = PARSE[k](input[k]);
    if (input.status !== undefined) {
      if (!STATUSES.includes(input.status)) throw bad("الحالة غير صالحة");
      next.status = input.status;
    }

    const current = new Set(attendeesOf(db, id));
    let to = current, added = [], removed = [];
    if (input.users !== undefined) {
      to = invitees(db, user, input.users, meeting.organiser_id, current);
      added = [...to].filter((uid) => !current.has(uid));
      removed = [...current].filter((uid) => !to.has(uid));
      for (const uid of removed) db.prepare("delete from meeting_attendees where meeting_id=? and user_id=?").run(id, uid);
      for (const uid of added) db.prepare("insert into meeting_attendees(meeting_id,user_id) values(?,?)").run(id, uid);
    }

    db.prepare("update meetings set title=?,at=?,place=?,description=?,minutes=?,recommendations=?,status=?,updated_at=? where id=?")
      .run(next.title, next.at, next.place, next.description, next.minutes, next.recommendations, next.status, now(), id);

    const others = [meeting.organiser_id, ...to].filter((uid) => !added.includes(uid));
    const moved = ["title", "at", "place"].some((k) => next[k] !== meeting[k]);
    if (next.status === "cancelled") {
      if (meeting.status !== "cancelled") announce(db, user, [...others, ...removed], next, "أُلغي الاجتماع");
    } else if (next.status === "scheduled") {
      announce(db, user, added, next, "دعوة إلى اجتماع");
      if (moved || meeting.status !== "scheduled") announce(db, user, others, next, "تحديث اجتماع");
    }
    const written = ["minutes", "recommendations"].some((k) => next[k] !== meeting[k] && next[k]);
    if (written && next.status !== "cancelled") announce(db, user, [meeting.organiser_id, ...to], next, "محضر اجتماع");
  });
}

export default function (router, db) {
  router.add("GET", "/api/meetings", ({ user }) => {
    const rows = db.prepare("select * from meetings order by at, rowid").all()
      .filter((m) => maySee(user, m, attendeesOf(db, m.id)));
    return { meetings: rows.map((m) => summary(db, user, m)), compose: mayCreate(user) ? { user_ids: invitable(db, user) } : null };
  });

  router.add("GET", "/api/meetings/:id", ({ user, params }) => {
    const meeting = visibleMeeting(db, user, params.id);
    // an organiser who is no longer a head keeps the meeting but has nobody new to invite
    return { ...detail(db, user, meeting), invitable: mayEdit(user, meeting) ? invitable(db, user) : [] };
  });

  router.add("POST", "/api/meetings", async ({ req, user }) => createMeeting(db, user, await readJson(req)));

  router.add("PATCH", "/api/meetings/:id", async ({ req, user, params }) => {
    updateMeeting(db, user, params.id, await readJson(req));
  });
}
