import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const SCHEMA = `
create table if not exists units(
  id text primary key, name text not null, parent_id text references units(id),
  kind text not null check(kind in ('office','circle','department','section')),
  archived integer not null default 0);
create table if not exists users(
  id text primary key, email text not null unique, name text not null,
  role text not null default 'member' check(role in ('gm','exec','member')),
  unit_id text references units(id), is_head integer not null default 0,
  active integer not null default 1, pass_hash text not null,
  must_change integer not null default 0, created_at text not null);
create table if not exists sessions(
  token_hash text primary key, user_id text not null references users(id) on delete cascade,
  expires_at integer not null);
create table if not exists tasks(
  id text primary key, code text not null unique, title text not null,
  unit_id text not null references units(id), owner_id text references users(id),
  priority text not null default 'medium' check(priority in ('urgent','high','medium','low')),
  status text not null default 'notstarted' check(status in ('notstarted','progress','done')),
  pct integer not null default 0 check(pct between 0 and 100),
  start_date text, due_date text, notes text not null default '',
  approval text not null default 'approved' check(approval in ('approved','pending','rejected')),
  rejection_reason text, requested_by text references users(id),
  archived integer not null default 0, created_by text not null references users(id),
  created_at text not null, updated_at text not null, completed_at text);
create table if not exists task_assignees(
  task_id text not null references tasks(id) on delete cascade,
  user_id text not null references users(id),
  weight real not null default 1 check(weight > 0),
  done integer not null default 0, note text not null default '',
  primary key(task_id, user_id));
create table if not exists task_units(
  task_id text not null references tasks(id) on delete cascade,
  unit_id text not null references units(id), primary key(task_id, unit_id));
create table if not exists task_deps(
  task_id text not null references tasks(id) on delete cascade,
  depends_on text not null references tasks(id) on delete cascade,
  primary key(task_id, depends_on), check(task_id <> depends_on));
create table if not exists comments(
  id text primary key, task_id text not null references tasks(id) on delete cascade,
  user_id text not null references users(id), body text not null, created_at text not null);
create table if not exists activity(
  id integer primary key autoincrement, task_id text references tasks(id) on delete cascade,
  user_id text not null references users(id), action text not null,
  detail text not null default '', created_at text not null);
create table if not exists notifications(
  id integer primary key autoincrement, user_id text not null references users(id) on delete cascade,
  kind text not null, title text not null, link text not null default '', read integer not null default 0, created_at text not null);
create table if not exists letters(
  id text primary key, number text not null default '', kind text not null check(kind in ('letter_in','letter_out','decision_in','decision_out')),
  subject text not null, body text not null default '', party text not null default '', date text not null,
  task_id text references tasks(id) on delete set null, archived integer not null default 0,
  created_by text not null references users(id), created_at text not null, updated_at text not null);
create table if not exists letter_recipients(
  letter_id text not null references letters(id) on delete cascade, user_id text not null references users(id),
  seen_at text, ack_at text, primary key(letter_id,user_id));
create table if not exists objectives(
  id text primary key, year integer not null, title text not null, description text not null default '',
  unit_id text not null references units(id), owner_id text references users(id),
  weight real not null default 1 check(weight > 0), due_date text, archived integer not null default 0,
  created_by text not null references users(id), created_at text not null);
create table if not exists milestones(
  id text primary key, objective_id text not null references objectives(id) on delete cascade,
  title text not null, quarter integer not null check(quarter between 1 and 4), done integer not null default 0);
create table if not exists objective_tasks(
  objective_id text not null references objectives(id) on delete cascade,
  task_id text not null references tasks(id) on delete cascade, primary key(objective_id,task_id));
create table if not exists meetings(
  id text primary key, title text not null, at text not null, place text not null default '',
  description text not null default '', minutes text not null default '', recommendations text not null default '',
  status text not null default 'scheduled' check(status in ('scheduled','held','cancelled')),
  organiser_id text not null references users(id), created_at text not null, updated_at text not null);
create table if not exists meeting_attendees(
  meeting_id text not null references meetings(id) on delete cascade,
  user_id text not null references users(id), primary key(meeting_id,user_id));
`;

export const newId = () => randomUUID();
export const now = () => new Date().toISOString();

export function openDb(file) {
  const path = file ?? process.env.DB_FILE ?? join(dirname(fileURLToPath(import.meta.url)), "..", "data", "app.db");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("pragma foreign_keys = on; pragma journal_mode = wal; pragma busy_timeout = 3000;");
  db.exec(SCHEMA);
  if (!db.prepare("select 1 from units where kind='office'").get()) {
    db.prepare("insert into units(id,name,kind) values(?,?,'office')").run(newId(), "المكتب التنفيذي");
  }
  return db;
}

/** run fn inside a transaction; fn must be synchronous */
export function tx(db, fn) {
  db.exec("begin immediate");
  try { const r = fn(); db.exec("commit"); return r; }
  catch (e) { db.exec("rollback"); throw e; }
}
