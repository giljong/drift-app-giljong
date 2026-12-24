import { Inject, Injectable, SetMetadata, createParamDecorator, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Request } from "express";
import { CONFIG, type Config } from "./config.js";
import { Db, type Tx } from "./db.js";
import { Refused } from "./errors.js";
import type { LoginResult, SessionInfo, User, Workspace } from "./protocol.js";
import { codes, members, sessions, users, workspaces } from "./schema.js";
import { checkPassword, codeHash, hashPassword, newCode, newToken, sha256 } from "./secrets.js";

export type Caller = { userId: string; sessionId: string };
type UserRow = typeof users.$inferSelect;
export const toUser = (u: UserRow): User => ({ id: u.id, name: u.name, email: u.email, about: u.about });

const DAY = 86_400_000;
const TRIES = 10;
const TRY_WINDOW = 15 * 60_000;

@Injectable()
export class Auth {
  private tries = new Map<string, { n: number; until: number }>();
  constructor(@Inject(Db) private db: Db, @Inject(CONFIG) private config: Config) {}

  // ── sessions ──────────────────────────────────────────────────────────

  /** Who a token belongs to, or null. Asked for every request and every socket. */
  async caller(token: string | undefined): Promise<Caller | null> {
    if (!token || token.length > 200) return null;
    const [row] = await this.db.q
      .select({ id: sessions.id, userId: sessions.userId, lastUsedAt: sessions.lastUsedAt })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), isNull(users.disabledAt)));
    if (!row) return null;
    if (Date.now() - row.lastUsedAt.getTime() > 5 * 60_000) {
      await this.db.q.update(sessions).set({ lastUsedAt: new Date(), expiresAt: this.expiry() }).where(eq(sessions.id, row.id));
    }
    return { userId: row.userId, sessionId: row.id };
  }

  private expiry = (): Date => new Date(Date.now() + this.config.sessionDays * DAY);

  async open(userId: string, device: string): Promise<LoginResult> {
    const [u] = await this.db.q.select().from(users).where(eq(users.id, userId));
    if (!u) throw new Refused("bad_login", "No such account.");
    if (u.disabledAt) throw new Refused("account_disabled", "This account was closed.");
    const token = newToken("dts");
    const expiresAt = this.expiry();
    await this.db.q.insert(sessions).values({ userId, tokenHash: sha256(token), device: device || "Drift", expiresAt });
    return { token, expiresAt: expiresAt.getTime(), user: toUser(u), workspaces: await this.workspacesOf(userId) };
  }

  async list(c: Caller): Promise<SessionInfo[]> {
    const rows = await this.db.q.select().from(sessions).where(and(eq(sessions.userId, c.userId), gt(sessions.expiresAt, new Date()))).orderBy(sessions.createdAt);
    return rows.map((s) => ({ id: s.id, device: s.device, createdAt: +s.createdAt, lastUsedAt: +s.lastUsedAt, expiresAt: +s.expiresAt, current: s.id === c.sessionId }));
  }

  async close(userId: string, sessionId: string): Promise<void> {
    await this.db.q.transaction(async (tx) => {
      const gone = await tx.delete(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId))).returning({ id: sessions.id });
      if (gone.length) await this.db.signal(tx, { t: "session", s: sessionId });
    });
  }

  async workspacesOf(userId: string): Promise<Workspace[]> {
    return this.db.q
      .select({ id: workspaces.id, name: workspaces.name, seq: workspaces.seq })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(and(eq(members.userId, userId), isNull(members.removedAt)))
      .orderBy(workspaces.name);
  }

  async user(id: string): Promise<User> {
    const [u] = await this.db.q.select().from(users).where(eq(users.id, id));
    if (!u) throw new Refused("signed_out", "Sign in again.");
    return toUser(u);
  }

  // ── passwords ─────────────────────────────────────────────────────────

  /** Slows down guessing. Counted per address and account, in this process. */
  private limit(key: string): () => void {
    const now = Date.now();
    if (this.tries.size > 10_000) for (const [k, t] of this.tries) if (t.until < now) this.tries.delete(k);
    const t = this.tries.get(key);
    if (t && t.until > now && t.n >= TRIES) throw new Refused("too_many_tries", "Too many tries. Wait 15 minutes.");
    this.tries.set(key, t && t.until > now ? { ...t, n: t.n + 1 } : { n: 1, until: now + TRY_WINDOW });
    return () => this.tries.delete(key);
  }
  private passwordsOn(): void {
    if (!this.config.passwordLogin) throw new Refused("bad_login", "This server only allows single sign-on.");
  }

  async login(email: string, password: string, device: string, ip: string): Promise<LoginResult> {
    this.passwordsOn();
    const clear = this.limit(`login|${ip}|${email.toLowerCase()}`);
    const u = await this.byEmail(this.db.q, email);
    if (!(await checkPassword(password, u?.passwordHash)) || !u) throw new Refused("bad_login", "Wrong e-mail or password.");
    clear();
    return this.open(u.id, device);
  }

  async byEmail(db: Tx | Db["q"], email: string): Promise<UserRow | undefined> {
    return (await db.select().from(users).where(eq(sql`lower(${users.email})`, email.trim().toLowerCase())))[0];
  }

  /** New account with an invitation. */
  async join(p: { code: string; email: string; name: string; password: string; device: string }, ip: string): Promise<LoginResult> {
    this.passwordsOn();
    const clear = this.limit(`code|${ip}`);
    const passwordHash = await hashPassword(p.password);
    const id = await this.db.q.transaction(async (tx) => {
      const workspaceId = await this.useInvite(tx, codeHash(p.code));
      if (await this.byEmail(tx, p.email)) throw new Refused("email_taken", "This address has an account. Sign in, then enter the invitation.");
      const [u] = await tx.insert(users).values({ email: p.email.trim(), name: p.name, passwordHash }).returning({ id: users.id });
      await this.addMember(tx, workspaceId, u!.id);
      return u!.id;
    });
    clear();
    return this.open(id, p.device);
  }

  async accept(c: Caller, code: string, ip: string): Promise<Workspace[]> {
    const clear = this.limit(`code|${ip}`);
    await this.db.q.transaction(async (tx) => this.addMember(tx, await this.useInvite(tx, codeHash(code)), c.userId));
    clear();
    return this.workspacesOf(c.userId);
  }

  /** Marks the code as used; two people with the same code cannot both get in. */
  async useInvite(tx: Tx, hash: string): Promise<string> {
    const [row] = await tx
      .update(codes)
      .set({ usedAt: new Date() })
      .where(and(eq(codes.hash, hash), eq(codes.kind, "invite"), isNull(codes.usedAt), gt(codes.expiresAt, new Date())))
      .returning({ workspaceId: codes.workspaceId });
    if (!row?.workspaceId) throw new Refused("bad_invite", "The invitation is wrong, used or too old.");
    return row.workspaceId;
  }

  /** Set by the Team service, which writes the history. */
  addMember: (tx: Tx, workspaceId: string, userId: string) => Promise<void> = async () => {
    throw new Error("not ready");
  };

  async newCode(kind: "invite" | "reset", for_: { workspaceId?: string; userId?: string; createdBy?: string }, tx: Tx | Db["q"] = this.db.q): Promise<{ code: string; expiresAt: number }> {
    const code = newCode();
    const expiresAt = new Date(Date.now() + (kind === "invite" ? this.config.inviteDays * DAY : DAY));
    await tx.insert(codes).values({ hash: codeHash(code), kind, expiresAt, ...for_ });
    return { code, expiresAt: expiresAt.getTime() };
  }

  async reset(code: string, password: string, device: string, ip: string): Promise<LoginResult> {
    this.passwordsOn();
    const clear = this.limit(`code|${ip}`);
    const passwordHash = await hashPassword(password);
    const userId = await this.db.q.transaction(async (tx) => {
      const [row] = await tx
        .update(codes)
        .set({ usedAt: new Date() })
        .where(and(eq(codes.hash, codeHash(code)), eq(codes.kind, "reset"), isNull(codes.usedAt), gt(codes.expiresAt, new Date())))
        .returning({ userId: codes.userId });
      if (!row?.userId) throw new Refused("bad_invite", "The code is wrong, used or too old.");
      await tx.update(users).set({ passwordHash }).where(eq(users.id, row.userId));
      await this.endAll(tx, row.userId);
      return row.userId;
    });
    clear();
    return this.open(userId, device);
  }

  async changePassword(c: Caller, old: string, next: string, ip: string): Promise<void> {
    this.passwordsOn();
    const clear = this.limit(`login|${ip}|${c.userId}`);
    const [u] = await this.db.q.select().from(users).where(eq(users.id, c.userId));
    if (u?.passwordHash && !(await checkPassword(old, u.passwordHash))) throw new Refused("bad_login", "The current password is wrong.");
    clear();
    const passwordHash = await hashPassword(next);
    await this.db.q.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, c.userId));
      await this.endAll(tx, c.userId, c.sessionId);
    });
  }

  async endAll(tx: Tx, userId: string, except?: string): Promise<void> {
    const gone = await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), except ? sql`${sessions.id} <> ${except}` : undefined))
      .returning({ id: sessions.id });
    for (const s of gone) await this.db.signal(tx, { t: "session", s: s.id });
  }

  /** Closes or reopens an account. Everything the person did stays. */
  async setDisabled(userId: string, off: boolean): Promise<void> {
    await this.db.q.transaction(async (tx) => {
      await tx.update(users).set({ disabledAt: off ? new Date() : null }).where(eq(users.id, userId));
      if (!off) return;
      await this.db.signal(tx, { t: "user", u: userId, what: "disabled" });
      await this.endAll(tx, userId);
    });
  }
}

// ── guard ───────────────────────────────────────────────────────────────

const OPEN = "drift:open";
/** Reachable without a session. Everything else is closed by default. */
export const Open = () => SetMetadata(OPEN, true);
export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext): Caller => ctx.switchToHttp().getRequest<{ caller: Caller }>().caller);

export const bearer = (h: string | undefined): string | undefined => h?.match(/^Bearer (\S+)$/)?.[1];

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(Reflector) private reflector: Reflector, @Inject(Auth) private auth: Auth) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(OPEN, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request & { caller?: Caller }>();
    const caller = await this.auth.caller(bearer(req.headers.authorization));
    if (!caller) throw new Refused("signed_out", "Sign in again.");
    req.caller = caller;
    return true;
  }
}
