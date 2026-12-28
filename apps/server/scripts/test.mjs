/**
 * Runs the server's tests against a PostgreSQL that exists for this run only.
 *
 * In this order: TEST_DATABASE_URL; a container of the image the deployment uses, when
 * that image is already here (nothing is downloaded); the PostgreSQL programs on the PATH.
 * Without any of them the tests that need a database are skipped, and that is said: it is not a pass.
 *
 *   --require-db   fail when there is no database (CI)
 *   --probe        only say which database would be used; exit code 3 when there is none
 */
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const own = (flag) => { const i = args.indexOf(flag); if (i >= 0) args.splice(i, 1); return i >= 0; };
const [requireDb, probe] = [own("--require-db"), own("--probe")];
const image = /^\s*image:\s*(postgres:\S+)/m.exec(readFileSync(path.join(root, "deploy/compose.yml"), "utf8"))?.[1];
const works = (cmd, a) => run(cmd, a, { timeout: 5000, windowsHide: true }).then((r) => r.stdout.trim(), () => "");

async function find() {
  if (process.env.TEST_DATABASE_URL) return { kind: "url", label: "TEST_DATABASE_URL" };
  if (image && (await works("docker", ["image", "inspect", "--format", "{{.Id}}", image]))) return { kind: "docker", label: image };
  const version = (await works("initdb", ["--version"])) && (await works("postgres", ["--version"]));
  return version ? { kind: "local", label: version } : null;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** Answers a query, not only a connection: a container opens its port before the database is ready. */
async function ready(url, gone) {
  const { default: pg } = await import("pg");
  for (let n = 0; n < 150 && !gone(); n++) {
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
    c.on("error", () => undefined);
    try { await c.connect(); await c.query("select 1"); return; }
    catch { await new Promise((r) => setTimeout(r, 200)); }
    finally { await c.end().catch(() => undefined); }
  }
  throw new Error("The test database did not start.");
}

async function start(kind) {
  if (kind === "url") return { url: process.env.TEST_DATABASE_URL, stop: async () => undefined };
  const password = randomBytes(12).toString("hex");
  if (kind === "docker") {
    const name = `drift-test-${randomBytes(4).toString("hex")}`;
    const stop = () => run("docker", ["rm", "-f", "-v", name]).then(() => undefined, () => undefined);
    try {
      await run("docker", ["run", "-d", "--rm", "--name", name, "--tmpfs", "/var/lib/postgresql/data", "-e", `POSTGRES_PASSWORD=${password}`, "-p", "127.0.0.1::5432", image]);
      const port = (await run("docker", ["port", name, "5432/tcp"])).stdout.trim().split(":").at(-1);
      const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
      await ready(url, () => false);
      return { url, stop };
    } catch (e) { await stop(); throw e; }
  }
  const dir = mkdtempSync(path.join(tmpdir(), "drift-test-pg-"));
  const env = { ...process.env, LC_ALL: "C" };
  let db;
  let ended = false;
  const stop = async () => {
    if (db && !ended) { const end = new Promise((r) => db.once("exit", r)); db.kill("SIGINT"); await end; }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    writeFileSync(path.join(dir, "pw"), password, { mode: 0o600 });
    await run("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "-A", "scram-sha-256", "--pwfile", path.join(dir, "pw"), "-E", "UTF8", "--no-locale", "--no-sync"], { env });
    const port = await freePort();
    db = spawn("postgres", ["-D", path.join(dir, "data"), "-p", String(port), "-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "fsync=off"], { env, stdio: "ignore", detached: process.platform !== "win32" });
    db.once("error", () => { ended = true; }).once("exit", () => { ended = true; });
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    await ready(url, () => ended);
    return { url, stop };
  } catch (e) { await stop(); throw e; }
}

const found = await find();
if (probe) {
  console.log(found ? found.label : "none");
  process.exit(found ? 0 : 3);
}
if (!found && requireDb) {
  console.error("server tests: no PostgreSQL. Set TEST_DATABASE_URL (see apps/server/README.md).");
  process.exit(1);
}
let child;
// Interrupted: the tests end first, then the database is taken away below.
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child?.kill(s));
const db = found ? await start(found.kind) : null;
try {
  console.log(found ? `server tests: PostgreSQL from ${found.label}` : "server tests: NOT VERIFIED, no PostgreSQL here. Tests that need one are skipped (see apps/server/README.md).");
  const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
  child = spawn(process.execPath, [vitest, "run", ...args], { cwd: root, stdio: "inherit", env: { ...process.env, ...(db ? { TEST_DATABASE_URL: db.url } : {}) } });
  process.exitCode = await new Promise((r) => child.once("exit", (code) => r(code ?? 1)));
} finally {
  await db?.stop();
}
if (!found && !process.exitCode) console.log("server tests: the tests with a database were NOT run. This is not a pass for changes to the server.");
