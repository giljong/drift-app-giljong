import { Body, Controller, Delete, Get, Header, Headers, Inject, Ip, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { Auth, Me, Open, type Caller } from "./auth.js";
import { CONFIG, VERSION, type Config } from "./config.js";
import { Db } from "./db.js";
import { parse, Refused } from "./errors.js";
import { Files } from "./files.js";
import { Oidc } from "./oidc.js";
import { EXTERNAL_SERVICES, PROTOCOL, RUN_STATES, TEAM_STATUSES, type ServerInfo } from "./protocol.js";
import { users } from "./schema.js";
import { Team } from "./team.js";
import { eq } from "drizzle-orm";

const id = z.uuid();
const line = (max: number) => z.string().trim().min(1).max(max);
const long = z.string().max(100_000);
/** Which AI did it for the person, for example "Claude Code". */
const agent = z.string().trim().max(60).nullish();
const device = z.string().trim().max(80).default("");
const password = z.string().min(10, "at least 10 characters").max(200);
const code = z.string().trim().min(10).max(60);
const version = z.number().int().positive();
const short = (max: number) => z.string().max(max);
/** Only addresses a browser opens: another member will click on them. */
const web = z.string().max(2000).regex(/^(https?:\/\/.*)?$/i);
const place = { id: line(200), key: short(300), name: short(300), url: web };
const from = { service: z.enum(EXTERNAL_SERVICES), site: z.string().max(300).regex(/^https?:\/\//i) };
const external = z.object({ uid: line(600), ...from, id: line(200), at: line(400), key: short(200), url: web, project: z.object(place) });
const uuid = (v: string): string => {
  if (!id.safeParse(v).success) throw new Refused("not_found", "No such address.");
  return v;
};

@Controller()
export class HealthController {
  constructor(@Inject(Db) private db: Db) {}
  @Open() @Get("health")
  async health(): Promise<{ ok: true }> {
    if (!(await this.db.ok())) throw new Refused("unavailable", "The server cannot reach its database.");
    return { ok: true };
  }
}

@Controller("api")
export class AccountController {
  constructor(@Inject(Auth) private auth: Auth, @Inject(Oidc) private oidc: Oidc, @Inject(Team) private team: Team, @Inject(Db) private db: Db, @Inject(CONFIG) private config: Config) {}

  @Open() @Get("info")
  info(): ServerInfo {
    return { name: this.config.name, version: VERSION, protocol: PROTOCOL, auth: { password: this.config.passwordLogin, oidc: this.config.oidc ? { label: this.config.oidc.label } : null }, maxFileBytes: this.config.maxFileBytes, features: ["external", "external-mcp"] };
  }
  @Open() @Post("auth/login")
  login(@Body() b: unknown, @Ip() ip: string) {
    const p = parse(z.object({ email: line(200), password: z.string().min(1).max(200), device }), b);
    return this.auth.login(p.email, p.password, p.device, ip);
  }
  @Open() @Post("auth/join")
  join(@Body() b: unknown, @Ip() ip: string) {
    return this.auth.join(parse(z.object({ code, email: z.email().max(200), name: line(80), password, device }), b), ip);
  }
  @Open() @Post("auth/reset")
  reset(@Body() b: unknown, @Ip() ip: string) {
    const p = parse(z.object({ code, password, device }), b);
    return this.auth.reset(p.code, p.password, p.device, ip);
  }
  @Open() @Post("auth/oidc/start")
  start(@Body() b: unknown) {
    return this.oidc.start(parse(z.object({ returnTo: z.string().max(200), state: z.string().min(16).max(200), challenge: z.string().length(43), code: code.optional() }), b));
  }
  @Open() @Get("auth/oidc/callback") @Header("cache-control", "no-store") @Header("referrer-policy", "no-referrer")
  async callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const at = req.originalUrl.indexOf("?");
    res.redirect(302, await this.oidc.arrive(at < 0 ? "" : req.originalUrl.slice(at)));
  }
  @Open() @Post("auth/oidc/finish")
  finish(@Body() b: unknown) {
    const p = parse(z.object({ code: z.string().max(200), verifier: z.string().min(43).max(128), device }), b);
    return this.oidc.finish(p.code, p.verifier, p.device);
  }

  @Post("auth/logout")
  logout(@Me() me: Caller) {
    return this.auth.close(me.userId, me.sessionId);
  }
  @Get("me")
  async me(@Me() me: Caller) {
    return { user: await this.auth.user(me.userId), workspaces: await this.auth.workspacesOf(me.userId) };
  }
  @Patch("me")
  async profile(@Me() me: Caller, @Body() b: unknown) {
    const p = parse(z.object({ name: line(80).optional(), about: z.string().trim().max(300).optional() }), b);
    if (Object.keys(p).length) await this.db.q.update(users).set(p).where(eq(users.id, me.userId));
    return this.auth.user(me.userId);
  }
  @Post("me/password")
  change(@Me() me: Caller, @Body() b: unknown, @Ip() ip: string) {
    const p = parse(z.object({ old: z.string().max(200).default(""), next: password }), b);
    return this.auth.changePassword(me, p.old, p.next, ip);
  }
  @Get("me/sessions")
  sessions(@Me() me: Caller) {
    return this.auth.list(me);
  }
  @Delete("me/sessions/:id")
  end(@Me() me: Caller, @Param("id") s: string) {
    return this.auth.close(me.userId, uuid(s));
  }
  @Post("invites/accept")
  accept(@Me() me: Caller, @Body() b: unknown, @Ip() ip: string) {
    return this.auth.accept(me, parse(z.object({ code }), b).code, ip);
  }
  @Get("notices")
  notices(@Me() me: Caller) {
    return this.team.notices(me);
  }
  @Post("notices/read")
  read(@Me() me: Caller, @Body() b: unknown) {
    return this.team.read(me, parse(z.object({ ids: z.union([z.literal("all"), z.array(id).max(200)]) }), b).ids);
  }
  @Post("workspaces")
  create(@Me() me: Caller, @Body() b: unknown) {
    const p = parse(z.object({ id, name: line(80) }), b);
    return this.team.create(me, p.id, p.name);
  }
}

@Controller("api/workspaces/:w")
export class WorkspaceController {
  constructor(@Inject(Team) private team: Team, @Inject(Files) private files: Files) {}

  @Get("sync")
  sync(@Me() me: Caller, @Param("w") w: string, @Query("since") since?: string) {
    return this.team.sync(me, uuid(w), Math.max(0, Math.floor(Number(since)) || 0));
  }
  @Get("activity")
  history(@Me() me: Caller, @Param("w") w: string, @Query() q: Record<string, string>) {
    return this.team.history(me, uuid(w), parse(z.object({ taskId: id.optional(), userId: id.optional(), before: z.coerce.number().int().positive().optional() }), q));
  }
  @Patch()
  rename(@Me() me: Caller, @Param("w") w: string, @Body() b: unknown) {
    return this.team.rename(me, uuid(w), parse(z.object({ name: line(80) }), b).name);
  }
  @Post("invites")
  invite(@Me() me: Caller, @Param("w") w: string) {
    return this.team.invite(me, uuid(w));
  }
  @Delete("members/:u")
  remove(@Me() me: Caller, @Param("w") w: string, @Param("u") u: string) {
    return this.team.removeMember(me, uuid(w), uuid(u));
  }

  @Post("projects")
  project(@Me() me: Caller, @Param("w") w: string, @Body() b: unknown) {
    return this.team.createProject(me, uuid(w), parse(z.object({ id, name: line(120), about: long.optional() }), b));
  }
  @Patch("projects/:id")
  editProject(@Me() me: Caller, @Param("w") w: string, @Param("id") p: string, @Body() b: unknown) {
    return this.team.editProject(me, uuid(w), uuid(p), parse(z.object({ version, name: line(120).optional(), about: long.optional(), archived: z.boolean().optional(), links: z.array(z.object({ ...from, ...place })).max(20).optional() }), b));
  }

  @Post("tasks")
  task(@Me() me: Caller, @Param("w") w: string, @Body() b: unknown) {
    return this.team.createTask(me, uuid(w), parse(z.object({ id, title: line(200), body: long.optional(), projectId: id.nullish(), assigneeId: id.nullish(), external: external.optional(), agent }), b));
  }
  @Patch("tasks/:id")
  edit(@Me() me: Caller, @Param("w") w: string, @Param("id") t: string, @Body() b: unknown) {
    return this.team.editTask(me, uuid(w), uuid(t), parse(z.object({ version, title: line(200).optional(), body: long.optional(), status: z.enum(TEAM_STATUSES).optional(), assigneeId: id.nullable().optional(), projectId: id.nullable().optional(), agent }), b));
  }
  @Post("tasks/:id/run")
  run(@Me() me: Caller, @Param("w") w: string, @Param("id") t: string, @Body() b: unknown) {
    return this.team.run(me, uuid(w), uuid(t), parse(z.object({ id, agent: line(60), state: z.enum(RUN_STATES), takeOver: z.boolean().optional() }), b));
  }
  @Post("tasks/:id/results")
  result(@Me() me: Caller, @Param("w") w: string, @Param("id") t: string, @Body() b: unknown) {
    return this.team.shareResult(me, uuid(w), uuid(t), parse(z.object({ id, text: long.min(1), fileIds: z.array(id).max(50).optional(), agent }), b));
  }
  @Post("messages")
  say(@Me() me: Caller, @Param("w") w: string, @Body() b: unknown) {
    return this.team.say(me, uuid(w), parse(z.object({ id, taskId: id.nullish(), text: line(20_000), agent }), b));
  }

  @Put("files/:id")
  put(@Me() me: Caller, @Param("w") w: string, @Param("id") f: string, @Headers("x-file-name") name: string | undefined, @Req() req: Request) {
    return this.files.put(me, uuid(w), uuid(f), name, req);
  }
  @Get("files/:id")
  get(@Me() me: Caller, @Param("w") w: string, @Param("id") f: string, @Res() res: Response) {
    return this.files.get(me, uuid(w), uuid(f), res);
  }
}
