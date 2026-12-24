/** Operator commands, run on the server itself. There is no administrator inside a workspace. */
import { eq, sql } from "drizzle-orm";
import { Auth } from "./auth.js";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { Db } from "./db.js";
import { codes, users, workspaces } from "./schema.js";
import { Team } from "./team.js";

const HELP = `Usage: cli <command>
  invite <workspace>          create the workspace if it is new, and print an invitation code
  users                       list accounts
  reset-password <e-mail>     print a one-time code to set a new password
  disable <e-mail>            close an account and end its sessions at once
  enable <e-mail>             open it again
  sign-out <e-mail>           end all sessions of an account
  workspaces                  list workspaces`;

const [cmd, ...rest] = process.argv.slice(2);
const arg = rest.join(" ").trim();
const needsArg = ["invite", "reset-password", "disable", "enable", "sign-out"].includes(cmd ?? "");
if (!cmd || !["users", "workspaces"].includes(cmd) === !needsArg || (needsArg && !arg)) {
  console.log(HELP);
  process.exit(cmd && cmd !== "help" ? 1 : 0);
}

const app = await createApp(readConfig(), ["warn", "error"]);
const [db, auth] = [app.get(Db), app.get(Auth)];
app.get(Team).onModuleInit();
await db.migrate();

async function account() {
  const u = await auth.byEmail(db.q, arg);
  if (!u) throw new Error(`No account with the address ${arg}`);
  return u;
}
const day = (n: number): string => new Date(n).toISOString().slice(0, 16).replace("T", " ") + " UTC";

try {
  switch (cmd) {
    case "invite": {
      const [w] = await db.q.select().from(workspaces).where(eq(workspaces.name, arg));
      const id = w?.id ?? (await db.q.insert(workspaces).values({ name: arg }).returning({ id: workspaces.id }))[0]!.id;
      const { code, expiresAt } = await auth.newCode("invite", { workspaceId: id });
      console.log(`Workspace:  ${arg}${w ? "" : " (new)"}\nInvitation: ${code}\nWorks once, until ${day(expiresAt)}`);
      break;
    }
    case "users": {
      const rows = await db.q
        .select({ email: users.email, name: users.name, off: users.disabledAt, n: sql<number>`(select count(*)::int from sessions s where s.user_id = users.id and s.expires_at > now())` })
        .from(users).orderBy(users.email);
      console.table(rows.map((r) => ({ email: r.email, name: r.name, state: r.off ? "disabled" : "active", sessions: r.n })));
      break;
    }
    case "workspaces": {
      const rows = await db.q.select({ name: workspaces.name, n: sql<number>`(select count(*)::int from members m where m.workspace_id = workspaces.id and m.removed_at is null)`, tasks: workspaces.taskCount }).from(workspaces).orderBy(workspaces.name);
      console.table(rows.map((r) => ({ name: r.name, members: r.n, tasks: r.tasks })));
      break;
    }
    case "reset-password": {
      const u = await account();
      await db.q.delete(codes).where(eq(codes.userId, u.id));
      const { code, expiresAt } = await auth.newCode("reset", { userId: u.id });
      console.log(`Code: ${code}\nWorks once, until ${day(expiresAt)}`);
      break;
    }
    case "disable":
    case "enable": {
      const u = await account();
      await auth.setDisabled(u.id, cmd === "disable");
      console.log(`${u.email}: ${cmd}d`);
      break;
    }
    case "sign-out": {
      const u = await account();
      await db.q.transaction((tx) => auth.endAll(tx, u.id));
      console.log(`${u.email}: all sessions ended`);
      break;
    }
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await app.close();
}
