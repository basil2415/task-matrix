/** Planning arithmetic, shared by the server and the page. No DOM here. */

/** points an objective may trail the time-based expectation and still be on track */
export const TOLERANCE = 10;

/** average pct of linked approved unarchived tasks; with none, share of milestones done */
export function progressOf(tasks, milestones) {
  const counted = tasks.filter((t) => t.approval === "approved" && !t.archived);
  if (counted.length) return { progress: Math.round(counted.reduce((s, t) => s + t.pct, 0) / counted.length), basis: "tasks" };
  if (milestones.length) return { progress: Math.round((100 * milestones.filter((m) => m.done).length) / milestones.length), basis: "milestones" };
  return { progress: 0, basis: "none" };
}

/** expected = share of the time from 1 January to the due date (or year end) that has passed */
export function trackOf(year, dueDate, progress, today) {
  const start = Date.parse(`${year}-01-01`), end = Date.parse(dueDate || `${year}-12-31`), at = Date.parse(today);
  const expected = at < start ? 0 : at >= end ? 100 : Math.round((100 * (at - start)) / (end - start));
  const track = progress >= 100 ? "done" : at < start ? "upcoming" : at > end || progress < expected - TOLERANCE ? "off" : "on";
  return { expected, track };
}

/** weight-weighted average of objectives[key] */
export function weighted(objectives, key) {
  const total = objectives.reduce((s, o) => s + o.weight, 0);
  return total ? Math.round(objectives.reduce((s, o) => s + o.weight * o[key], 0) / total) : 0;
}
