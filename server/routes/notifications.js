/** In-app notices (stored) and due-date reminders (computed). Everyone reads only their own. */
import { readJson, bad, notFound } from "../http.js";

const SOON_DAYS = 3;
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString("sv");
};

function reminders(db, userId) {
  const today = day(0);
  return db.prepare(
    `select t.code,t.title,t.due_date from tasks t join task_assignees a on a.task_id=t.id
     where a.user_id=? and t.status<>'done' and t.approval='approved' and t.archived=0 and t.due_date<=?
     order by t.due_date, t.code`,
  ).all(userId, day(SOON_DAYS)).map((r) => ({
    kind: r.due_date < today ? "overdue" : "due_soon",
    title: `${r.title} (${r.code})`,
    due_date: r.due_date,
    link: "#matrix",
  }));
}

export default function (router, db) {
  router.add("GET", "/api/notifications/count", ({ user }) => ({
    unread: db.prepare("select count(*) as n from notifications where user_id=? and read=0").get(user.id).n,
  }));

  router.add("GET", "/api/notifications", ({ user }) => ({
    items: db.prepare("select id,kind,title,link,read,created_at from notifications where user_id=? order by id desc limit 200")
      .all(user.id).map((n) => ({ ...n, read: !!n.read })),
    reminders: reminders(db, user.id),
  }));

  router.add("POST", "/api/notifications/read", async ({ req, user }) => {
    const { id } = await readJson(req);
    if (id === undefined) return void db.prepare("update notifications set read=1 where user_id=?").run(user.id);
    if (!Number.isInteger(id)) throw bad("قيمة غير صالحة");
    // someone else's notice looks the same as a missing one
    if (!db.prepare("update notifications set read=1 where id=? and user_id=?").run(id, user.id).changes) throw notFound();
  });
}
