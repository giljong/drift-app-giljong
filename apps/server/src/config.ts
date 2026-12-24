import path from "node:path";

/** Settings come from environment variables only; see deploy/.env.example for what each one does. */
export type Config = ReturnType<typeof readConfig>;

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const whole = (name: string, fallback: number): number => {
    const v = env[name]?.trim();
    if (!v) return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number`);
    return n;
  };
  const publicUrl = (env.PUBLIC_URL?.trim() || "http://localhost:3900").replace(/\/+$/, "");
  new URL(publicUrl);
  const issuer = env.OIDC_ISSUER?.trim();
  return {
    databaseUrl: need("DATABASE_URL"),
    port: whole("PORT", 3900),
    publicUrl,
    name: env.SERVER_NAME?.trim() || "Drift",
    dataDir: path.resolve(env.DATA_DIR?.trim() || "./data"),
    sessionDays: whole("SESSION_DAYS", 30),
    inviteDays: whole("INVITE_DAYS", 7),
    maxFileBytes: whole("MAX_FILE_MB", 50) * 1024 * 1024,
    /** Off when everybody signs in through the organization's identity provider. */
    passwordLogin: env.PASSWORD_LOGIN?.trim() !== "false",
    /** Addresses in X-Forwarded-For count only behind a proxy. */
    trustProxy: env.TRUST_PROXY?.trim() === "true",
    oidc: issuer
      ? {
          issuer,
          clientId: need("OIDC_CLIENT_ID"),
          clientSecret: env.OIDC_CLIENT_SECRET?.trim() || undefined,
          label: env.OIDC_LABEL?.trim() || "SSO",
          scope: env.OIDC_SCOPE?.trim() || "openid email profile",
          /** For providers that leave out `email_verified` although they own the addresses (Entra ID). */
          trustEmail: env.OIDC_TRUST_EMAIL?.trim() === "true",
          allowHttp: env.OIDC_ALLOW_HTTP?.trim() === "true",
          domains: (env.OIDC_ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean),
          autoWorkspace: env.OIDC_AUTO_WORKSPACE?.trim() || undefined,
        }
      : null,
  };
}

export const CONFIG = Symbol("config");
export const VERSION = "0.1.0";
