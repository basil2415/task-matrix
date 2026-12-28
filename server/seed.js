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
    const mkt = unit("إدارة التسويق", ops, "department");
    const buy = unit("إدارة المشتريات", ops, "department");
    const hr = unit("إدارة الموارد البشرية", office, "department");
    const fin = unit("الإدارة المالية", office, "department");

    const hash = hashPassword(password);
    const user = (email, name, role, unitId, head) => {
      const id = newId();
      db.prepare("insert into users(id,email,name,role,unit_id,is_head,pass_hash,created_at) values(?,?,?,?,?,?,?,?)")
        .run(id, email, name, role, unitId, head, hash, now());
      return id;
    };
    // placeholder names on purpose: no sample account may look like a real person
    const gm = user("gm@demo.test", "مستخدم أ", "gm", office, 0);
    const itHead = user("head.it@demo.test", "مستخدم ب", "member", it, 1);
    const itMember = user("member.it@demo.test", "مستخدم ج", "member", it, 0);
    const hrHead = user("head.hr@demo.test", "مستخدم د", "member", hr, 1);
    const finHead = user("head.fin@demo.test", "مستخدم هـ", "member", fin, 1);
    const mktHead = user("head.mkt@demo.test", "مستخدم و", "member", mkt, 1);
    const buyHead = user("head.buy@demo.test", "مستخدم ز", "member", buy, 1);
    user("exec@demo.test", "مستخدم ح", "exec", office, 0);

    const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("sv");
    const stamp = (n) => new Date(Date.now() + n * 864e5).toISOString();
    let n = 0;
    const tasks = [];
    const task = (title, unitId, who, priority, status, pct, due, approval = "approved") => {
      const id = newId();
      const asker = approval === "pending" ? who[0] : null;
      const made = stamp(-30 + ++n);
      db.prepare("insert into tasks(id,code,title,unit_id,owner_id,priority,status,pct,due_date,approval,requested_by,created_by,created_at,updated_at,completed_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, "T-DEMO" + String(n).padStart(3, "0"), title, unitId, who[0], priority, status, pct, day(due), approval, asker, asker ?? gm, made, made, status === "done" ? made : null);
      for (const w of who) db.prepare("insert into task_assignees(task_id,user_id,done) values(?,?,?)").run(id, w, status === "done" ? 1 : 0);
      db.prepare("insert into activity(task_id,user_id,action,detail,created_at) values(?,?,?,?,?)").run(id, asker ?? gm, "create", "", made);
      tasks.push({ id, unitId });
      return id;
    };
    const network = task("تحديث شبكة المكتب", it, [itHead, itMember], "urgent", "progress", 50, 3);
    task("إعداد تقرير الربع الرابع", office, [gm], "high", "notstarted", 0, 12);
    task("مراجعة عقود الموظفين", hr, [hrHead], "medium", "progress", 30, -4);
    task("نسخ احتياطي للخوادم", it, [itMember], "high", "done", 100, -1);
    task("خطة تدريب الموظفين الجدد", hr, [hrHead], "low", "notstarted", 0, 20);
    task("شراء أجهزة حاسوب", it, [itMember], "medium", "notstarted", 0, 9, "pending");
    task("إقفال الحسابات الشهرية", fin, [finHead], "urgent", "done", 100, -6);
    const study = task("دراسة جدوى خط الإنتاج الجديد", fin, [finHead], "high", "progress", 65, 8);
    task("حملة إطلاق المنتج", mkt, [mktHead], "high", "progress", 40, -2);
    task("استبيان رضا العملاء", mkt, [mktHead], "low", "done", 100, -3);
    task("تجديد عقود الموردين", buy, [buyHead], "urgent", "notstarted", 0, -5);
    task("جرد المخزن الرئيسي", buy, [buyHead], "medium", "done", 100, -8);
    task("متابعة محضر الاجتماع الإداري", office, [gm], "medium", "done", 100, -2);
    task("تحديث لائحة الصلاحيات", office, [gm, itHead], "high", "progress", 20, 5);
    task("تركيب نظام الأرشفة الإلكترونية", it, [itHead], "high", "progress", 75, 14);
    task("صيانة طابعات الإدارات", it, [itMember], "low", "done", 100, -9);
    task("إعداد الموازنة التقديرية", fin, [finHead], "urgent", "progress", 45, 6);
    task("تحديث سجلات الحضور", hr, [hrHead], "medium", "done", 100, -12);
    task("تصميم مطبوعات المعرض", mkt, [mktHead], "medium", "notstarted", 0, 15);
    task("مقارنة عروض الأسعار", buy, [buyHead], "high", "done", 100, -4);
    task("خطة السلامة المهنية", office, [hrHead], "high", "notstarted", 0, 25);
    task("دليل استخدام النظام للموظفين", it, [itMember], "medium", "progress", 60, 4);
    for (const [who, taskId, body] of [[itMember, network, "تم تغيير الموزعات في الطابق الأول."], [gm, study, "أرفقوا تقدير التكلفة قبل نهاية الأسبوع."]]) {
      db.prepare("insert into comments(id,task_id,user_id,body,created_at) values(?,?,?,?,?)").run(newId(), taskId, who, body, stamp(-1));
    }

    const year = Number(day(0).slice(0, 4));
    const counters = {};
    for (const [kind, subject, party, ago, to] of [
      ["letter_in", "طلب تحديث بيانات الموردين", "وزارة التجارة", 12, [itHead, buyHead]],
      ["letter_in", "دعوة للمشاركة في المعرض الصناعي", "الغرفة الصناعية", 7, [mktHead]],
      ["letter_in", "إشعار بمراجعة التراخيص", "الجهة الرقابية", 2, [finHead, hrHead]],
      ["letter_out", "رد على استفسار العقد", "شركة المورد التجريبي", 9, [buyHead]],
      ["letter_out", "طلب عرض سعر لأجهزة الحاسوب", "مؤسسة التقنية التجريبية", 4, [itHead]],
      ["decision_in", "اعتماد الموازنة السنوية", "مجلس الإدارة", 15, [finHead]],
      ["decision_in", "تشكيل لجنة السلامة المهنية", "مجلس الإدارة", 6, [hrHead]],
      ["decision_out", "اعتماد ساعات العمل الجديدة", "", 5, [itHead, hrHead]],
      ["decision_out", "تكليف منسق للمعرض", "", 3, [mktHead]],
    ]) {
      const id = newId();
      counters[kind] = (counters[kind] ?? 0) + 1;
      db.prepare("insert into letters(id,number,kind,subject,body,party,date,created_by,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)")
        .run(id, `${year}/${String(counters[kind]).padStart(3, "0")}`, kind, subject, "نص تجريبي.", party, day(-ago), gm, stamp(-ago), stamp(-ago));
      for (const u of to) db.prepare("insert into letter_recipients(letter_id,user_id,seen_at) values(?,?,?)").run(id, u, ago > 5 ? stamp(-ago + 1) : null);
    }

    for (const [title, organiser, people, when, status, minutes, recommendations] of [
      ["اجتماع متابعة الخطة الأسبوعي", gm, [itHead, hrHead, finHead], day(2) + "T10:00", "scheduled", "", ""],
      ["مراجعة جاهزية الشبكة", itHead, [itMember], day(6) + "T12:30", "scheduled", "", ""],
      ["مناقشة الموازنة التقديرية", gm, [finHead, buyHead], day(9) + "T09:00", "scheduled", "", ""],
      ["مراجعة أداء الشهر الماضي", gm, [itHead, hrHead, mktHead], day(-14) + "T11:00", "held", "استُعرض تقدم التكليفات لكل إدارة.", "متابعة العقود المتأخرة قبل الاجتماع القادم."],
      ["تنسيق المشاركة في المعرض", gm, [mktHead, buyHead], day(-7) + "T13:00", "held", "وُزعت المهام على الإدارتين.", "اعتماد تصميم المطبوعات."],
    ]) {
      const id = newId();
      db.prepare("insert into meetings(id,title,at,place,minutes,recommendations,status,organiser_id,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)")
        .run(id, title, when, "قاعة الاجتماعات", minutes, recommendations, status, organiser, now(), now());
      for (const u of people) db.prepare("insert into meeting_attendees(meeting_id,user_id) values(?,?)").run(id, u);
    }

    for (const [title, unitId, weight, done] of [["رفع جاهزية البنية التقنية", it, 2, 3], ["تطوير الكفاءات البشرية", hr, 1, 2], ["ضبط الأداء المالي", fin, 2, 3], ["توسيع الحصة السوقية", mkt, 1, 2]]) {
      const id = newId();
      db.prepare("insert into objectives(id,year,title,unit_id,weight,due_date,created_by,created_at) values(?,?,?,?,?,?,?,?)")
        .run(id, year, title, unitId, weight, `${year}-12-31`, gm, now());
      for (const q of [1, 2, 3, 4]) db.prepare("insert into milestones(id,objective_id,title,quarter,done) values(?,?,?,?,?)").run(newId(), id, "محطة الربع " + q, q, q <= done ? 1 : 0);
      for (const t of tasks.filter((x) => x.unitId === unitId)) db.prepare("insert into objective_tasks values(?,?)").run(id, t.id);
    }

    for (const [kind, title, link] of [
      ["approval", "اقتراح تكليف بانتظار اعتمادك: شراء أجهزة حاسوب", "#matrix"],
      ["comment", "تعليق جديد على: دراسة جدوى خط الإنتاج الجديد", "#matrix"],
      ["meeting", "تذكير: اجتماع متابعة الخطة الأسبوعي", "#meetings"],
    ]) db.prepare("insert into notifications(user_id,kind,title,link,created_at) values(?,?,?,?,?)").run(gm, kind, title, link, now());
    return password;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const password = seed(openDb());
    console.log(password
      ? `\n  Sample data added. Sign in with any of:\n    gm@demo.test    (general manager)\n    head.it@demo.test  (department head)\n    member.it@demo.test  (member)\n    head.hr@demo.test  (department head)\n    exec@demo.test     (executive director)\n  password for all: ${password}\n  (shown once)\n`
      : "Nothing added: there is already data here.");
  } catch (e) {
    console.log("Sample data was not added: " + e.message);
  }
}
