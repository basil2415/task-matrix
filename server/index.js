import { openDb, newId, now } from "./db.js";
import { createApp } from "./app.js";
import { hashPassword, tempPassword } from "./auth.js";

const db = openDb();
if (!db.prepare("select 1 from users").get()) {
  const pw = tempPassword();
  const office = db.prepare("select id from units where kind='office'").get();
  db.prepare("insert into users(id,email,name,role,unit_id,pass_hash,must_change,created_at) values(?,?,?,'gm',?,?,1,?)")
    .run(newId(), "admin@local", "المدير العام", office.id, hashPassword(pw), now());
  console.log(`\n  First run — sign in with:\n    email:    admin@local\n    password: ${pw}\n  (shown once; you will be asked to change it)\n`);
}
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "127.0.0.1";
createApp(db).listen(port, host, () => console.log(`Open http://localhost:${port}`));
