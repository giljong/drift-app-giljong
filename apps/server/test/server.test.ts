import { createHash, randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAppAddress } from "../src/oidc.js";
import type { TeamTask } from "../src/protocol.js";
import { DATABASE, PASSWORD, provider, uid, world, type World } from "./world.js";

const suite = describe.skipIf(!DATABASE);
type Person = Awaited<ReturnType<World["person"]>>;

suite("collaboration server", () => {
  let w: World, ws: string, other: string, ann: Person, bob: Person, eve: Person;
  beforeAll(async () => {
    w = await world();
    [ws, other] = [await w.workspace("Team"), await w.workspace("Other")];
    [ann, bob, eve] = [await w.person("ann", ws), await w.person("bob", ws), await w.person("eve", other)];
  });
  afterAll(() => w?.close());

  const task = async (p: Person, more: object = {}): Promise<TeamTask> => {
    const r = await p.post(`${p.at}/tasks`, { id: uid(), title: "Button", ...more });
    expect(r.status).toBe(201);
    return r.body;
  };

  describe("work of other services", () => {
    const project = { id: "10", key: "ADMIN", name: "Admin", url: "https://acme.atlassian.net/browse/ADMIN" };
    const issue = (n: string) => ({ uid: `jira:acme.atlassian.net:${n}`, service: "jira", site: "https://acme.atlassian.net", id: n, at: n, key: `ADMIN-${n}`, url: `https://acme.atlassian.net/browse/ADMIN-${n}`, project });
    it("makes one task of an issue, also when two people bring it in at once", async () => {
      expect((await w.call(null, "GET", "/api/info")).body.features).toEqual(["external", "external-mcp"]);
      const [a, b] = await Promise.all([ann, bob].map((p) => task(p, { title: "Login", external: issue("1") })));
      expect(a!.id).toBe(b!.id);
      expect(a!.external).toEqual(issue("1"));
      expect((await bob.sync()).tasks.filter((t) => t.external?.uid === issue("1").uid)).toHaveLength(1);
      // Another workspace knows nothing of it and has its own.
      expect((await task(eve, { external: issue("1") })).id).not.toBe(a!.id);
      expect((await task(ann)).external).toBeNull();
      const slack = { ...issue("3"), service: "slack", uid: "slack:T1:C1:3" };
      expect((await task(ann, { external: slack })).external).toEqual(slack);
    });
    it("keeps which projects belong together, and no address that is not one of the web", async () => {
      const p = (await ann.post(`${ann.at}/projects`, { id: uid(), name: "Shop" })).body;
      expect(p.links).toEqual([]);
      const link = { service: "jira", site: "https://acme.atlassian.net", ...project };
      expect((await bob.patch(`${bob.at}/projects/${p.id}`, { version: p.version, links: [{ ...link, token: "secret" }] })).body.links).toEqual([link]);
      expect((await ann.sync()).projects.find((x) => x.id === p.id)?.links).toEqual([link]);
      expect((await ann.post(`${ann.at}/tasks`, { id: uid(), title: "x", external: { ...issue("2"), url: "javascript:alert(1)" } })).status).toBe(400);
      expect((await eve.patch(`${ann.at}/projects/${p.id}`, { version: 2, links: [] })).status).toBe(404);
    });
  });

  describe("who gets in", () => {
    it("closes every address without a session", async () => {
      const t = await task(ann);
      for (const [m, p] of [["GET", "/api/me"], ["GET", `${ann.at}/sync`], ["POST", `${ann.at}/tasks`], ["PATCH", `${ann.at}/tasks/${t.id}`], ["GET", "/api/notices"], ["POST", "/api/workspaces"], ["GET", `${ann.at}/files/${uid()}`], ["POST", `${ann.at}/invites`]] as const) {
        expect([p, (await w.call(null, m, p, m === "GET" ? undefined : {})).status]).toEqual([p, 401]);
        expect((await w.call("dts_wrong", m, p, m === "GET" ? undefined : {})).status).toBe(401);
      }
      await expect(w.listen("dts_wrong")).rejects.toThrow("signed_out");
      expect((await w.call(null, "GET", "/api/info")).body).toMatchObject({ protocol: 1, auth: { password: true, oidc: null } });
    });

    it("keeps workspaces apart in the API, in files and in live news", async () => {
      const t = await task(ann, { title: "Secret plan" });
      const file = uid();
      await ann.put(`${ann.at}/files/${file}`, Buffer.from("x"), "plan.txt");
      await ann.post(`${ann.at}/tasks/${t.id}/results`, { id: uid(), text: "done", fileIds: [file] });
      const live = await w.listen(eve.token);
      for (const r of [
        await eve.get(`${ann.at}/sync`), await eve.get(`${ann.at}/activity`), await eve.get(`${ann.at}/files/${file}`), await eve.get(`${eve.at}/files/${file}`),
        await eve.post(`${ann.at}/tasks`, { id: uid(), title: "x" }), await eve.patch(`${ann.at}/tasks/${t.id}`, { version: 1, title: "x" }), await eve.patch(`${eve.at}/tasks/${t.id}`, { version: 1, title: "x" }),
        await eve.post(`${eve.at}/tasks/${t.id}/run`, { id: uid(), agent: "Claude Code", state: "working" }), await eve.post(`${eve.at}/messages`, { id: uid(), taskId: t.id, text: "hi" }),
        await eve.post(`${ann.at}/invites`), await eve.del(`${ann.at}/members/${ann.id}`),
      ]) expect([r.status, JSON.stringify(r.body).includes("Secret")]).toEqual([404, false]);
      // An id that is taken elsewhere says nothing about what it belongs to.
      expect((await eve.post(`${eve.at}/tasks`, { id: t.id, title: "x" })).body).toEqual({ error: "bad_request", message: "id: already used" });
      expect((await eve.post(`${eve.at}/tasks`, { id: uid(), title: "x", assigneeId: ann.id })).status).toBe(400);
      await task(ann);
      await new Promise((r) => setTimeout(r, 200));
      expect(live.heard.filter(([e]) => e === "changed")).toEqual([]);
      expect(JSON.stringify(await eve.sync())).not.toContain("ann@");
    });

    it("an invitation works once, and passwords have to match", async () => {
      const code = await w.invite(ws);
      const join = (email: string) => w.call(null, "POST", "/api/auth/join", { code: code.toLowerCase(), email, name: "N", password: PASSWORD });
      const both = await Promise.all([join("n1@example.test"), join("n2@example.test")]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 403]);
      expect((await w.call(null, "POST", "/api/auth/login", { email: "ANN@example.test", password: PASSWORD })).status).toBe(201);
      expect((await w.call(null, "POST", "/api/auth/login", { email: "ann@example.test", password: "wrong password" })).body.error).toBe("bad_login");
      expect((await w.call(null, "POST", "/api/auth/join", { code: "AAAAA-AAAAA", email: "z@example.test", name: "Z", password: "short" })).status).toBe(400);
      let last = 0;
      for (let i = 0; i < 11; i++) last = (await w.call(null, "POST", "/api/auth/login", { email: "nobody@example.test", password: "x" })).status;
      expect(last).toBe(429);
    });

    it("closing an account ends its sessions and sockets at once", async () => {
      const kim = await w.person("kim", ws);
      const t = await task(kim, { title: "By Kim" });
      const live = await w.listen(kim.token);
      await w.auth.setDisabled(kim.id, true);
      await live.until((h) => h.some(([e]) => e === "disconnect"));
      expect(live.heard).toContainEqual(["signed_out", { reason: "disabled" }]);
      expect((await kim.get("/api/me")).status).toBe(401);
      expect((await w.call(null, "POST", "/api/auth/login", { email: "kim@example.test", password: PASSWORD })).body.error).toBe("account_disabled");
      const page = await ann.sync();
      expect(page.members.find((m) => m.id === kim.id)).toMatchObject({ name: "kim", active: false });
      expect(page.tasks.find((x) => x.id === t.id)!.requesterId).toBe(kim.id);
    });

    it("someone taken out of a workspace hears and reads nothing more from it", async () => {
      const lee = await w.person("lee", ws);
      const live = await w.listen(lee.token);
      expect((await ann.del(`${ann.at}/members/${lee.id}`)).status).toBe(200);
      await live.until((h) => h.some(([e]) => e === "me"));
      await new Promise((r) => setTimeout(r, 100));
      const before = live.heard.filter(([e]) => e === "changed").length;
      await task(ann);
      await new Promise((r) => setTimeout(r, 200));
      expect(live.heard.filter(([e]) => e === "changed")).toHaveLength(before);
      expect((await lee.get(`${ann.at}/sync`)).status).toBe(404);
      expect((await lee.get("/api/me")).body.workspaces).toEqual([]);
      expect((await eve.del(`${eve.at}/members/${eve.id}`)).body.error).toBe("last_member");
    });

    it("a session can be ended from another device; a new password ends the others", async () => {
      const again = (await w.call(null, "POST", "/api/auth/login", { email: "bob@example.test", password: PASSWORD, device: "Phone" })).body;
      const list = (await bob.get("/api/me/sessions")).body as Array<{ id: string; device: string; current: boolean }>;
      const phone = list.find((s) => s.device === "Phone")!;
      expect(phone.current).toBe(false);
      await bob.del(`/api/me/sessions/${phone.id}`);
      expect((await w.call(again.token, "GET", "/api/me")).status).toBe(401);
      const { code } = await w.auth.newCode("reset", { userId: eve.id });
      const r = await w.call(null, "POST", "/api/auth/reset", { code, password: "another good one" });
      expect(r.status).toBe(201);
      expect((await eve.get("/api/me")).status).toBe(401);
      eve = { ...eve, ...(await relogin("eve", "another good one")) };
    });
    const relogin = async (name: string, password: string) => {
      const token = (await w.call(null, "POST", "/api/auth/login", { email: `${name}@example.test`, password })).body.token as string;
      return {
        token,
        get: (p: string) => w.call(token, "GET", p), post: (p: string, b: unknown = {}) => w.call(token, "POST", p, b),
        patch: (p: string, b: unknown) => w.call(token, "PATCH", p, b), del: (p: string) => w.call(token, "DELETE", p),
      };
    };
  });

  it("catches up by itself after the database was away", async () => {
    const live = await w.listen(ann.token);
    await w.db.pool.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()").catch(() => undefined);
    await live.until((h) => h.some(([e]) => e === "me"));
    await task(bob);
    await live.until((h) => h.some(([e]) => e === "changed"));
    expect(live.s.connected).toBe(true);
  });

  describe("shared work", () => {
    it("one person's change reaches the other, with who did it", async () => {
      const live = await w.listen(bob.token);
      const since = (await bob.sync()).workspace.seq;
      const t = await task(ann, { assigneeId: bob.id, title: "Reset button" });
      await live.until((h) => h.some(([e, d]) => e === "changed" && d.workspaceId === ws) && h.some(([e]) => e === "notice"));
      const page = await bob.sync(since);
      expect(page.tasks.map((x) => x.title)).toEqual(["Reset button"]);
      expect(page.activity.map((a) => [a.kind, a.actor.userId, a.actor.agent])).toEqual([["task.created", ann.id, null]]);
      const n = (await bob.get("/api/notices")).body[0];
      expect(n).toMatchObject({ kind: "assigned", taskId: t.id, read: false, actor: { userId: ann.id } });
      await bob.post("/api/notices/read", { ids: [n.id] });
      expect((await bob.get("/api/notices")).body[0].read).toBe(true);
      expect((await ann.get("/api/notices")).body.some((x: { taskId: string }) => x.taskId === t.id)).toBe(false);
      expect(live.heard.findLast(([e]) => e === "presence")![1].online).toContain(bob.id);
    });

    it("the same request twice makes one task, one result and one message", async () => {
      const [id, rid, mid] = [uid(), uid(), uid()];
      const both = await Promise.all([1, 2, 3].map(() => ann.post(`${ann.at}/tasks`, { id, title: "Once" })));
      expect(new Set(both.map((r) => r.body.number)).size).toBe(1);
      for (const _ of [1, 2]) {
        await ann.post(`${ann.at}/tasks/${id}/results`, { id: rid, text: "r" });
        await ann.post(`${ann.at}/messages`, { id: mid, taskId: id, text: "m" });
      }
      const page = await ann.sync();
      expect([page.tasks.filter((t) => t.id === id).length, page.results.filter((r) => r.id === rid).length, page.messages.filter((m) => m.id === mid).length]).toEqual([1, 1, 1]);
      expect(page.activity.filter((a) => a.taskId === id).map((a) => a.kind)).toEqual(["task.created", "result.shared", "message"]);
      const numbers = page.tasks.map((t) => t.number);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it("an old copy cannot overwrite a newer one", async () => {
      const t = await task(ann);
      expect((await bob.patch(`${bob.at}/tasks/${t.id}`, { version: 1, status: "review" })).body).toMatchObject({ version: 2, status: "review" });
      const late = await ann.patch(`${ann.at}/tasks/${t.id}`, { version: 1, status: "done" });
      expect([late.status, late.body.error, late.body.current.status]).toEqual([409, "conflict", "review"]);
      // The same change again, because its answer got lost.
      expect((await bob.patch(`${bob.at}/tasks/${t.id}`, { version: 1, status: "review" })).body.version).toBe(2);
      const race = await Promise.all([ann, bob].map((p, i) => p.patch(`${p.at}/tasks/${t.id}`, { version: 2, title: `T${i}` })));
      expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it("one AI at a time works on a task, and is linked to its person", async () => {
      const t = await task(ann);
      const [a, b] = [uid(), uid()];
      const run = (p: Person, id: string, state: string, more: object = {}) => p.post(`${p.at}/tasks/${t.id}/run`, { id, agent: "Claude Code", state, ...more });
      expect((await run(ann, a, "working")).body).toMatchObject({ status: "doing", assigneeId: ann.id, run: { userId: ann.id, agent: "Claude Code", state: "working" } });
      expect((await run(bob, b, "working")).body).toMatchObject({ error: "busy", current: { run: { userId: ann.id } } });
      expect((await run(ann, uid(), "working")).status).toBe(409);
      expect((await run(bob, b, "working", { takeOver: true })).body.run.userId).toBe(bob.id);
      // Ann's AI finishes later; it is no longer the one that has the task.
      expect((await run(ann, a, "done")).status).toBe(409);
      expect((await run(bob, a, "done")).status).toBe(409);
      expect((await run(bob, b, "done")).body.run.state).toBe("done");
      await bob.post(`${bob.at}/tasks/${t.id}/results`, { id: uid(), text: "Made it", agent: "Claude Code" });
      const h = (await ann.get(`${ann.at}/activity?taskId=${t.id}`)).body as Array<{ kind: string; actor: object }>;
      expect(h.find((x) => x.kind === "result.shared")!.actor).toEqual({ userId: bob.id, agent: "Claude Code" });
      expect(h.find((x) => x.kind === "task.created")!.actor).toEqual({ userId: ann.id, agent: null });
    });

    it("files come back byte for byte, under a safe name, and only when shared", async () => {
      const t = await task(ann);
      const [id, bytes] = [uid(), randomBytes(50_000)];
      expect((await ann.put(`${ann.at}/files/${id}`, bytes, "../../보고서:1.docx")).body.name).toBe(".._.._보고서_1.docx");
      expect((await bob.get(`${bob.at}/files/${id}`)).status).toBe(404);
      await ann.post(`${ann.at}/tasks/${t.id}/results`, { id: uid(), text: "file", fileIds: [id] });
      const r = await fetch(`${w.base}${bob.at}/files/${id}`, { headers: { authorization: `Bearer ${bob.token}` } });
      expect(Buffer.from(await r.arrayBuffer()).equals(bytes)).toBe(true);
      expect(r.headers.get("content-disposition")).toContain("attachment");
      const big = await ann.put(`${ann.at}/files/${uid()}`, randomBytes(1024 * 1024 + 1), "big.bin").catch(() => ({ status: 413 }));
      expect(big.status).toBe(413);
      expect(readdirSync(path.join(w.dataDir, "files", ws)).some((f) => f.endsWith(".part"))).toBe(false);
      expect((await bob.post(`${bob.at}/tasks/${t.id}/results`, { id: uid(), text: "x", fileIds: [uid()] })).status).toBe(400);
    });

    it("says what is wrong with a request, and starts over after a restored backup", async () => {
      expect((await ann.post(`${ann.at}/tasks`, { id: uid(), title: "" })).body).toMatchObject({ error: "bad_request", message: expect.stringContaining("title") });
      expect((await ann.get("/api/workspaces/nonsense/sync")).status).toBe(404);
      expect((await w.call(ann.token, "GET", "/api/none")).body.error).toBe("not_found");
      const page = await ann.sync(99_999_999);
      expect(page.reset).toBe(true);
      expect(page.tasks.length).toBeGreaterThan(0);
    });
  });
});

suite("single sign-on", () => {
  let w: World, idp: Awaited<ReturnType<typeof provider>>, ws: string;
  beforeAll(async () => {
    idp = await provider("drift");
    w = await world({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: "drift", OIDC_CLIENT_SECRET: "s", OIDC_ALLOW_HTTP: "true", OIDC_ALLOWED_DOMAINS: "corp.test", OIDC_AUTO_WORKSPACE: "Corp" });
    ws = await w.workspace("Corp");
  });
  afterAll(async () => { await w?.close(); idp?.close(); });

  /** The desktop app, the browser and the provider, one after the other. */
  async function signIn(who: object, code?: string, meddle?: { verifier?: string }) {
    idp.who = who as Record<string, unknown>;
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("hex");
    const s = await w.call(null, "POST", "/api/auth/oidc/start", { returnTo: "http://127.0.0.1:5000/team-login", state, challenge: createHash("sha256").update(verifier).digest("base64url"), ...(code ? { code } : {}) });
    const toServer = (await fetch(s.body.url, { redirect: "manual" })).headers.get("location")!;
    const back = new URL((await fetch(toServer, { redirect: "manual" })).headers.get("location")!);
    expect([back.origin, back.searchParams.get("state")]).toEqual(["http://127.0.0.1:5000", state]);
    if (back.searchParams.get("error")) return { error: back.searchParams.get("error"), toServer };
    const finish = () => w.call(null, "POST", "/api/auth/oidc/finish", { code: back.searchParams.get("code"), verifier: meddle?.verifier ?? verifier, device: "PC" });
    return { ...(await finish()), again: finish, toServer };
  }

  it("makes an account from a confirmed company address, and finds it again", async () => {
    const a = await signIn({ sub: "u1", email: "kim@corp.test", email_verified: true, name: "Kim" });
    expect("status" in a && a.status).toBe(201);
    expect("body" in a && a.body).toMatchObject({ user: { name: "Kim" }, workspaces: [{ id: ws }] });
    const b = await signIn({ sub: "u1", email: "new-address@corp.test", email_verified: true, name: "Kim" });
    expect("body" in b && b.body.user.id).toBe("body" in a && a.body.user.id);
    // Neither code works a second time.
    expect("again" in b && (await b.again!()).body.error).toBe("sso_failed");
    expect((await w.call(null, "GET", b.toServer.slice(w.base.length))).body.error).toBe("sso_failed");
  });

  it("lets nobody in with an unconfirmed or foreign address", async () => {
    expect(await signIn({ sub: "u2", email: "boss@corp.test", email_verified: false })).toMatchObject({ error: "sso_failed" });
    expect(await signIn({ sub: "u3", email: "x@else.test", email_verified: true })).toMatchObject({ error: "bad_invite" });
    const invited = await signIn({ sub: "u3", email: "x@else.test", email_verified: true, name: "X" }, await w.invite(ws));
    expect("body" in invited && invited.body.workspaces).toHaveLength(1);
  });

  it("gives the session only to the app that began", async () => {
    const r = await signIn({ sub: "u1" }, undefined, { verifier: "x".repeat(43) });
    expect("body" in r && r.body.error).toBe("sso_failed");
    for (const bad of ["https://evil.test/team-login", "http://127.0.0.1:5000@evil.test/team-login", "http://localhost:5000/team-login", "http://127.0.0.1:5000/other"]) expect(isAppAddress(bad)).toBe(false);
    expect(isAppAddress("driftworkspace://team-login")).toBe(true);
  });
});
