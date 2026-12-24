import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, gt, isNotNull, lt } from "drizzle-orm";
import { createHash } from "node:crypto";
import * as client from "openid-client";
import { Auth } from "./auth.js";
import { CONFIG, type Config } from "./config.js";
import { Db, type Tx } from "./db.js";
import { Refused } from "./errors.js";
import type { LoginResult } from "./protocol.js";
import { identities, signIns, users, workspaces } from "./schema.js";
import { codeHash, newToken, sha256 } from "./secrets.js";

/**
 * Only the app that began a sign-in may finish it: this computer itself, or the phone app's own
 * address. Anything else would hand the one-time code to whoever wrote the link.
 */
export const isAppAddress = (s: string): boolean => /^http:\/\/127\.0\.0\.1:\d{2,5}\/team-login$/.test(s) || s === "driftworkspace://team-login";

type Claims = { sub: string; email?: string; verified: boolean; name: string };

/** Sign-in through any OpenID Connect provider (Google Workspace, Entra ID, Keycloak, …): code flow with PKCE. */
@Injectable()
export class Oidc {
  private log = new Logger("Oidc");
  private found: Promise<client.Configuration> | null = null;
  constructor(@Inject(Db) private db: Db, @Inject(Auth) private auth: Auth, @Inject(CONFIG) private config: Config) {}

  private get settings() {
    if (!this.config.oidc) throw new Refused("not_found", "Single sign-on is not set up on this server.");
    return this.config.oidc;
  }
  /** Read on first use, and again after a failure: the provider may be down while this server starts. */
  private provider(): Promise<client.Configuration> {
    const s = this.settings;
    this.found ??= client
      .discovery(new URL(s.issuer), s.clientId, s.clientSecret, undefined, s.allowHttp ? { execute: [client.allowInsecureRequests] } : undefined)
      .catch((err: unknown) => {
        this.found = null;
        this.log.warn(`identity provider not reachable: ${(err as { code?: string }).code ?? (err as Error).name}`);
        throw new Refused("unavailable", "The sign-in service cannot be reached.");
      });
    return this.found;
  }
  private get callback(): string {
    return `${this.config.publicUrl}/api/auth/oidc/callback`;
  }

  async start(p: { returnTo: string; state: string; challenge: string; code?: string }): Promise<{ url: string }> {
    const s = this.settings;
    if (!isAppAddress(p.returnTo)) throw new Refused("bad_request", "The return address is not allowed.");
    const provider = await this.provider();
    const verifier = client.randomPKCECodeVerifier();
    const [state, nonce] = [client.randomState(), client.randomNonce()];
    await this.db.q.delete(signIns).where(lt(signIns.expiresAt, new Date()));
    await this.db.q.insert(signIns).values({
      state, nonce, verifier, returnTo: p.returnTo, clientState: p.state, challenge: p.challenge,
      inviteHash: p.code ? codeHash(p.code) : null,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const url = client.buildAuthorizationUrl(provider, {
      redirect_uri: this.callback, scope: s.scope, state, nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    });
    return { url: url.href };
  }

  /** The browser comes back from the provider. Returns where to send it next. */
  async arrive(query: string): Promise<string> {
    const at = new URL(`${this.callback}${query}`);
    const [flow] = await this.db.q.select().from(signIns).where(and(eq(signIns.state, at.searchParams.get("state") ?? ""), gt(signIns.expiresAt, new Date())));
    if (!flow || flow.codeHash) throw new Refused("sso_failed", "This sign-in is too old. Start again in Drift.");
    const back = new URL(flow.returnTo);
    back.searchParams.set("state", flow.clientState);
    try {
      const tokens = await client.authorizationCodeGrant(await this.provider(), at, { pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true });
      const c = tokens.claims()!;
      const userId = await this.db.q.transaction((tx) =>
        this.userFor(tx, { sub: c.sub, email: typeof c.email === "string" ? c.email : undefined, verified: c.email_verified === true || this.settings.trustEmail, name: String(c.name ?? c.preferred_username ?? c.email ?? "").slice(0, 80) }, flow.inviteHash)
      );
      const code = newToken("dtc");
      await this.db.q.update(signIns).set({ codeHash: sha256(code), userId, expiresAt: new Date(Date.now() + 120_000) }).where(eq(signIns.state, flow.state));
      back.searchParams.set("code", code);
    } catch (err) {
      await this.db.q.delete(signIns).where(eq(signIns.state, flow.state));
      const known = err instanceof Refused ? err.code : "sso_failed";
      if (!(err instanceof Refused)) this.log.warn(`sign-in failed: ${(err as { code?: string }).code ?? (err as Error).name}`);
      back.searchParams.set("error", known);
    }
    return back.href;
  }

  private async userFor(tx: Tx, c: Claims, inviteHash: string | null): Promise<string> {
    const s = this.settings;
    const [known] = await tx.select().from(identities).where(and(eq(identities.issuer, s.issuer), eq(identities.subject, c.sub)));
    let id = known?.userId;
    if (!id) {
      if (!c.email || !c.verified) throw new Refused("sso_failed", "The provider did not confirm an e-mail address.");
      const same = await this.auth.byEmail(tx, c.email);
      const domain = c.email.split("@").at(-1)!.toLowerCase();
      const home = s.autoWorkspace && s.domains.includes(domain) ? (await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.name, s.autoWorkspace)))[0] : undefined;
      if (!same && !inviteHash && !home) throw new Refused("bad_invite", "An invitation is needed.");
      id = same?.id ?? (await tx.insert(users).values({ email: c.email, name: c.name || c.email }).returning({ id: users.id }))[0]!.id;
      await tx.insert(identities).values({ issuer: s.issuer, subject: c.sub, userId: id });
      if (!same && home) await this.auth.addMember(tx, home.id, id);
    }
    if (inviteHash) await this.auth.addMember(tx, await this.auth.useInvite(tx, inviteHash), id);
    return id;
  }

  async finish(code: string, verifier: string, device: string): Promise<LoginResult> {
    const [flow] = await this.db.q
      .delete(signIns)
      .where(and(eq(signIns.codeHash, sha256(code)), gt(signIns.expiresAt, new Date()), isNotNull(signIns.userId)))
      .returning();
    if (!flow || createHash("sha256").update(verifier).digest("base64url") !== flow.challenge) throw new Refused("sso_failed", "This sign-in is too old. Start again in Drift.");
    return this.auth.open(flow.userId!, device);
  }
}
