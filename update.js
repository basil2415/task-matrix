/**
 * Self-update from the public GitHub repo. Runs before the server (start.bat).
 * Only changed files are downloaded and each is checked against its git hash.
 * Never touches data/ (except a safety copy) or node.exe. Offline = no change.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = "basil2415/task-matrix";
const ROOT_FILES = ["package.json", "update.js", "RUNDOWN.md", "seed.bat"];
const DIRS = ["server", "public", "screenshots"];
const COVERS = [...DIRS, ...ROOT_FILES].join(); // what this updater looks after

// Windows drops trailing dots and spaces (".. " means "..") and reads ":" as a drive or stream
export const managed = (p) =>
  !p.split("/").some((s) => !s || /[. ]$/.test(s) || s.includes(":")) && !p.includes("\\") &&
  (ROOT_FILES.includes(p) || DIRS.includes(p.split("/")[0]));

export const blobHash = (buf) => createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

/** the new tree must import and build an app before it replaces the old one */
function startsUp(dir) {
  const url = (f) => JSON.stringify(pathToFileURL(join(dir, "server", f)).href);
  execFileSync(process.execPath, ["--input-type=module", "-e",
    `const {openDb}=await import(${url("db.js")});const {createApp}=await import(${url("app.js")});createApp(openDb(":memory:"));`],
  { stdio: "pipe", timeout: 30000 });
}

export async function update({ root, fetch: get = fetch, log = console.log, check = startsUp, wait = 2000 }) {
  // weak connections drop single requests, so each one gets three tries
  const request = async (url, read) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await get(url, { headers: { "User-Agent": "task-matrix-updater" }, signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error("HTTP " + res.status);
        return await read(res);
      } catch (e) {
        if (attempt === 3) throw e;
        await new Promise((r) => setTimeout(r, wait * attempt));
      }
    }
  };
  const json = (url) => request(url, (res) => res.json());
  const stateFile = join(root, "data", "version.json");
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { sha: "", files: [] };

  const { sha } = await json(`https://api.github.com/repos/${REPO}/commits/main`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("unexpected answer from GitHub");
  // a newer updater may manage more files, so the same commit is compared again
  if (sha === state.sha && state.covers === COVERS) return log("Up to date.");

  const tree = await json(`https://api.github.com/repos/${REPO}/git/trees/${sha}?recursive=1`);
  if (tree.truncated) throw new Error("file list is incomplete");
  const files = tree.tree.filter((e) => e.type === "blob" && managed(e.path));
  const names = files.map((f) => f.path);
  if (!names.includes("server/index.js")) throw new Error("repository does not contain the app");
  const changed = files.filter((f) => !existsSync(join(root, f.path)) || blobHash(readFileSync(join(root, f.path))) !== f.sha);
  const removed = state.files.filter((p) => managed(p) && !names.includes(p));

  const save = () => {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ sha, files: names, covers: COVERS }));
  };
  if (!changed.length && !removed.length) { save(); return log("Up to date."); }

  log(`Updating ${changed.length} file(s)...`);
  const stage = join(root, ".update");
  rmSync(stage, { recursive: true, force: true });
  try {
    for (const p of [...DIRS, ...ROOT_FILES]) if (existsSync(join(root, p))) cpSync(join(root, p), join(stage, p), { recursive: true });
    for (const f of changed) {
      const url = `https://raw.githubusercontent.com/${REPO}/${sha}/${f.path.split("/").map(encodeURIComponent).join("/")}`;
      const body = Buffer.from(await request(url, (res) => res.arrayBuffer()));
      if (blobHash(body) !== f.sha) throw new Error("damaged download: " + f.path);
      mkdirSync(dirname(join(stage, f.path)), { recursive: true });
      writeFileSync(join(stage, f.path), body);
    }
    for (const p of removed) rmSync(join(stage, p), { force: true });
    check(stage);

    // copy of the data before the new code opens it (the app is not running yet)
    const db = join(root, "data", "app.db");
    for (const suffix of ["", "-wal", "-shm"]) {
      const copy = join(root, "data", "before-update.db" + suffix);
      rmSync(copy, { force: true });
      if (existsSync(db + suffix)) cpSync(db + suffix, copy);
    }
    for (const f of changed) {
      mkdirSync(dirname(join(root, f.path)), { recursive: true });
      cpSync(join(stage, f.path), join(root, f.path));
    }
    for (const p of removed) rmSync(join(root, p), { force: true });
    save();
    log("Updated.");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await update({ root: dirname(fileURLToPath(import.meta.url)) })
    .catch((e) => console.log(`No update (${e.message}). Starting the installed version.`));
}
