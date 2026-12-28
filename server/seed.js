/** Sample data for demos. Only fills an empty system (no tasks, letters, objectives or meetings). */
import { openDb, newId, now, tx } from "./db.js";
import { hashPassword, tempPassword } from "./auth.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function seed(db, password = tempPassword()) {
  for (const t of ["tasks", "letters", "objectives", "meetings"]) {
    if (db.prepare(`select 1 from ${t} limit 1`).get()) return null;
  }
  return tx(db, () => {
    const office = db.prepare("select id from units where kind='office'").get().id;
    const unit = (name, parent, kind) => {
      const id = newId();
      db.prepare("insert into units(id,name,parent_id,kind) values(?,?,?,?)").run(id, name, parent, kind);
      return id;
    };
    const ops = unit("دائرة العمليات", office, "circle");
    const it = unit("إدارة التقنية", ops, "department");
    const hr = unit("إدارة الموارد البشرية", office, "department");

    const hash = hashPassword(password);
    const user = (email, name, role, unitId, head) => {
      const id = newId();
      db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
        .run(id, email, name, role, unitId, head, hash, now());
      return id;
    };
    const gm = user("gm@demo.test", "مستخدم أ", "gm", office, 0);
    const itHead = user("head.it@demo.test", "مستخدم ب", "member", it, 1);
    const itMember = user("member.it@demo.test", "مستخدم ج", "member", it, 0);
    const hrHead = user("head.hr@demo.test", "مستخدم د", "member", hr, 1);

    const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("sv");
    let n = 0;
    const tasks = [];
    const task = (title, unitId, who, priority, status, pct, due, approval = "approved") => {
      const id = newId();
      const asker = approval === "pending" ? who[0] : null;
      db.prepare("insert into tasks(id,code,title,unit_id,owner_id,priority,status,pct,due_date,approval,requested_by,created_by,created_at,updated_at,completed_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, "T-DEMO0" + ++n, title, unitId, who[0], priority, status, pct, day(due), approval, asker, asker ?? gm, now(), now(), status === "done" ? now() : null);
      for (const w of who) db.prepare("insert into task_assignees(task_id,user_id,done) values(?,?,?)").run(id, w, status === "done" ? 1 : 0);
      tasks.push({ id, unitId });
    };
    task("تحديث شبكة المكتب", it, [itHead, itMember], "urgent", "progress", 50, 3);
    task("إعداد تقرير الربع الرابع", office, [gm], "high", "notstarted", 0, 12);
    task("مراجعة عقود الموظفين", hr, [hrHead], "medium", "progress", 30, -4);
    task("نسخ احتياطي للخوادم", it, [itMember], "high", "done", 100, -1);
    task("خطة تدريب الموظفين الجدد", hr, [hrHead], "low", "notstarted", 0, 20);
    task("شراء أجهزة حاسوب", it, [itMember], "medium", "notstarted", 0, 9, "pending");

    for (const [kind, number, subject, party] of [
      ["letter_in", "001", "طلب تحديث بيانات الموردين", "وزارة التجارة"],
      ["letter_out", "001", "رد على استفسار العقد", "شركة النيل"],
      ["decision_out", "001", "اعتماد ساعات العمل الجديدة", ""],
    ]) {
      const id = newId();
      db.prepare("insert into letters(id,number,kind,subject,body,party,date,created_by,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)")
        .run(id, `${day(0).slice(0, 4)}/${number}`, kind, subject, "نص تجريبي.", party, day(-5), gm, now(), now());
      for (const u of [itHead, hrHead]) db.prepare("insert into letter_recipients(letter_id,user_id) values(?,?)").run(id, u);
    }

    for (const [title, organiser, people, when, status, minutes, recommendations] of [
      ["اجتماع متابعة الخطة الأسبوعي", gm, [itHead, hrHead], day(2) + "T10:00", "scheduled", "", ""],
      ["مراجعة جاهزية الشبكة", itHead, [itMember], day(6) + "T12:30", "scheduled", "", ""],
      ["مراجعة أداء الشهر الماضي", gm, [itHead, hrHead], day(-14) + "T11:00", "held", "استُعرض تقدم التكليفات لكل إدارة.", "متابعة العقود المتأخرة قبل الاجتماع القادم."],
    ]) {
      const id = newId();
      db.prepare("insert into meetings(id,title,at,place,minutes,recommendations,status,organiser_id,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)")
        .run(id, title, when, "قاعة الاجتماعات", minutes, recommendations, status, organiser, now(), now());
      for (const u of people) db.prepare("insert into meeting_attendees(meeting_id,user_id) values(?,?)").run(id, u);
    }

    const year = Number(day(0).slice(0, 4));
    for (const [title, unitId, weight] of [["رفع جاهزية البنية التقنية", it, 2], ["تطوير الكفاءات البشرية", hr, 1]]) {
      const id = newId();
      db.prepare("insert into objectives(id,year,title,unit_id,weight,due_date,created_by,created_at) values(?,?,?,?,?,?,?,?)")
        .run(id, year, title, unitId, weight, `${year}-12-31`, gm, now());
      for (const q of [1, 2, 3, 4]) db.prepare("insert into milestones(id,objective_id,title,quarter,done) values(?,?,?,?,?)").run(newId(), id, "محطة الربع " + q, q, q < 3 ? 1 : 0);
      for (const t of tasks.filter((x) => x.unitId === unitId)) db.prepare("insert into objective_tasks values(?,?)").run(id, t.id);
    }
    return password;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const password = seed(openDb());
    console.log(password
      ? `\n  Sample data added. Sign in with any of:\n    gm@demo.test    (general manager)\n    head.it@demo.test  (department head)\n    member.it@demo.test  (member)\n    head.hr@demo.test  (department head)\n  password for all: ${password}\n  (shown once)\n`
      : "Nothing added: there is already data here.");
  } catch (e) {
    console.log("Sample data was not added: " + e.message);
  }
}
