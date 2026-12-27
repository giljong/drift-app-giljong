import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { Auth, type Caller } from "./auth.js";
import { Db, type Tx } from "./db.js";
import { Refused } from "./errors.js";
import {
  isActiveRun,
  type ActivityKind, type Actor, type ExternalProject, type Member, type MessageInput, type NoticeKind, type ResultInput, type RunInput, type SyncPage,
  type TaskInput, type TaskPatch, type TeamActivity, type TeamFile, type TeamMessage, type TeamNotice, type TeamProject, type TeamResult, type TeamTask, type Workspace,
} from "./protocol.js";
import { activity, files, members, messages, notices, projects, results, tasks, users, workspaces } from "./schema.js";

type TaskRow = typeof tasks.$inferSelect;
const toTask = (t: TaskRow): TeamTask => ({
  id: t.id, number: t.number, projectId: t.projectId, title: t.title, body: t.body, status: t.status, requesterId: t.requesterId, assigneeId: t.assigneeId,
  run: t.run ?? null, external: t.external ?? null, version: t.version, seq: t.seq, createdAt: +t.createdAt, updatedAt: +t.updatedAt,
});
const toProject = (p: typeof projects.$inferSelect): TeamProject => ({ id: p.id, name: p.name, about: p.about, archived: p.archived, links: p.links, version: p.version, seq: p.seq });
const actor = (r: { userId: string; agent: string | null }): Actor => ({ userId: r.userId, agent: r.agent });
const toMessage = (m: typeof messages.$inferSelect): TeamMessage => ({ id: m.id, taskId: m.taskId, actor: actor(m), text: m.text, at: +m.createdAt, seq: m.seq });
const toActivity = (a: typeof activity.$inferSelect): TeamActivity => ({ seq: a.seq, taskId: a.taskId, actor: actor(a), kind: a.kind, data: a.data, at: +a.createdAt });

/** How much history the first load brings; the rest is read per task. */
const FIRST = { activity: 300, messages: 1000, results: 1000 };

/**
 * One change to a workspace. Its row stays locked until the change is stored, so changes happen
 * one after the other and their numbers never show up out of order to a reader.
 */
class Change {
  constructor(readonly tx: Tx, readonly w: string, readonly by: Actor, public seq: number, private db: Db) {}
  async log(kind: ActivityKind, taskId: string | null, data: Record<string, string | null> = {}): Promise<number> {
    this.seq++;
    await this.tx.insert(activity).values({ workspaceId: this.w, seq: this.seq, taskId, userId: this.by.userId, agent: this.by.agent, kind, data });
    return this.seq;
  }
  /** Tells people about it, but never the one who did it. */
  async tell(to: Array<string | null>, kind: NoticeKind, taskId: string | null, text: string): Promise<void> {
    const ids = [...new Set(to)].filter((u): u is string => Boolean(u) && u !== this.by.userId);
    if (!ids.length) return;
    const here = await this.tx.select({ id: members.userId }).from(members).where(and(eq(members.workspaceId, this.w), inArray(members.userId, ids), isNull(members.removedAt)));
    for (const { id } of here) {
      await this.tx.insert(notices).values({ userId: id, workspaceId: this.w, taskId, kind, byUserId: this.by.userId, agent: this.by.agent, text: text.slice(0, 200) });
      await this.db.signal(this.tx, { t: "user", u: id, what: "notice" });
    }
  }
}

@Injectable()
export class Team implements OnModuleInit {
  constructor(@Inject(Db) private db: Db, @Inject(Auth) private auth: Auth) {}
  onModuleInit(): void {
    this.auth.addMember = (tx, w, userId) => this.addMember(tx, w, userId);
  }

  /** Every read and write of a workspace passes here. Someone outside is told that it does not exist. */
  async mustBeIn(userId: string, w: string, tx: Tx | Db["q"] = this.db.q): Promise<void> {
    const [m] = await tx.select({ at: members.joinedAt }).from(members).where(and(eq(members.workspaceId, w), eq(members.userId, userId), isNull(members.removedAt)));
    if (!m) throw new Refused("not_found", "No such workspace.");
  }

  private async inTx<T>(tx: Tx, by: Actor, w: string, fn: (c: Change) => Promise<T>): Promise<T> {
    const [ws] = await tx.select({ seq: workspaces.seq }).from(workspaces).where(eq(workspaces.id, w)).for("update");
    if (!ws) throw new Refused("not_found", "No such workspace.");
    const c = new Change(tx, w, by, ws.seq, this.db);
    const out = await fn(c);
    if (c.seq !== ws.seq) {
      await tx.update(workspaces).set({ seq: c.seq }).where(eq(workspaces.id, w));
      await this.db.signal(tx, { t: "changed", w, seq: c.seq });
    }
    return out;
  }
  private change<T>(caller: Caller, w: string, agent: string | null | undefined, fn: (c: Change) => Promise<T>): Promise<T> {
    return this.db.q.transaction(async (tx) => {
      // Asked inside the change: someone removed a moment ago must not get one last write in.
      return this.inTx(tx, { userId: caller.userId, agent: agent || null }, w, async (c) => {
        await this.mustBeIn(caller.userId, w, tx);
        return fn(c);
      });
    });
  }

  // ── workspaces and people ─────────────────────────────────────────────

  async create(caller: Caller, id: string, name: string): Promise<Workspace[]> {
    await this.db.q.transaction(async (tx) => {
      const made = await tx.insert(workspaces).values({ id, name }).onConflictDoNothing().returning({ id: workspaces.id });
      if (made.length) await this.addMember(tx, id, caller.userId);
    });
    return this.auth.workspacesOf(caller.userId);
  }
  rename(caller: Caller, w: string, name: string): Promise<void> {
    return this.change(caller, w, null, async (c) => {
      await c.tx.update(workspaces).set({ name }).where(eq(workspaces.id, w));
      await c.log("workspace.renamed", null, { name });
    });
  }
  async addMember(tx: Tx, w: string, userId: string): Promise<void> {
    await this.inTx(tx, { userId, agent: null }, w, async (c) => {
      const [was] = await tx.select().from(members).where(and(eq(members.workspaceId, w), eq(members.userId, userId)));
      if (was && !was.removedAt) return;
      await tx.insert(members).values({ workspaceId: w, userId }).onConflictDoUpdate({ target: [members.workspaceId, members.userId], set: { removedAt: null, joinedAt: new Date() } });
      await c.log("member.joined", null);
      await this.db.signal(tx, { t: "user", u: userId, what: "me" });
    });
  }
  removeMember(caller: Caller, w: string, userId: string): Promise<void> {
    return this.change(caller, w, null, async (c) => {
      const all = await c.tx.select({ id: members.userId }).from(members).where(and(eq(members.workspaceId, w), isNull(members.removedAt)));
      if (!all.some((m) => m.id === userId)) return;
      if (all.length === 1) throw new Refused("last_member", "The last member cannot leave.");
      await c.tx.update(members).set({ removedAt: new Date() }).where(and(eq(members.workspaceId, w), eq(members.userId, userId)));
      await c.log("member.removed", null, { userId });
      await this.db.signal(c.tx, { t: "user", u: userId, what: "me" });
    });
  }
  invite(caller: Caller, w: string): Promise<{ code: string; expiresAt: number }> {
    return this.change(caller, w, null, async (c) => {
      const made = await this.auth.newCode("invite", { workspaceId: w, createdBy: caller.userId }, c.tx);
      await c.log("invite.created", null);
      return made;
    });
  }

  // ── reading ───────────────────────────────────────────────────────────

  async sync(caller: Caller, w: string, since: number): Promise<SyncPage> {
    return this.db.q.transaction(
      async (tx) => {
        await this.mustBeIn(caller.userId, w, tx);
        const [ws] = await tx.select({ id: workspaces.id, name: workspaces.name, seq: workspaces.seq }).from(workspaces).where(eq(workspaces.id, w));
        // A number from the future: the database was restored from a backup.
        const reset = since <= 0 || since > ws!.seq;
        const from = reset ? 0 : since;
        const lim = (n: number): number => (reset ? n : 100_000);
        const people = await tx
          .select({ u: users, joinedAt: members.joinedAt, removedAt: members.removedAt })
          .from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, w)).orderBy(asc(members.joinedAt));
        const newer = <T extends typeof projects | typeof tasks | typeof messages | typeof results | typeof activity>(t: T) => and(eq(t.workspaceId, w), gt(t.seq, from));
        const ps = await tx.select().from(projects).where(newer(projects)).orderBy(asc(projects.seq));
        const ts = await tx.select().from(tasks).where(newer(tasks)).orderBy(asc(tasks.seq));
        const ms = await tx.select().from(messages).where(newer(messages)).orderBy(desc(messages.seq)).limit(lim(FIRST.messages));
        const rs = await tx.select().from(results).where(newer(results)).orderBy(desc(results.seq)).limit(lim(FIRST.results));
        const as = await tx.select().from(activity).where(newer(activity)).orderBy(desc(activity.seq)).limit(lim(FIRST.activity));
        return {
          workspace: ws!,
          reset,
          members: people.map((p): Member => ({ id: p.u.id, name: p.u.name, email: p.u.email, about: p.u.about, active: !p.removedAt && !p.u.disabledAt, joinedAt: +p.joinedAt })),
          projects: ps.map(toProject),
          tasks: ts.map(toTask),
          messages: ms.reverse().map(toMessage),
          results: await this.withFiles(tx, rs.reverse()),
          activity: as.reverse().map(toActivity),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  private async withFiles(tx: Tx | Db["q"], rows: Array<typeof results.$inferSelect>): Promise<TeamResult[]> {
    const fs = rows.length ? await tx.select().from(files).where(inArray(files.resultId, rows.map((r) => r.id))).orderBy(asc(files.name)) : [];
    return rows.map((r) => ({
      id: r.id, taskId: r.taskId, actor: actor(r), text: r.text, at: +r.createdAt, seq: r.seq,
      files: fs.filter((f) => f.resultId === r.id).map((f): TeamFile => ({ id: f.id, name: f.name, size: f.size })),
    }));
  }

  async history(caller: Caller, w: string, by: { taskId?: string; userId?: string; before?: number }): Promise<TeamActivity[]> {
    await this.mustBeIn(caller.userId, w);
    const rows = await this.db.q.select().from(activity).where(and(
      eq(activity.workspaceId, w),
      by.taskId ? eq(activity.taskId, by.taskId) : undefined,
      by.userId ? eq(activity.userId, by.userId) : undefined,
      by.before ? sql`${activity.seq} < ${by.before}` : undefined
    )).orderBy(desc(activity.seq)).limit(200);
    return rows.map(toActivity);
  }

  // ── projects ──────────────────────────────────────────────────────────

  createProject(caller: Caller, w: string, p: { id: string; name: string; about?: string }): Promise<TeamProject> {
    return this.change(caller, w, null, async (c) => {
      const old = await this.projectRow(c.tx, w, p.id);
      if (old) return toProject(old);
      const [row] = await c.tx.insert(projects).values({ id: p.id, workspaceId: w, name: p.name, about: p.about ?? "", seq: c.seq + 1 }).onConflictDoNothing().returning();
      if (!row) throw new Refused("bad_request", "id: already used");
      await c.log("project.created", null, { projectId: p.id, name: p.name });
      return toProject(row);
    });
  }
  editProject(caller: Caller, w: string, id: string, p: { version: number; name?: string; about?: string; archived?: boolean; links?: ExternalProject[] }): Promise<TeamProject> {
    return this.change(caller, w, null, async (c) => {
      const old = await this.projectRow(c.tx, w, id);
      if (!old) throw new Refused("not_found", "No such project.");
      if (old.version !== p.version) throw new Refused("conflict", "Someone changed it first.", toProject(old));
      const [row] = await c.tx.update(projects).set({ name: p.name ?? old.name, about: p.about ?? old.about, archived: p.archived ?? old.archived, links: p.links ?? old.links, version: old.version + 1, seq: c.seq + 1 }).where(eq(projects.id, id)).returning();
      await c.log("project.edited", null, { projectId: id, name: row!.name });
      return toProject(row!);
    });
  }
  private async projectRow(tx: Tx, w: string, id: string) {
    return (await tx.select().from(projects).where(and(eq(projects.id, id), eq(projects.workspaceId, w))))[0];
  }

  // ── tasks ─────────────────────────────────────────────────────────────

  private async taskRow(tx: Tx, w: string, id: string): Promise<TaskRow | undefined> {
    return (await tx.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.workspaceId, w))))[0];
  }
  private async mustTask(tx: Tx, w: string, id: string): Promise<TaskRow> {
    const t = await this.taskRow(tx, w, id);
    if (!t) throw new Refused("not_found", "No such task.");
    return t;
  }
  private async refsOk(c: Change, p: { projectId?: string | null; assigneeId?: string | null }): Promise<void> {
    if (p.projectId && !(await this.projectRow(c.tx, c.w, p.projectId))) throw new Refused("bad_request", "projectId: not in this workspace");
    if (p.assigneeId) await this.mustBeIn(p.assigneeId, c.w, c.tx).catch(() => { throw new Refused("bad_request", "assigneeId: not a member"); });
  }

  /** The client makes the id, so a request that is sent twice still makes one task. */
  createTask(caller: Caller, w: string, p: TaskInput): Promise<TeamTask> {
    return this.change(caller, w, p.agent, async (c) => {
      const old = await this.taskRow(c.tx, w, p.id);
      if (old) return toTask(old);
      if (p.external) {
        // Two people who bring in the same issue get one task. The workspace is locked, so one of them is first.
        const [same] = await c.tx.select().from(tasks).where(and(eq(tasks.workspaceId, w), sql`${tasks.external}->>'uid' = ${p.external.uid}`));
        if (same) return toTask(same);
      }
      await this.refsOk(c, p);
      const [n] = await c.tx.update(workspaces).set({ taskCount: sql`${workspaces.taskCount} + 1` }).where(eq(workspaces.id, w)).returning({ n: workspaces.taskCount });
      const [row] = await c.tx.insert(tasks).values({
        id: p.id, workspaceId: w, number: n!.n, projectId: p.projectId ?? null, title: p.title, body: p.body ?? "", requesterId: caller.userId, assigneeId: p.assigneeId ?? null, external: p.external ?? null, seq: c.seq + 1,
      }).onConflictDoNothing().returning();
      if (!row) throw new Refused("bad_request", "id: already used");
      await c.log("task.created", row.id, { title: row.title, assigneeId: row.assigneeId });
      await c.tell([row.assigneeId], "assigned", row.id, row.title);
      return toTask(row);
    });
  }

  editTask(caller: Caller, w: string, id: string, p: TaskPatch): Promise<TeamTask> {
    return this.change(caller, w, p.agent, async (c) => {
      const old = await this.mustTask(c.tx, w, id);
      const next = {
        title: p.title ?? old.title, body: p.body ?? old.body, status: p.status ?? old.status,
        assigneeId: p.assigneeId === undefined ? old.assigneeId : p.assigneeId, projectId: p.projectId === undefined ? old.projectId : p.projectId,
      };
      const keys = (Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== old[k]);
      // Nothing to do, for example a request sent again after its answer got lost.
      if (!keys.length) return toTask(old);
      if (old.version !== p.version) throw new Refused("conflict", "Someone changed it first.", toTask(old));
      await this.refsOk(c, { projectId: keys.includes("projectId") ? next.projectId : null, assigneeId: keys.includes("assigneeId") ? next.assigneeId : null });
      if (keys.includes("status")) {
        await c.log("task.status", id, { from: old.status, to: next.status });
        await c.tell([old.requesterId, next.assigneeId], "status", id, `${old.title}: ${next.status}`);
      }
      if (keys.includes("assigneeId")) {
        await c.log("task.assigned", id, { from: old.assigneeId, to: next.assigneeId });
        await c.tell([next.assigneeId], "assigned", id, next.title);
      }
      if (keys.some((k) => k === "title" || k === "body" || k === "projectId")) await c.log("task.edited", id, { title: next.title });
      const [row] = await c.tx.update(tasks).set({ ...next, version: old.version + 1, seq: c.seq, updatedAt: new Date() }).where(eq(tasks.id, id)).returning();
      return toTask(row!);
    });
  }

  /**
   * A personal AI starts on a task, or its state changes. One run at a time: a second start, by
   * someone else or from the same person's other computer, is refused unless it says "take over".
   */
  run(caller: Caller, w: string, id: string, p: RunInput): Promise<TeamTask> {
    return this.change(caller, w, p.agent, async (c) => {
      const t = await this.mustTask(c.tx, w, id);
      const now = Date.now();
      const same = t.run?.id === p.id && t.run.userId === caller.userId;
      if (same && t.run!.state === p.state) return toTask(t);
      // Late news of a run that somebody took over.
      if (!same && (!isActiveRun(p.state) || (t.run && isActiveRun(t.run.state) && !p.takeOver))) throw new Refused("busy", "Another run has this task.", toTask(t));
      const run = { id: p.id, userId: caller.userId, agent: p.agent, state: p.state, startedAt: same ? t.run!.startedAt : now, updatedAt: now };
      await c.log(same ? "run.state" : "run.started", id, { state: p.state });
      const begins = !same && (t.status === "todo" || t.status === "cancelled");
      if (begins) await c.log("task.status", id, { from: t.status, to: "doing" });
      const mine = !same && !t.assigneeId;
      if (mine) await c.log("task.assigned", id, { from: null, to: caller.userId });
      const [row] = await c.tx.update(tasks).set({
        run, seq: c.seq, updatedAt: new Date(),
        ...(begins || mine ? { version: t.version + 1 } : {}), ...(begins ? { status: "doing" as const } : {}), ...(mine ? { assigneeId: caller.userId } : {}),
      }).where(eq(tasks.id, id)).returning();
      return toTask(row!);
    });
  }

  shareResult(caller: Caller, w: string, taskId: string, p: ResultInput): Promise<TeamResult> {
    return this.change(caller, w, p.agent, async (c) => {
      const t = await this.mustTask(c.tx, w, taskId);
      const [old] = await c.tx.select().from(results).where(and(eq(results.id, p.id), eq(results.workspaceId, w)));
      if (old) return (await this.withFiles(c.tx, [old]))[0]!;
      const ids = [...new Set(p.fileIds ?? [])];
      const [row] = await c.tx.insert(results).values({ id: p.id, workspaceId: w, taskId, userId: caller.userId, agent: p.agent || null, text: p.text, seq: c.seq + 1 }).onConflictDoNothing().returning();
      if (!row) throw new Refused("bad_request", "id: already used");
      if (ids.length) {
        const got = await c.tx.update(files).set({ resultId: row.id }).where(and(inArray(files.id, ids), eq(files.workspaceId, w), eq(files.userId, caller.userId), isNull(files.resultId))).returning({ id: files.id });
        if (got.length !== ids.length) throw new Refused("bad_request", "fileIds: upload them first");
      }
      await c.log("result.shared", taskId, { resultId: row.id });
      await c.tell([t.requesterId, t.assigneeId], "result", taskId, t.title);
      return (await this.withFiles(c.tx, [row]))[0]!;
    });
  }

  say(caller: Caller, w: string, p: MessageInput): Promise<TeamMessage> {
    return this.change(caller, w, p.agent, async (c) => {
      const [old] = await c.tx.select().from(messages).where(and(eq(messages.id, p.id), eq(messages.workspaceId, w)));
      if (old) return toMessage(old);
      const t = p.taskId ? await this.mustTask(c.tx, w, p.taskId) : null;
      const [row] = await c.tx.insert(messages).values({ id: p.id, workspaceId: w, taskId: p.taskId ?? null, userId: caller.userId, agent: p.agent || null, text: p.text, seq: c.seq + 1 }).onConflictDoNothing().returning();
      if (!row) throw new Refused("bad_request", "id: already used");
      await c.log("message", row.taskId, { messageId: row.id });
      if (t) {
        const others = await c.tx.selectDistinct({ id: messages.userId }).from(messages).where(eq(messages.taskId, t.id));
        await c.tell([t.requesterId, t.assigneeId, ...others.map((o) => o.id)], "message", t.id, `${t.title}: ${p.text}`);
      }
      return toMessage(row);
    });
  }

  // ── notices ───────────────────────────────────────────────────────────

  async notices(caller: Caller): Promise<TeamNotice[]> {
    // Left the workspace: its news is no longer theirs to read.
    const rows = await this.db.q
      .select({ n: notices })
      .from(notices)
      .innerJoin(members, and(eq(members.workspaceId, notices.workspaceId), eq(members.userId, notices.userId), isNull(members.removedAt)))
      .where(eq(notices.userId, caller.userId)).orderBy(desc(notices.createdAt)).limit(100);
    return rows.map(({ n }) => ({ id: n.id, workspaceId: n.workspaceId, taskId: n.taskId, kind: n.kind, actor: { userId: n.byUserId, agent: n.agent }, text: n.text, at: +n.createdAt, read: Boolean(n.readAt) }));
  }
  async read(caller: Caller, ids: string[] | "all"): Promise<void> {
    if (ids !== "all" && !ids.length) return;
    await this.db.q.transaction(async (tx) => {
      await tx.update(notices).set({ readAt: new Date() }).where(and(eq(notices.userId, caller.userId), isNull(notices.readAt), ids === "all" ? undefined : inArray(notices.id, ids)));
      // The person's other devices.
      await this.db.signal(tx, { t: "user", u: caller.userId, what: "notice" });
    });
  }
}
