# Task Matrix Lite — build contract

Windows-friendly, Node >= 24 only. NO npm packages, no build step, no native modules, no CDN.
ES modules. Server: node:http + node:sqlite (synchronous). UI: vanilla JS, Arabic (RTL) default with
English via t("عربي","English"). Read server/*.js and public/js/{ui,i18n,app}.js first: use them,
do not edit them. server/app.js imports routes/{auth,admin,tasks,transfer}.js, each
`export default function (router, db)`. Handlers get {req,res,user,params,query}, return a JSON value,
throw bad()/forbidden()/notFound(). `user` = {id,email,name,role,unit_id,is_head,must_change}.
All permission rules come from server/perms.js. Never innerHTML with data (CSP: no inline scripts).
A task the caller cannot see is 404. Keep code compact and readable.

## Admin API (routes/admin.js)
- GET /api/directory (any signed-in user) -> {units:[{id,name,parent_id,kind,archived}], users:[{id,name,unit_id,role,is_head,active,open_count}]}
  no email or hashes here. open_count = unarchived not-done tasks the person is assigned to.
- GET /api/users (gm, exec, or head) -> {users:[{id,email,name,role,unit_id,is_head,active}]}; a head sees only their scope.
- POST /api/users {email,name,role,unit_id,is_head} -> {id,password} (tempPassword, must_change=1)
- PATCH /api/users/:id {name?,role?,unit_id?,is_head?,active?}; POST /api/users/:id/reset-password -> {password}
- POST /api/units {name,parent_id,kind}; PATCH /api/units/:id {name?,archived?}
Rules: only gm changes units, roles, or gm/exec accounts. exec manages member accounts. A head manages only
members (not themselves, not gm/exec) whose unit is strictly BELOW the head's own unit, and may only place/appoint there.
Nobody changes their own role/active/unit/is_head. At least one active gm must remain. At most one head per unit.
Deactivating or password reset ends that user's sessions (endUserSessions). A unit cannot be archived with active
sub-units, active people or unarchived tasks; the office cannot be archived. parent must outrank child
(office > circle > department > section; levels may be skipped).

## Task API (routes/tasks.js)
Task JSON: {id,code,title,unit_id,owner_id,priority,status,pct,start_date,due_date,notes,approval,rejection_reason,
requested_by,archived,created_at,updated_at,completed_at, assignees:[{user_id,weight,done,note}], units:[unit_id],
deps:[task_id], can:{edit,decide,manage,complete,purge}}
  edit = managesTask and task not pending/rejected by self; manage = managesTask; decide = canDecide;
  complete = caller is assignee and task approved and not archived; purge = isTop and archived.
- GET /api/tasks?archived=0|1 -> {tasks:[...]} all visible tasks (no paging; filter client-side)
- POST /api/tasks {title,unit_id,priority,status,pct,start_date,due_date,notes,assignees:[{user_id,weight,note}],units:[],deps:[]} -> {id}
  approval = initialApproval(); null => 403. A head's task with themselves among the assignees is pending; so is an approved
  task they created or approved once they add themselves (403 if already started). Below top, assignees cannot decide.
  A non-manager's proposal is forced to owner=self, assignees=[self],
  units=[]. Otherwise owner_id = first assignee; assignees must be in assignableIds (already-present ones may stay).
  code = "T-XXXXXX" random, unique.
- PATCH /api/tasks/:id any subset of the same fields, plus archived (bool). Only managers of the task.
  Changing unit_id requires managing the new unit. Non-managers who are assignees may change only status/pct.
  A requester cannot edit their pending/rejected task unless isTop. Omitted fields are unchanged;
  unchanged assignees keep their done flag.
- DELETE /api/tasks/:id  only isTop and only when archived.
- POST /api/tasks/:id/decide {approve:bool,reason} (canDecide; reason required to reject)
- POST /api/tasks/:id/share {done:bool}  caller toggles their own share.
- GET /api/tasks/:id/comments -> {comments:[{id,user_id,body,created_at}], activity:[{user_id,action,detail,created_at}]}
- POST /api/tasks/:id/comments {body}  (anyone who can see it)
Progress rules: with 2+ assignees, pct = round(100*done_weight/total_weight) after any share toggle; 100 => done;
>0 and notstarted => progress; <100 and done => progress. Setting status done sets pct 100, all shares done,
completed_at; leaving done clears completed_at and all shares. Pending/rejected tasks cannot be progressed.
A task cannot become done while a dependency is not done. No self or cyclic dependencies. Deps must be visible
to the caller. Log create/update/decide/archive/status changes into `activity`. Multi-row writes use tx().

## Transfer API (routes/transfer.js)
- GET /api/export.csv?archived=0|1 -> CSV (UTF-8 BOM) of visible tasks. Columns:
  code,title,unit,shared_units,assignees,priority,status,pct,start_date,due_date,notes  (names, multi-values joined by "؛").
  Neutralise spreadsheet formulas (cells starting = + - @ tab CR get a leading ').
- POST /api/import {csv:string, dryRun:bool} -> {created:n, updated:n, errors:[{row,message}]}
  Match by code (update) else create. Unknown unit/person names are row errors, nothing is auto-created.
  Each row atomic; permissions exactly as POST/PATCH tasks (export a shared function from tasks.js:
  `createTask(db,user,input)->id` and `updateTask(db,user,id,input)`, both synchronous, throwing HttpError;
  they open their own tx). Arabic headers are not required. Max 2000 rows. Re-importing an export must be a no-op
  success (strip the leading ' added on export).

## UI pages: public/js/pages/*.js, `export default async function (main, me)` rendering into `main`
me = {user, scope:[unit ids]}. After a change, re-render by reloading data.
- matrix.js: toolbar (search, status incl. delayed, unit filter incl. sub-units, priority, sort, archive toggle,
  new/propose, export link, import file with dry-run confirm, print); table; click row for detail dialog with
  shares ("my share done" button), dependencies, comments, activity, approve/reject, archive/restore/delete;
  create/edit form: unit, shared units, assignees with weight and note (show open_count), priority, status, pct, dates, notes, deps.
- kanban.js: three status columns, drag and drop plus a select per card for touch; refuses with server message;
  only approved unarchived tasks.
- dashboard.js: totals, completion %, overdue, due in 7 days, pending approvals awaiting me, by unit, by person. CSS bars only.
- admin.js: users (create, edit, deactivate, reset password, show temp password once) and unit tree (gm only for unit changes).
Add page-specific CSS only as inline style attributes or small classes appended at the END of public/css/app.css
under a `/* <page> */` comment (append with >>; never rewrite the file).

## Tests
node:test in test/<area>.test.js: createApp(openDb(":memory:")), listen on port 0, use fetch. Insert fixture users
directly with hashPassword. Cover permission refusals, not just success. Run `node --test test/<area>.test.js`.

## Phase 2 features (notifications, letters, planning, reports)
Tables are in server/db.js. Page hash = page name. app.js (nav, badge) and server/app.js are already wired: do not edit them.
Notices: server/notify.js `notify(db, actorId, userIds, kind, title, link)`. Title is Arabic text. Never put content in a title
that a recipient could not already see. Visual style: reuse classes in public/css/app.css (.card .toolbar .table-wrap .tag
.ledger .avatar .grid .mut), dialogs via modal(), helpers in pages/matrix-common.js (avatar, people, tag, errorBox...).
Append own CSS with >> under a comment. The result must look like a professional product: real empty states, summaries, filters.

### Notifications
GET /api/notifications/count -> {unread}; GET /api/notifications -> {items:[{id,kind,title,link,read,created_at}], reminders:[{kind,title,link}]}
(own only; reminders = computed, not stored: own assigned not-done tasks overdue or due within 3 days).
POST /api/notifications/read {id?} (no id = all). Hooks in routes/tasks.js: newly assigned people; proposal -> managers of the unit;
decision -> requester; comment -> other assignees and owner; task done -> creator. Only notify people who can see the task.

### Letters & decisions
kind letter_in|letter_out|decision_in|decision_out. Create/edit/archive: gm, exec, or a head (heads may address only people in
their scope; top may address anyone active). Visible to: gm/exec, the creator, recipients. Recipients chosen as people and/or
units (a unit expands to its active people at send time). Opening by a recipient records seen_at; "acknowledge" records ack_at.
Sender and top see per-recipient delivery status; other recipients do not see each other's. Auto number like "2026/014" per
kind and year when left blank. Optional linked task (must be visible to the sender; a recipient sees the link only if they can
see the task). Notify recipients. Page: tabs by kind, search, table, detail dialog, compose form, print.

### Planning
Yearly objectives with weight, unit, owner, due date, quarterly milestones and linked tasks. Create/edit: gm/exec anywhere;
heads for units in scope. Visible: gm/exec all; others: objectives of the office, their own unit, units above it, and their scope.
Progress = average pct of linked approved unarchived tasks; with none, share of milestones done; say which in the UI.
Only tasks the caller can see are listed (the percentage may include hidden ones). Linking requires managing the objective and seeing
the task. Page: year picker, weighted overall progress, cards per objective with status on/off track (expected by elapsed time),
milestones checklist, linked tasks, forms.

### Reports
Everyone sees their own scorecard; heads their scope; gm/exec everything. GET /api/reports?from&to -> per person and per unit:
assigned, done, done on time, overdue, open, completion %, on-time %. GET /api/reports/activity (gm/exec: all; heads: tasks in scope;
others 403), newest 200. GET /api/reports.csv (formula-safe, BOM). Page: period filter, summary, sortable tables, bar visuals,
activity log, CSV and print.
