import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fingerprint, makeCertificate } from "../electron/mobile/cert";
import { createLink, instructionRequestId, plainReply, type Link, type LinkDeps } from "../electron/mobile/server";
import { world } from "./helpers/engine-world";
import { createMobileService, optionsOf, shownFiles, type MobileDeps } from "../electron/mobile/service";
import { createView, titleForPhone, decisionView, forPhone } from "../electron/mobile/view";
import { normalizeSettings } from "../src/shared/task-core";
import { isOwnNetwork, isPrivateNet, mayDo, pairingLink } from "../src/shared/mobile";
import { pageOf } from "../src/shared/task-env";
import { decisionsOf, type Decision } from "../src/shared/decisions";
import { bareReason, reasonText } from "../src/renderer/tasks-format";
import { nearPath } from "../src/renderer/tasks-flow";
import type { TasksState, TaskView } from "../electron/tasks/service";

let dir = "";
let link: Link;
let ran: Array<{ cmd: string; args: Record<string, unknown>; device: string }> = [];
let rows = [{ id: "T-1", title: "One" }];
let gate: Promise<void> | null = null;
let clock = 0;
const keys = new Map<string, string>();

function make(over: Partial<LinkDeps> = {}): Link {
  return createLink({
    dir: () => dir,
    secrets: { ready: async () => undefined, has: (n) => keys.has(n), get: (n) => keys.get(n) ?? "", set: async (n, v) => { keys.set(n, v); return true; } },
    hostName: "PC", appVersion: "1", addresses: () => ["127.0.0.1"], changed: () => undefined,
    read: { task: (q) => (q.get("id") === "T-1" ? { id: "T-1" } : { error: "not_found" }) },
    file: (q) => (q.get("ref") === "ok" ? path.join(dir, "cert.pem") : null),
    snapshot: () => ({ rows, rest: { decisions: [] } }),
    preview: () => undefined,
    run: async (cmd, args, from) => {
      if (gate) await gate;
      const files = from.uploads(args.files);
      ran.push({ cmd, args: { ...args, got: files?.map((f) => readFileSync(f.path, "utf8")) }, device: from.device });
      return files ? { ok: true, n: ran.length } : { error: "attachment_missing" };
    },
    now: () => Date.now() + clock,
    ...over,
  });
}

/** A resumed TLS session does not show the certificate again. */
const fresh = new https.Agent({ maxCachedSessions: 0 });
type Res = { status: number; body: Record<string, unknown>; pin: string };
function call(method: string, at: string, opts: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port: link.view().port, path: at, method, rejectUnauthorized: false, agent: fresh, headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers } }, (res) => {
      const pin = fingerprint(new X509Certificate((res.socket as import("node:tls").TLSSocket).getPeerCertificate().raw).toString());
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, body: (s.startsWith("{") ? JSON.parse(s) : {}) as Record<string, unknown>, pin }));
    });
    req.on("error", reject);
    req.end(opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)));
  });
}
function listen(token: string, after = -1, more = ""): Promise<{ events: Array<{ type: string; data: Record<string, unknown> }>; closed: () => boolean; close: () => void }> {
  return new Promise((resolve, reject) => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    let closed = false;
    const req = https.request({ host: "127.0.0.1", port: link.view().port, path: `/events?after=${after}${more}`, rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, (res) => {
      let buf = "";
      res.on("data", (c) => {
        buf += c;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const m = /^event: (\w+)\ndata: (.*)$/s.exec(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (m) events.push({ type: m[1]!, data: JSON.parse(m[2]!) as Record<string, unknown> });
        }
      });
      res.on("error", () => undefined);
      res.on("close", () => { closed = true; });
      resolve({ events, closed: () => closed, close: () => req.destroy() });
    });
    req.on("error", reject);
    req.end();
  });
}
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const codeNow = (): string => new URL(link.view().pairing!.link).searchParams.get("c")!;
const NONCE = "n".repeat(22);
const ID = (n: number): string => `command-id-000000-${n}`;

async function pair(level = "full", name = "Phone A"): Promise<string> {
  link.beginPairing();
  const answer = call("POST", "/pair", { body: { v: 1, code: codeNow(), nonce: NONCE, name } });
  await until(() => link.view().ask !== null);
  link.answer(link.view().ask!.id, level);
  return String((await answer).body.token);
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-link-"));
  // Away from the port of a running Drift.
  writeFileSync(path.join(dir, "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
  ran = [];
  gate = null;
  clock = 0;
  rows = [{ id: "T-1", title: "One" }];
  keys.clear();
  link = make();
  await link.set({ on: true });
  expect(link.view()).toMatchObject({ running: true, problem: "" });
});
afterEach(() => link.dispose());

describe("a key the system does not let us read", () => {
  it("keeps the connection off and the certificate as it is, so that paired phones still know this computer", async () => {
    const before = readFileSync(path.join(dir, "cert.pem"), "utf8");
    const own = keys.get("mobile-key");
    link.dispose();
    link = make({ secrets: { ready: async () => undefined, has: () => true, get: () => "", set: async (n, v) => { keys.set(n, v); return true; } } });
    await link.start();
    expect(link.view()).toMatchObject({ on: true, running: false, problem: "secrets" });
    expect(readFileSync(path.join(dir, "cert.pem"), "utf8")).toBe(before);
    expect(keys.get("mobile-key")).toBe(own);
  });
});

describe("a private network turned on later", () => {
  it("reaches paired phones by itself: they reconnect and are told the new address", async () => {
    const at = ["192.168.0.2"];
    link.dispose();
    link = make({ addresses: () => at, pingMs: 20 });
    await link.start();
    const token = await pair();
    const first = await listen(token);
    await new Promise((r) => setTimeout(r, 80));
    expect(first.closed()).toBe(false);
    at.push("100.64.1.2");
    await until(first.closed);
    const again = await listen(token);
    await until(() => again.events.length > 0);
    expect(again.events[0]).toMatchObject({ type: "hello", data: { addresses: ["192.168.0.2", "100.64.1.2"].map((a) => `${a}:${link.view().port}`) } });
    again.close();
  });

  it("is told apart from other addresses", () => {
    expect(["100.64.0.1", "100.127.255.1", "100.63.0.1", "100.128.0.1", "192.168.0.1", "10.0.0.1"].map(isPrivateNet)).toEqual([true, true, false, false, false, false]);
  });
});

describe("certificate", () => {
  it("is a valid one that signs itself, new for each computer", () => {
    const a = makeCertificate();
    const x = new X509Certificate(a.cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subject).toBe("CN=Drift");
    expect(new Date(x.validTo).getTime()).toBeGreaterThan(Date.now() + 19 * 365 * 86_400_000);
    expect(fingerprint(a.cert)).not.toBe(fingerprint(makeCertificate().cert));
  });

  it("stays the same after a restart, and its key is only in the protected storage", async () => {
    link.beginPairing();
    const pin = new URL(link.view().pairing!.link).searchParams.get("p");
    expect((await call("GET", "/task")).pin).toBe(pin);
    link.dispose();
    link = make();
    await link.start();
    expect((await call("GET", "/task")).pin).toBe(pin);
    expect(keys.get("mobile-key")).toContain("PRIVATE KEY");
    expect(readFileSync(path.join(dir, "cert.pem"), "utf8")).not.toContain("PRIVATE KEY");
  });

  it("stays off without protected storage", async () => {
    link.dispose();
    link = make({ secrets: { ready: async () => undefined, has: () => false, get: () => "", set: async () => false } });
    await link.set({ on: true });
    expect(link.view()).toMatchObject({ running: false, problem: "secrets" });
  });
});

describe("adding a phone", () => {
  it("needs the code and then a yes on the computer, with the same number on both", async () => {
    link.beginPairing();
    const code = codeNow();
    let done = false;
    const answer = call("POST", "/pair", { body: { v: 1, code, nonce: NONCE, name: "My\nphone" } }).then((r) => { done = true; return r; });
    await until(() => link.view().ask !== null);
    expect(link.view().ask).toMatchObject({ name: "My phone", check: expect.stringMatching(/^\d{4}$/) });
    expect(link.view().pairing).toBeNull();
    expect(done).toBe(false);
    link.answer(link.view().ask!.id, "answer");
    const r = await answer;
    expect(r).toMatchObject({ status: 200, body: { level: "answer", name: "PC" } });
    // Only a hash of the token stays here.
    expect(readFileSync(path.join(dir, "link.json"), "utf8")).not.toContain(String(r.body.token).split(".")[1]);
    expect((await call("GET", "/task?id=T-1", { token: String(r.body.token) })).status).toBe(200);
    // The code was for one phone.
    expect((await call("POST", "/pair", { body: { v: 1, code, nonce: NONCE } })).body).toEqual({ error: "expired" });
  });

  it("ends with a no, a wrong code, or too late", async () => {
    link.beginPairing();
    const no = call("POST", "/pair", { body: { v: 1, code: codeNow(), nonce: NONCE } });
    await until(() => link.view().ask !== null);
    link.answer(link.view().ask!.id, null);
    expect(await no).toMatchObject({ status: 403, body: { error: "refused" } });

    link.beginPairing();
    const good = codeNow();
    for (let i = 0; i < 5; i++) expect((await call("POST", "/pair", { body: { v: 1, code: "wrong", nonce: NONCE } })).body).toEqual({ error: "code" });
    expect((await call("POST", "/pair", { body: { v: 1, code: good, nonce: NONCE } })).body).toEqual({ error: "expired" });

    link.beginPairing();
    const late = codeNow();
    clock = 6 * 60_000;
    expect(link.view().pairing).toBeNull();
    expect((await call("POST", "/pair", { body: { v: 1, code: late, nonce: NONCE } })).body).toEqual({ error: "expired" });
    expect(link.view().devices).toEqual([]);
  });
});

describe("who gets in", () => {
  it("nobody without a token, and guessing is stopped", async () => {
    const token = await pair();
    const [id] = token.split(".");
    expect((await call("GET", "/events")).status).toBe(401);
    expect((await call("POST", "/cmd", { body: { id: ID(1), cmd: "act", args: {} } })).status).toBe(401);
    for (let i = 0; i < 8; i++) await call("GET", "/task", { token: `${id}.${"x".repeat(43)}` });
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(429);
    clock = 61_000;
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(200);
    expect(ran).toEqual([]);
  });

  it("no web page", async () => {
    const token = await pair();
    await expect(call("GET", "/task?id=T-1", { token, headers: { origin: "https://evil.example" } })).rejects.toThrow();
  });

  it("only own networks", () => {
    for (const a of ["192.168.0.3", "10.1.2.3", "172.20.1.1", "100.101.2.3", "127.0.0.1", "::ffff:192.168.0.3", "fd7a:115c::1", "fe80::1"]) expect(isOwnNetwork(a), a).toBe(true);
    for (const a of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "", "evil"]) expect(isOwnNetwork(a), a).toBe(false);
  });

  it("not after it was removed, and an open connection ends at once", async () => {
    const token = await pair();
    const other = await pair("full", "Phone B");
    const s = await listen(token);
    await until(() => s.events.length > 0);
    expect(link.view().devices.map((d) => d.online)).toEqual([true, false]);
    link.remove(link.view().devices[0]!.id);
    await until(s.closed);
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(401);
    expect((await call("POST", "/cmd", { token, body: { id: ID(1), cmd: "pause", args: { id: "T-1" } } })).status).toBe(401);
    expect((await call("GET", "/task?id=T-1", { token: other })).status).toBe(200);
    expect(ran).toEqual([]);
  });
});

describe("a phone out of reach", () => {
  it("is not shown as connected although nobody closed the connection, and is again once it answers", async () => {
    link.dispose();
    const told: Array<boolean | undefined> = [];
    link = make({ pingMs: 40, changed: () => told.push(link.view().devices[0]?.online) });
    await link.set({ on: true });
    const token = await pair();
    const s = await listen(token, -1, "&here=1");
    const online = (): boolean => link.view().devices[0]!.online;
    expect(online()).toBe(true);
    await until(() => !online());
    // The screen is told, too, without anybody asking.
    await until(() => told.at(-1) === false);
    expect(s.closed()).toBe(false);
    expect((await call("GET", "/here", { token })).status).toBe(200);
    expect(online()).toBe(true);
    // What happens meanwhile still reaches it over the same connection.
    link.alert({ kind: "done", taskId: "T-1", title: "x", text: "", folder: "" });
    await until(() => s.events.some((e) => e.type === "alert"));
    s.close();
  });
  it("is believed when it is an earlier app, which does not answer pings", async () => {
    link.dispose();
    link = make({ pingMs: 20 });
    await link.set({ on: true });
    const token = await pair();
    const s = await listen(token);
    await new Promise((r) => setTimeout(r, 150));
    expect(link.view().devices[0]!.online).toBe(true);
    expect((await call("GET", "/here")).status).toBe(401);
    s.close();
  });
});

describe("commands", () => {
  it("follow the level given on the computer", async () => {
    expect([mayDo("view", "decide"), mayDo("answer", "decide"), mayDo("answer", "create"), mayDo("full", "create")]).toEqual([false, true, false, true]);
    const token = await pair("view");
    expect((await call("POST", "/cmd", { token, body: { id: ID(1), cmd: "decide", args: {} } })).status).toBe(403);
    link.setLevel(link.view().devices[0]!.id, "answer");
    expect((await call("POST", "/cmd", { token, body: { id: ID(2), cmd: "decide", args: { id: "d" } } })).body).toMatchObject({ ok: true });
    expect((await call("POST", "/cmd", { token, body: { id: ID(3), cmd: "create", args: {} } })).status).toBe(403);
    expect((await call("POST", "/upload?name=a.txt", { token, raw: "x" })).status).toBe(403);
    for (const cmd of ["toString", "settings", "__proto__", ""]) expect((await call("POST", "/cmd", { token, body: { id: ID(4), cmd, args: {} } })).status).toBe(400);
    expect(ran.map((r) => [r.cmd, r.device])).toEqual([["decide", "Phone A"]]);
  });

  it("run once, however often they arrive, also after a restart", async () => {
    const token = await pair();
    let open = (): void => undefined;
    gate = new Promise((r) => { open = r; });
    const body = { id: ID(1), cmd: "act", args: { id: "T-1", action: "retry" } };
    const twice = [call("POST", "/cmd", { token, body }), call("POST", "/cmd", { token, body })];
    await new Promise((r) => setTimeout(r, 80));
    open();
    const [a, b] = await Promise.all(twice);
    expect(a!.body).toEqual({ ok: true, n: 1 });
    expect(b!.body).toEqual(a!.body);
    link.dispose();
    link = make();
    await link.start();
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, n: 1 });
    expect(ran).toHaveLength(1);
    // Cut off in the middle: not run again, and said so.
    link.dispose();
    const saved = JSON.parse(readFileSync(path.join(dir, "link.json"), "utf8")) as { done: Record<string, { result: unknown }> };
    Object.values(saved.done)[0]!.result = null;
    writeFileSync(path.join(dir, "link.json"), JSON.stringify(saved));
    link = make();
    await link.start();
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ error: "unknown_result" });
    expect(ran).toHaveLength(1);
  });

  it("answers a slow one as still under way, and keeps what came of it", async () => {
    let end!: (r: { error: string }) => void;
    link.dispose();
    link = make({ run: async () => ({ ok: true, pending: true, later: new Promise((r) => { end = r; }) }) as never });
    await link.start();
    const token = await pair("full");
    const body = { id: ID(77), cmd: "act", args: { id: "T-1", action: "server-start" } };
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, pending: true });
    // The phone asks again meanwhile, and Drift is closed meanwhile: neither calls it done.
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, pending: true });
    await new Promise((r) => setTimeout(r, 300));
    expect(Object.values((JSON.parse(readFileSync(path.join(dir, "link.json"), "utf8")) as { done: Record<string, { result: unknown }> }).done)).toMatchObject([{ result: null }]);
    end({ error: "port_timeout" });
    await new Promise((r) => setTimeout(r, 20));
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ error: "port_timeout" });
    expect(link.view().log.filter((l) => l.what === "server-start").map((l) => l.ok)).toEqual([false]);
  });

  it("sends no words of an error, also not of one an earlier version kept", async () => {
    expect(plainReply({ error: "ssh me@box.example:/srv/x failed", say: "x" } as never)).toEqual({ error: "failed" });
    for (const error of ["no_folder", "dirty:3", "place:unreachable", "env:windows_value|TOKEN"]) expect(plainReply({ error } as never)).toEqual({ error });
    link.dispose();
    link = make({ run: async () => { throw new Error("ENOENT /Users/me/secret folder/x"); } });
    await link.start();
    const token = await pair("full");
    expect((await call("POST", "/cmd", { token, body: { id: ID(78), cmd: "act", args: {} } })).body).toEqual({ error: "failed" });
  });

  it("use only files the same phone sent", async () => {
    const token = await pair();
    const other = await pair("full", "Phone B");
    const up = await call("POST", `/upload?name=${encodeURIComponent("..\\..\\메모.txt")}`, { token, raw: "hello" });
    expect(up.body.name).not.toMatch(/[\\/]|^\./);
    const files = [up.body.id];
    expect((await call("POST", "/cmd", { token: other, body: { id: ID(1), cmd: "create", args: { files } } })).body).toEqual({ error: "attachment_missing" });
    expect((await call("POST", "/cmd", { token, body: { id: ID(2), cmd: "create", args: { files: ["../../link.json"] } } })).body).toEqual({ error: "attachment_missing" });
    expect((await call("POST", "/cmd", { token, body: { id: ID(3), cmd: "create", args: { files } } })).body).toMatchObject({ ok: true });
    expect(ran.at(-1)!.args.got).toEqual(["hello"]);
  });
});

describe("what a phone sees", () => {
  it("starts with everything, then only what changed", async () => {
    const token = await pair();
    rows = [{ id: "T-1", title: "One" }, { id: "T-2", title: "Two" }];
    const s = await listen(token);
    await until(() => s.events.length === 2);
    expect(s.events[0]).toMatchObject({ type: "hello", data: { name: "PC", level: "full" } });
    expect(s.events[1]!.data).toEqual({ rows, decisions: [] });
    rows = [{ id: "T-2", title: "Two!" }];
    link.push();
    await until(() => s.events.length === 3);
    expect(s.events[2]!.data).toEqual({ rows: [{ id: "T-2", title: "Two!" }], gone: ["T-1"] });
    link.push();
    await new Promise((r) => setTimeout(r, 400));
    expect(s.events).toHaveLength(3);
    s.close();
  });

  it("gets the news it missed once it is back, and no old news at first", async () => {
    const token = await pair();
    const alert = { kind: "done" as const, taskId: "T-1", title: "One", text: "done", folder: "/p" };
    link.alert(alert);
    const first = await listen(token);
    await until(() => first.events.length === 2);
    expect(first.events[0]!.data.alertN).toBe(1);
    first.close();
    link.alert(alert);
    link.alert(alert);
    const back = await listen(token, 1);
    await until(() => back.events.length === 4);
    expect(back.events.filter((e) => e.type === "alert").map((e) => e.data.n)).toEqual([2, 3]);
    back.close();
  });

  it("files a task shows, no others", async () => {
    const token = await pair();
    expect((await call("GET", "/file?id=T-1&ref=secret", { token })).status).toBe(404);
    expect((await call("GET", "/file?id=T-1&ref=ok", { token })).status).toBe(200);
    const x = { report: { changedFiles: ["src/a.ts"], artifacts: [] }, versions: [{ files: [{ path: "/out/r.docx" }] }], attachments: [{ path: "/in/b.png" }], qa: [{ results: { code: { evidence: ["shot.png"] } } }] } as unknown as TaskView;
    expect([...shownFiles([x])]).toEqual(["src/a.ts", "/out/r.docx", "/in/b.png", "shot.png"]);
    expect(shownFiles([x]).has(".env")).toBe(false);
  });

  it("says why a task stopped in words, not in codes", () => {
    const d = (text: string): Decision => ({ id: "T-1:stuck:blocked:1", kind: "stuck", taskId: "T-1", rootId: "T-1", taskTitle: "One", at: 1, text, reason: "blocked", options: [{ id: "retry" }] });
    expect(decisionView(d("no_report")).line).not.toContain("no_report");
    expect(decisionView(d("no_report")).text).toBe("");
    // Said once: as the line, not again below it.
    expect(decisionView(d("No access to the folder")).line).toBe("No access to the folder");
    expect(decisionView(d("No access to the folder")).text).toBe("");
    expect(decisionView(d("No access to the folder\nAsk the owner")).text).toBe("Ask the owner");
  });

  it("never offers what only the terminal can answer", () => {
    const d: Decision = { id: "T-1:approval:1", kind: "approval", taskId: "T-1", rootId: "T-1", taskTitle: "One", at: 1, text: "", reason: "tool", options: [{ id: "session" }, { id: "allow", tone: "primary" }], terminalOnly: true };
    const v = decisionView(d);
    expect(v.options.map((o) => o.id)).toEqual(["allow"]);
    expect(v.note).not.toBe("");
  });
});

describe("new work and project notes from a phone", () => {
  it("takes known options only, and never how much an AI may do", () => {
    expect(optionsOf({ kind: "document", qa: "always", confirmResult: "true", worktree: "true", permission: "auto", decisions: "auto" })).toEqual({ kind: "document", worktree: true, policy: { qa: "always", confirmResult: true } });
    expect(optionsOf({ kind: "x", qa: "none", worktree: true })).toEqual({ policy: {} });
    expect(optionsOf(null)).toEqual({ policy: {} });
  });

  it("재연결 후 명령 번호가 달라져도 재시작한 엔진은 지시를 한 번만 적용한다", async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const first = world();
    const id = await first.start();
    const key = instructionRequestId("phone", ID(1), ID(40));
    expect(key).toBeTruthy();
    first.e.instruct(id, "원문", false, [], key);
    await first.settle();
    first.e.dispose();
    const next = world({ state: first.w.saved });
    const retry = instructionRequestId("phone", ID(2), ID(40));
    expect(retry).toBe(key);
    expect(next.e.instruct(id, "원문", false, [], retry)).toEqual({ ok: true });
    expect(next.t(id).addenda).toHaveLength(1);
    expect(instructionRequestId("other", ID(2), ID(40))).not.toBe(key);
    expect(instructionRequestId("phone", ID(3), undefined)).toBe("phone:" + ID(3));
    expect(instructionRequestId("phone", ID(4), "x".repeat(65))).toBeUndefined();
    next.e.dispose();
  });

  it("재연결 시 같은 지시 번호를 전달하고 기존 기기의 명령 번호도 지원한다", async () => {
    const token = await pair();
    const send = (n: number, requestId?: string) => call("POST", "/cmd", { token,
      body: { id: ID(n), cmd: "instruct", args: { id: "T-1", text: "원문", requestId } } });
    expect((await send(1, ID(40))).body).toMatchObject({ ok: true });
    link.dispose();
    link = make();
    await link.start();
    expect((await send(1, ID(40))).body).toMatchObject({ ok: true });
    expect(ran).toHaveLength(1);
    await send(2, ID(40));
    await send(3);
    expect(ran[0]!.args.requestId).toContain(ID(40));
    expect(ran[1]!.args.requestId).toBe(ran[0]!.args.requestId);
    expect(ran[2]!.args.requestId).toContain(ID(3));
  });

  it("stays in folders the user opened or a task has run in", async () => {
    const opened = mkdtempSync(path.join(os.tmpdir(), "drift-open-"));
    const notes: Array<{ dir: string; text: string }> = [];
    const began: Array<Record<string, unknown>> = [];
    const ipc = new Map<string, (e: unknown, p?: unknown) => unknown>();
    const state = { tasks: [], settings: normalizeSettings({}), services: {}, agents: { claude: true, codex: true, gemini: false, cursor: false }, signedOut: [], missing: [], hosts: [], accounts: {}, decisions: [], live: {} } as unknown as TasksState;
    link.dispose();
    const service = createMobileService({
      dataDir: () => dir, secrets: { ready: async () => undefined, has: (n: string) => keys.has(n), get: (n: string) => keys.get(n) ?? "", set: async (n: string, v: string) => { keys.set(n, v); return true; } } as never,
      tasks: {
        state: () => state,
        begin: async (input: Record<string, unknown>) => { began.push(input); return { ok: true, id: "T-1" }; },
        memory: { list: (d: string) => notes.filter((n) => n.dir === d).map((n) => ({ id: "n", kind: "rule", text: n.text, at: 1, from: "user" })), add: (d: string, _k: unknown, text: string) => { notes.push({ dir: d, text }); return { ok: true }; }, edit: () => [] },
      } as unknown as MobileDeps["tasks"],
      hostName: "PC", appVersion: "1", locale: () => "en", changed: () => undefined, settings: () => undefined, teamRequest: async () => ({ error: "team_unknown" }), pickFolder: async () => opened,
    });
    service.registerIpc({ handle: (n: string, f: never) => void ipc.set(n, f) } as never);
    const ask = (n: string, p?: unknown): Promise<unknown> => Promise.resolve(ipc.get(n)!(null, p));
    mkdirSync(path.join(dir, "mobile"));
    writeFileSync(path.join(dir, "mobile", "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
    await ask("mobile:set", { on: true });
    link = { view: service.view, dispose: service.dispose, beginPairing: () => void ask("mobile:pair"), answer: (id: string, level: string) => void ask("mobile:answer", { id, level }) } as unknown as Link;
    const token = await pair();
    let n = 0;
    const cmd = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await call("POST", "/cmd", { token, body: { id: ID(++n), cmd: name, args } })).body;
    expect(await cmd("memory", { folder: opened, text: "x", kind: "rule" })).toEqual({ error: "no_folder" });
    expect(await cmd("create", { goal: "g", folder: opened })).toEqual({ error: "no_folder" });
    await ask("mobile:folder", {});
    expect(service.view().folders).toEqual([opened]);
    expect(await cmd("memory", { folder: opened, text: "Use tabs", kind: "rule" })).toMatchObject({ notes: [{ text: "Use tabs", pinned: false }] });
    expect(await cmd("create", { goal: "g", folder: opened, options: { qa: "always", worktree: "true", permission: "auto" } })).toMatchObject({ ok: true });
    // Refused, not cut: its end may say what must not be done.
    expect(await cmd("create", { goal: "x".repeat(20_001), folder: opened })).toMatchObject({ error: "too_long" });
    expect(began).toEqual([{ goal: "g", cwd: opened, policy: { qa: "always" }, worktree: true }]);
    // A notice is on the phone's screen for everybody: no folders and passwords of a part's title in it either.
    const heard = await listen(token);
    const bad = { id: "T1.2", rootId: "T1", projectDir: "/a", status: "failed", title: "/Users/hong/secretco/shop password=hunter2 check" } as unknown as TaskView;
    service.notice(bad, "failed");
    await until(() => heard.events.some((e) => JSON.stringify(e.data).includes("T1.2")));
    expect(JSON.stringify(heard.events)).toContain("…/shop");
    expect(JSON.stringify(heard.events)).not.toMatch(/secretco|hunter2/);
    heard.close();
    await ask("mobile:folder", { remove: opened });
    expect((await call("GET", `/memory?folder=${encodeURIComponent(opened)}`, { token })).body).toEqual({ error: "no_folder" });
  });

  it("shortens folders in a part's title however they are written, and nothing else of it", () => {
    const of = (title: string): string => titleForPhone(title, true);
    expect(of("file:///Users/hong/secretco/shop/a.ts 보기")).toBe("…/a.ts 보기");
    expect(of("폴더 「/Users/hong/secretco/shop」 정리")).toBe("폴더 「…/shop」 정리");
    expect(of("\\\\nas01\\secretco\\shop 정리")).toBe("…\\shop 정리");
    expect(of("/Users/hong/My Work/secretco/shop 정리")).toBe("…/shop 정리");
    expect(of("scp://hong@secretco.host/x 확인")).toBe("… 확인");
    expect(of("C:\\Users\\hong\\secretco\\shop 정리")).toBe("…/shop 정리");
    for (const plain of ["주문/결제 화면 정리", "src/cart/coupon.ts 수정", "https://example.com/a/b 확인", "and/or 처리"]) expect(of(plain)).toBe(plain);
    expect(of("/Users/hong/shop 정리하고 src/b.ts 수정")).toBe("…/shop 정리하고 src/b.ts 수정");
    // The user's own title keeps its words, but no password.
    expect(titleForPhone("/Users/hong/shop password=hunter2", false)).toMatch(/^\/Users\/hong\/shop (?!.*hunter2)/);
  });

  it("puts a task whose part waits for the user first and says what it waits for", () => {
    const task = (o: object): TaskView => ({ id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "delegated", session: "idle", sessions: [], dependsOn: [], qa: [], events: [], activeMs: 0, updatedAt: 1, ...o }) as unknown as TaskView;
    const s = { tasks: [task({}), task({ id: "T2", role: "implement", status: "waiting", waitingFor: "question" })], settings: normalizeSettings({}), decisions: [], live: {} } as unknown as TasksState;
    const [row] = createView(() => s).rows(s);
    expect(row).toMatchObject({ id: "T1", stage: "need", status: { tone: "need" }, files: 0, total: 1 });
    expect(row).not.toHaveProperty("qa");
  });

  it("lists every task that has not ended, and some of each project, however many others are done", () => {
    const task = (id: string, dir: string, status: string, updatedAt: number): TaskView => ({ id, rootId: id, role: "lead", title: id, goal: "", projectDir: dir, cwd: dir, profileId: "claude", agent: "claude", status, session: "idle", sessions: [], dependsOn: [], qa: [], events: [], addenda: [], activeMs: 0, updatedAt, ...(status === "done" ? { finishedAt: updatedAt } : {}) }) as unknown as TaskView;
    const s = { tasks: [task("old", "/b", "paused", 1), task("bad", "/b", "failed", 1), ...Array.from({ length: 12 }, (_, i) => task(`b${i}`, "/b", "done", 2 + i)), ...Array.from({ length: 300 }, (_, i) => task(`a${i}`, "/a", "done", 100 + i))], settings: normalizeSettings({}), decisions: [], live: {} } as unknown as TasksState;
    const rows = createView(() => s).rows(s);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(["old", "bad"]));
    expect(rows.filter((r) => r.folder === "/b")).toHaveLength(12);
    expect(rows.filter((r) => r.folder === "/a")).toHaveLength(200);
  });

  it("says on a phone what a passed review leaves open, and that later changes need a new one", () => {
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "done", session: "idle", sessions: [], dependsOn: [], scope: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], activeMs: 0, updatedAt: 1,
      report: { summary: "Done", changedFiles: [], artifacts: [], checks: [], unverified: [] },
      qa: [{ n: 1, kinds: ["func"], carried: [], reason: "always", verdict: "pass", startedAt: 1, verify: { status: "failed", summary: "typecheck: /Users/me/a.ts TOKEN=abc", detail: "ssh me@qa.internal" }, results: { func: { verdict: "pass", summary: "", cases: [], defects: [], unverified: ["Node 22"], evidence: [], at: 1 } } }] } as unknown as TaskView;
    const s = { tasks: [x], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const sections = () => createView(() => s).detail("T1", () => "")!.sections;
    expect(sections().map((k) => k.id).slice(0, 2)).toEqual(["checks", "result"]);
    expect(JSON.stringify(sections()[0])).toMatch(/Failed: typecheck.*1 not verified/);
    const ok = { status: "passed", summary: "typecheck ✓ · …ck --token DEMO_TOKEN_987654 ✓ · test -f /Users/qa/.env ✓" } as const;
    const said = JSON.stringify(createView(() => ({ ...s, tasks: [{ ...x, qa: [{ ...x.qa[0]!, verify: ok }] }] })).detail("T1", () => "")!.sections);
    expect(said).toContain("typecheck");
    expect(said).not.toMatch(/DEMO_TOKEN|Users/);
    for (const name of ["type-check", "tsc"]) expect(JSON.stringify(createView(() => ({ ...s, tasks: [{ ...x, qa: [{ ...x.qa[0]!, verify: { status: "passed", summary: `${name} ✓` } }] }] })).detail("T1", () => "")!.sections)).toContain(name);
    // What the check printed stays on the computer.
    expect(JSON.stringify(createView(() => s).detail("T1", () => ""))).not.toMatch(/Users|abc|qa\.internal/);
    x.qaStale = true;
    expect(sections()[0]!.blocks[0]).toMatchObject({ t: "p", text: expect.stringContaining("does not cover the current files") });
    expect(JSON.stringify(sections()[0])).toContain("Passed, but no longer valid");
  });

  it("tells who should look again, what went between two AIs, and which of two folders it is", () => {
    const base = { rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a/demo/shop", cwd: "/a/demo/shop", profileId: "claude", agent: "claude", status: "done", session: "idle", sessions: [], dependsOn: [], scope: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], outbox: [], doneCriteria: [], activeMs: 0, createdAt: 1, updatedAt: 1, qa: [], report: { at: 5, summary: "Done", changedFiles: [], artifacts: [], checks: [], unverified: [] } };
    const lead = { ...base, id: "T1", qaStale: true, qa: [{ n: 1, kinds: ["func"], carried: [], reason: "always", files: [], verdict: "pass", startedAt: 1, results: { func: { verdict: "pass", summary: "", cases: [], defects: [], unverified: [], evidence: [], at: 1 } } }] };
    const part = (id: string, title: string, dependsOn: string[] = []) => ({ ...base, id, role: "implement", title, goal: "Look at /Users/secret/place", dependsOn, ...(id === "T1.2" ? { createdAt: 9 } : {}) });
    const other = { ...base, id: "T2", rootId: "T2", projectDir: "/b/check/shop", cwd: "/b/check/shop" };
    const s = { tasks: [lead, part("T1.1", "Rules"), part("T1.2", "Page", ["T1.1"]), other], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const v = createView(() => s);
    const d = v.detail("T1", () => "")!;
    expect(d.review).toMatchObject({ act: "Have AI review again", line: expect.stringContaining("another AI can review") });
    const team = JSON.stringify(d.sections.find((k) => k.id === "team"));
    expect(team).toContain("after Rules");
    expect(team).not.toContain("after T1.1");
    const sub = v.detail("T1.2", () => "")!;
    expect(sub.review).toBeNull();
    const moves = sub.sections.find((k) => k.id === "moves")!;
    expect(JSON.stringify(moves)).toContain("Page");
    expect(JSON.stringify(team) + JSON.stringify(moves) + JSON.stringify(d.sections.find((k) => k.id === "collab"))).not.toContain("/Users/secret");
    // Called by the first line it was given, alone and next to others.
    const named = { ...s, tasks: [lead, part("T1.1", "/Users/secret/place0 check"), part("T1.3", "Fix (/Users/secret/place1) now"), part("T1.2", "~/secret/place2", ["T1.1"])].map((x) => ({ ...x, goal: "" })) } as unknown as TasksState;
    for (const tasks of [named.tasks, named.tasks.slice(0, 2)]) for (const id of ["T1", "T1.1"]) {
      const said = JSON.stringify(createView(() => ({ ...named, tasks })).detail(id, () => ""));
      expect(said).not.toContain("secret");
      expect(said).toContain("place0 check");
    }
    // The lead is the page it was opened from: no way in circles.
    expect(JSON.stringify(moves)).not.toContain('"open":"T1"');
    expect(d.sections.some((k) => k.id === "goal")).toBe(false);
    expect(v.projects(s).map((p) => p.name).sort()).toEqual(["shop · check", "shop · demo"]);
  });

  it("sends reasons as words and codes, never folders or names of other computers", () => {
    const secret = ["me@box.example", "/Users/me", "/srv/x"];
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/p/a", cwd: "/p/a", profileId: "claude", agent: "claude", status: "failed", session: "none", sessions: [{ agent: "opencode", place: "opencode acp@ssh:h1", runtime: { kind: "ssh", hostId: "h1" }, startedAt: 1 }], dependsOn: [], scope: [], qa: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1,
      statusReason: "place:unreachable|ssh me@box.example:/srv/x failed", worktree: { path: "/p/wt", branch: "b" },
      events: [{ type: "place:error", at: 1, text: "place:unreachable|me@box.example:/srv/x" }, { type: "status:failed", at: 2, text: "Error: cannot open /Users/me/secret here" }, { type: "folder:kept", at: 3, text: "failed|/Users/me/wt is locked" }] } as unknown as TaskView;
    const d = { id: "d", kind: "stuck", taskId: "T1", rootId: "T1", taskTitle: "One", reason: "failed", at: 1, text: x.statusReason, options: [] } as unknown as Decision;
    const s = { tasks: [x], settings: normalizeSettings({}), decisions: [d], live: {}, agents: {}, signedOut: [], missing: [], hosts: [{ id: "h1", name: "Box" }], accounts: {}, services: {} } as unknown as TasksState;
    const v = createView(() => s);
    const safe = forPhone(s);
    const all = JSON.stringify([v.detail("T1", () => ""), v.rows(safe), v.projects(safe), safe.decisions.map(decisionView)]);
    for (const w of secret) expect(all).not.toContain(w);
    expect(all).toContain("cannot be reached");
    // The place its session ran at, whatever the profile says now.
    expect(all).toContain("SSH · Box");
    // The folder of the failed task can be put away from the phone as well.
    expect(v.detail("T1", () => "")!.actions.map((a) => a.id)).toContain("tidy");
    const f = v.activity(x.id, { steps: [{ kind: "tool", tool: "Bash", text: "cat /p/a/x.txt", at: 5, state: "ok" }], plan: [], source: "log" });
    expect(JSON.stringify(f)).not.toContain("/p/a");
  });

  it("lets nothing through but codes and what people wrote, wherever an error is shown", () => {
    const bad = "cannot reach build-host:22 in /Users/me/My Secret Folder/app";
    const base = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/Users/me/My Secret Folder/app", cwd: "/Users/me/My Secret Folder/app", profileId: "claude", agent: "claude", session: "none", sessions: [], dependsOn: [], scope: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1 };
    const x = { ...base, status: "waiting", waitingFor: "account", statusReason: bad, hold: { kind: "account", text: bad },
      env: { port: 1, server: { phase: "failed", error: bad }, setup: { state: "failed", at: 1, error: bad } },
      events: ["status:waiting", "error:account", "session:error", "session:attention", "env:error"].map((type) => ({ type, at: 1, text: bad })),
      qa: [{ n: 1, kinds: ["func"], carried: [], reason: "code", files: [], results: { func: { verdict: "error", summary: bad, cases: [], defects: [], unverified: [], evidence: [], at: 1 } }, verify: { status: "error", summary: bad, detail: bad }, verdict: "error", startedAt: 1 }] } as unknown as TaskView;
    const gate = { ...x, id: "T2", rootId: "T2", waitingFor: "decision", hold: undefined, statusReason: `gate: ${bad}` } as TaskView;
    const s = (tasks: TaskView[]): TasksState => ({ tasks, settings: normalizeSettings({}), decisions: decisionsOf({ tasks: tasks as never, approvals: [], handoverTo: () => [] }), live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} }) as unknown as TasksState;
    const raw = s([x, gate]);
    expect(raw.decisions.map((d) => d.kind).sort()).toEqual(["account", "qa"]);
    const safe = forPhone(raw);
    const v = createView(() => raw);
    const out = ["T1", "T2"].map((id) => ({ ...v.detail(id, () => "")!, sections: v.detail(id, () => "")!.sections.filter((k) => k.id !== "details") }));
    const flow = v.activity("T1", { steps: [], plan: [], source: "log" });
    const all = JSON.stringify([out, v.rows(safe).map(({ folder: _f, ...r }) => r), safe.decisions.map(decisionView), flow]);
    for (const w of ["build-host", "Secret", "Folder/app"]) expect(all).not.toContain(w);
    expect(all).toContain("The computer shows the details");
    // Questions and reports are said as they were written, also when they look like one of our codes.
    const q = { ...base, status: "waiting", waitingFor: "question", statusReason: "env: which one, prod or dev?", qa: [], events: [{ type: "status:waiting", at: 1, text: "env: which one, prod or dev?" }], questions: [{ id: "q", from: "T1", to: "user", text: "env: which one, prod or dev?", at: 1 }] } as unknown as TaskView;
    expect(createView(() => s([q])).rows(forPhone(s([q])))[0]!.note).toContain("env: which one, prod or dev?");
    expect(reasonText({ ...q, role: "lead" } as never)).toBe("env: which one, prod or dev?");
    expect(["env:windows_value|API_URL", "place:failed Error: x", "place:both_changed|a.js", "worktree: /x", "dependency:T1.2", "verify_failed"].map(bareReason)).toEqual(["env:windows_value|API_URL", "place:failed", "place:both_changed", "worktree_failed", "dependency:T1.2", "verify_failed"]);
  });

  it("takes one word for no code unless it is one, and names no computer", () => {
    expect(["memory_full", "team_account", "buildhost", "env:production", "place:mybox", "attention:https://x", "qa_fail", "no_docker", "unknown_result"].map(bareReason)).toEqual(["memory_full", "team_account", "on_pc", "env:on_pc", "place:on_pc", "attention:prompt", "qa_fail", "no_docker", "unknown_result"]);
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "far", agent: "acp", status: "blocked", session: "idle", sessions: [{ cardId: "c", agent: "acp", profileId: "far", startedAt: 1, remote: true, runtime: { kind: "ssh", hostId: "h" } }], dependsOn: [], scope: [], qa: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1,
      events: [{ type: "status:blocked", at: 1, text: "env:production 값이 필요합니다" }], report: { summary: "env:production 값이 필요합니다", changedFiles: [], artifacts: [], checks: [], unverified: [] }, statusReason: "env:production 값이 필요합니다", outbox: [] } as unknown as TaskView;
    const raw = { tasks: [x], settings: normalizeSettings({ profiles: [{ id: "far", label: "F", agent: "acp", command: "a", runtime: { kind: "ssh", hostId: "h" } }] }), decisions: decisionsOf({ tasks: [x] as never, approvals: [], handoverTo: () => [] }), live: { T1: { at: 1, tool: "Bash", what: "/opt/x/curl https://qa.internal", state: "fail" } }, agents: {}, signedOut: [], missing: [], hosts: [{ id: "h", name: "10.0.0.7", bare: true }], accounts: {}, services: {} } as unknown as TasksState;
    const all = JSON.stringify([createView(() => raw).detail("T1", () => ""), createView(() => raw).rows(forPhone(raw)), forPhone(raw).decisions.map(decisionView)]);
    // What an AI reported is said as it wrote it.
    expect(all).toContain("env:production 값이 필요합니다");
    for (const w of ["10.0.0.7", "qa.internal", "/opt/x"]) expect(all).not.toContain(w);
  });

  it("takes a folder off a path only where the path begins", () => {
    expect(nearPath("cd /p/a && cat /p/a/x.txt '/p/a/y z' /backup/p/a/x", "/p/a")).toBe("cat x.txt 'y z' /backup/p/a/x");
  });

  it("shows the page of a task's own server only while that server runs", () => {
    const t = (phase: string, url = "http://t7.localhost:4231/"): Parameters<typeof pageOf>[0] => ({ id: "T7", preview: "http://t7.localhost:4231/a", env: { port: 4231, server: { phase: phase as "on", url } } });
    expect(pageOf(t("on"))).toBe("http://t7.localhost:4231/a");
    expect(pageOf(t("on", "http://t7.localhost:5000/"))).toBeUndefined();
    for (const p of ["stopped", "failed", "starting"]) expect(pageOf(t(p))).toBeUndefined();
    expect(pageOf({ id: "T7", preview: "http://t7.localhost:4231/" })).toBeUndefined();
    expect(pageOf({ id: "T7", preview: "http://t7.localhost:4231/", previewAuto: false })).toBe("http://t7.localhost:4231/");
    expect(pageOf({ id: "T7", preview: "http://localhost:3000/" })).toBe("http://localhost:3000/");
  });

  it("offers an AI by its own place and program, not by what this computer has", () => {
    const profiles = [
      { id: "far", agent: "opencode", runtime: { kind: "ssh", hostId: "h" } },
      { id: "none", agent: "acp", runtime: { kind: "ssh", hostId: "h" } },
      { id: "old", agent: "claude", runtime: { kind: "ssh", hostId: "h" } },
      { id: "box", agent: "opencode", runtime: { kind: "docker", image: "bad image" } },
    ];
    const s = { tasks: [], settings: normalizeSettings({ profiles }), decisions: [], live: {}, agents: { claude: true, opencode: false }, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const ready = Object.fromEntries(createView(() => s).profiles(s).map((p) => [p.id, p.ready]));
    expect(ready).toMatchObject({ far: true, none: false, old: false, box: false, claude: true });
    // Not turned into work on this computer.
    expect(s.settings.profiles.find((p) => p.id === "old")!.runtime).toEqual({ kind: "ssh", hostId: "h" });
  });

  it("tells a phone the projects, what an AI does, and how a waiting task can start", () => {
    const task = (o: object): TaskView => ({ id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "running", session: "working", sessions: [], dependsOn: [], scope: [], qa: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1, ...o }) as unknown as TaskView;
    const s = {
      tasks: [task({}), task({ id: "T2", rootId: "T2", title: "Two", status: "queued", session: "none", statusReason: "files", heldBy: ["T1"], canSplit: true })],
      settings: normalizeSettings({ projects: { "/a": { name: "Shop" }, "/b": {} } }), decisions: [], live: { T1: { at: 5, tool: "Bash", what: "npm test", state: "run" } }, agents: { claude: true }, signedOut: [], missing: [], hosts: [], accounts: {}, services: {},
    } as unknown as TasksState;
    const v = createView(() => s);
    expect(v.projects(s)).toMatchObject([{ dir: "/a", name: "Shop", working: 1, waiting: 1 }, { dir: "/b", name: "b", working: 0, live: "", last: "" }]);
    expect(v.rows(s).find((r) => r.id === "T1")!.live).toContain("npm test");
    // A call that ends without a new time is news as well.
    const pulse = () => v.rows(s).find((r) => r.id === "T1")!.pulse;
    const before = pulse();
    s.live.T1!.state = "fail";
    expect(pulse()).not.toBe(before);
    s.live.T1!.state = "run";
    const d = v.detail("T2", () => "")!;
    expect(d.wait).toMatchObject({ by: [{ id: "T1" }] });
    expect(d.actions.filter((a) => a.hint).map((a) => a.id)).toEqual(expect.arrayContaining(["worktree", "start"]));
    expect(d.actions.find((a) => a.id === "start")!.confirm).toContain("T1");
    expect(d.actions.find((a) => a.id === "worktree")!.confirm).toBe("");
    const f = v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "npm test --host qa.internal", note: "Ask guest@qa.internal", at: 5, state: "fail", out: "1 failed at /Users/me" }], plan: [], source: "log" });
    expect(f!.items[0]).toMatchObject({ kind: "do", state: "fail", body: expect.stringContaining("computer") });
    // Of what went well: no folders, addresses and passwords, in the line, the list and what a command printed.
    s.live.T1 = { ...s.live.T1!, state: "ok", tool: "Bash", note: undefined, what: "git fetch dev@fake.example:/srv/mock/app", said: "" };
    expect(v.rows(forPhone(s)).find((r) => r.id === "T1")!.live).toContain("git fetch");
    s.tasks.find((k) => k.id === "T1")!.events.push({ at: 6, type: "asked", text: "T2: **password**: FakeValue123" }, { at: 7, type: "delegated", text: "T2" });
    s.tasks.find((k) => k.id === "T2")!.title = "Sign in password: FakeValue123";
    const ok = JSON.stringify([v.rows(forPhone(s)).filter((r) => r.id === "T1").map(({ folder: _f, ...r }) => r), v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "pwd", at: 5, state: "ok", out: "/srv/mock/app\norigin dev@fake.example:/srv/mock/app" }], plan: [], source: "log" })]);
    expect(ok).toContain("password");
    expect(ok).not.toMatch(/srv|fake\.example|FakeValue123/);
    // Why it failed is read on the computer: the words of a call may name others.
    expect(JSON.stringify(f)).not.toMatch(/qa\.internal|Users/);
    expect(f!.steps).toEqual([{ kind: "tool", text: "[Bash] npm" }]);
    expect(v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "curl -I https://qa.internal/x", at: 5, state: "fail" }], plan: [], source: "log" })!.steps).toEqual([{ kind: "tool", text: "[Bash] curl" }]);
    expect(JSON.stringify(v.activity("T1", { steps: [{ kind: "tool", tool: "web_fetch", text: "https://qa.internal/x", at: 5, state: "fail" }], plan: [], source: "log" }))).not.toContain("qa.internal");
  });
});

it("puts everything a phone needs into the QR code", () => {
  const u = new URL(pairingLink({ addresses: ["192.168.0.2:47830", "100.64.1.2:47830"], pin: "p-_", code: "c", name: "내 PC & 1" }));
  expect([u.protocol, u.host, u.searchParams.get("a"), u.searchParams.get("p"), u.searchParams.get("n")]).toEqual(["drift:", "pair", "192.168.0.2:47830,100.64.1.2:47830", "p-_", "내 PC & 1"]);
});
