import test from "node:test";
import assert from "node:assert";
import { openDb } from "../server/db.js";
import { seed } from "../server/seed.js";

test("fills an empty system once", () => {
  const db = openDb(":memory:");
  assert.equal(seed(db, "demo-password"), "demo-password");
  assert.equal(db.prepare("select count(*) n from tasks").get().n, 22);
  assert.equal(seed(db), null);
  assert.equal(db.prepare("select count(*) n from users").get().n, 8);
});
