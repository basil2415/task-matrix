import test from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { update, managed, blobHash } from "../update.js";

const SHA = "a".repeat(40);
function setup(t, remote, { corrupt } = {}) {
  const root = mkdtempSync(join(tmpdir(), "tm-up-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "server"));
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "server/index.js"), "old");
  writeFileSync(join(root, "data/app.db"), "DATA");
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    const reply = (v) => ({ ok: true, json: async () => v, arrayBuffer: async () => Buffer.from(v) });
    if (url.endsWith("/commits/main")) return reply({ sha: SHA });
    if (url.includes("/git/trees/")) return reply({ tree: Object.entries(remote).map(([path, v]) => ({ type: "blob", path, sha: blobHash(Buffer.from(v)) })) });
    const path = url.split(SHA + "/")[1];
    return reply(corrupt ? "junk" : remote[path]);
  };
  return { root, fetch, asked, log: () => {}, check: () => {}, wait: 0 };
}
const read = (root, p) => readFileSync(join(root, p), "utf8");

test("only app files are managed", () => {
  for (const p of ["server/a.js", "public/js/x.js", "update.js", "screenshots/01.png", "seed.bat"]) assert.ok(managed(p), p);
  for (const p of ["data/app.db", "node.exe", "start.bat", "server/../node.exe", "test/a.js", "server\\a.js"]) assert.ok(!managed(p), p);
});

test("downloads changes, keeps data, then does nothing", async (t) => {
  const o = setup(t, { "server/index.js": "new", "public/a.css": "x", "data/app.db": "EVIL" });
  await update(o);
  assert.equal(read(o.root, "server/index.js"), "new");
  assert.equal(read(o.root, "public/a.css"), "x");
  assert.equal(read(o.root, "data/app.db"), "DATA");
  assert.equal(read(o.root, "data/before-update.db"), "DATA");
  const n = o.asked.length;
  await update(o);
  assert.equal(o.asked.length, n + 1);
});

test("a damaged download or a version that cannot start changes nothing", async (t) => {
  for (const bad of [{ corrupt: true }, {}]) {
    const o = setup(t, { "server/index.js": "new" }, bad);
    if (!bad.corrupt) o.check = () => { throw new Error("broken"); };
    await assert.rejects(update(o));
    assert.equal(read(o.root, "server/index.js"), "old");
    assert.ok(!existsSync(join(o.root, ".update")));
    assert.ok(!existsSync(join(o.root, "data/version.json")));
  }
});

test("a dropped request is retried", async (t) => {
  const o = setup(t, { "server/index.js": "new" });
  const real = o.fetch;
  let drops = 2;
  o.fetch = async (url) => { if (url.includes("raw.") && drops-- > 0) throw new Error("fetch failed"); return real(url); };
  await update(o);
  assert.equal(read(o.root, "server/index.js"), "new");
});

test("a newly managed folder arrives even without a new commit", async (t) => {
  const o = setup(t, { "server/index.js": "new", "screenshots/a.png": "png" });
  writeFileSync(join(o.root, "server/index.js"), "new");
  writeFileSync(join(o.root, "data/version.json"), JSON.stringify({ sha: SHA, files: ["server/index.js"] }));
  await update(o);
  assert.equal(read(o.root, "screenshots/a.png"), "png");
});
