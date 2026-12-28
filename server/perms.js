/**
 * Every permission decision lives here. Routes call these; they never decide themselves.
 *  gm / exec      : see and manage every task; approve anything they did not request.
 *  head (is_head) : manages their unit and everything beneath it ("scope").
 *  member         : sees tasks they own, are assigned to, requested, or that belong to /
 *                   are shared with their unit; may propose tasks in their own unit.
 */
export const isTop = (u) => u.role === "gm" || u.role === "exec";

export function subtree(db, unitId) {
  return db.prepare(
    "with recursive s(id) as (select ? union select u.id from units u join s on u.parent_id=s.id) select id from s",
  ).all(unitId).map((r) => r.id);
}

/** units the user manages (not counting top roles, who manage all) */
export function scope(db, user) {
  return new Set(user.is_head && user.unit_id ? subtree(db, user.unit_id) : []);
}

export const managesUnit = (db, user, unitId) => isTop(user) || scope(db, user).has(unitId);

const sharedUnits = (db, taskId) => db.prepare("select unit_id from task_units where task_id=?").all(taskId).map((r) => r.unit_id);
export const isAssignee = (db, user, task) =>
  task.owner_id === user.id || !!db.prepare("select 1 from task_assignees where task_id=? and user_id=?").get(task.id, user.id);

export function managesTask(db, user, task) {
  if (isTop(user)) return true;
  const s = scope(db, user);
  return s.has(task.unit_id) || sharedUnits(db, task.id).some((u) => s.has(u));
}

export function canSeeTask(db, user, task) {
  if (managesTask(db, user, task) || isAssignee(db, user, task) || task.requested_by === user.id) return true;
  return !!user.unit_id && (task.unit_id === user.unit_id || sharedUnits(db, task.id).includes(user.unit_id));
}

/** may approve/reject: a manager of the owning unit, never their own request or (below top) their own work */
export function canDecide(db, user, task) {
  if (task.approval !== "pending" || task.requested_by === user.id) return false;
  return managesUnit(db, user, task.unit_id) && (isTop(user) || !isAssignee(db, user, task));
}

/** approval a newly created task starts with; throws nothing, returns null if not allowed at all */
export function initialApproval(db, user, unitId, assigneeIds) {
  if (isTop(user)) return "approved";
  if (scope(db, user).has(unitId)) return assigneeIds.includes(user.id) ? "pending" : "approved";
  return unitId === user.unit_id ? "pending" : null;
}

/** users this user may assign work to: top -> all active; head -> active people in scope */
export function assignableIds(db, user) {
  const all = db.prepare("select id, unit_id from users where active=1").all();
  if (isTop(user)) return new Set(all.map((x) => x.id));
  const s = scope(db, user);
  return new Set(all.filter((x) => s.has(x.unit_id)).map((x) => x.id));
}
