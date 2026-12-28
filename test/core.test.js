import test from "node:test";
import assert from "node:assert";
import { openDb } from "../server/db.js";
import { createApp } from "../server/app.js";

test("Origin null is refused with 403 and static traversal is 404", async (t) => {
  const srv = createApp(openDb(":memory:")).listen(0);
  t.after(() => srv.close());
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const res = await fetch(base + "/api/login", { method: "POST", headers: { Origin: "null", "Content-Type": "application/json" }, body: "{}" });
  assert.equal(res.status, 403);
  assert.equal((await fetch(base + "/..%2fserver%2fdb.js")).status, 404);
  assert.equal((await fetch(base + "/")).status, 200);
});
