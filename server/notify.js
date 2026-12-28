import { now } from "./db.js";

/** in-app notice to each id once; never to the person who caused it. link is a UI hash like "#matrix" */
export function notify(db, actorId, userIds, kind, title, link = "") {
  const add = db.prepare("insert into notifications(user_id,kind,title,link,created_at) values(?,?,?,?,?)");
  for (const id of new Set(userIds)) if (id && id !== actorId) add.run(id, kind, title, link, now());
}
