import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { CONFIG, type Config } from "./config.js";
import * as schema from "./schema.js";

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** News for every running server and for sockets, sent when the change is really stored. */
export type Signal =
  | { t: "changed"; w: string; seq: number }
  | { t: "user"; u: string; what: "notice" | "me" | "disabled" }
  | { t: "session"; s: string };

const CHANNEL = "drift";
const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

@Injectable()
export class Db implements OnModuleDestroy {
  private log = new Logger("Db");
  readonly pool: pg.Pool;
  readonly q: Database;
  private closing = false;
  private listener: pg.Client | null = null;

  constructor(@Inject(CONFIG) private config: Config) {
    this.pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20, connectionTimeoutMillis: 5000, idle_in_transaction_session_timeout: 30_000 });
    // Without a listener, a database restart would end the process.
    this.pool.on("error", () => this.log.warn("lost a database connection"));
    this.q = drizzle(this.pool, { schema });
  }

  /** Brings the tables up to date. Two servers starting at once take turns. */
  async migrate(): Promise<void> {
    const client = new pg.Client({ connectionString: this.config.databaseUrl });
    await client.connect();
    try {
      await client.query("select pg_advisory_lock(7341001)");
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
    } finally {
      await client.end();
    }
  }

  signal(tx: Tx | Database, s: Signal): Promise<unknown> {
    return tx.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify(s)})`);
  }

  /** Keeps listening through database restarts. `again` runs after each gap, when signals may have been missed. */
  async listen(on: (s: Signal) => void, again: () => void): Promise<void> {
    let first = true;
    while (!this.closing) {
      const client = new pg.Client({ connectionString: this.config.databaseUrl, keepAlive: true });
      try {
        const ended = new Promise<void>((r) => {
          client.on("end", () => r());
          client.on("error", () => r());
        });
        await client.connect();
        client.on("notification", (m) => {
          try {
            on(JSON.parse(m.payload ?? "") as Signal);
          } catch {
            /* not ours */
          }
        });
        await client.query(`listen ${CHANNEL}`);
        this.listener = client;
        if (!first) again();
        first = false;
        await ended;
      } catch {
        /* the database is down */
      }
      this.listener = null;
      await client.end().catch(() => undefined);
      if (!this.closing) await new Promise((r) => setTimeout(r, 2000));
    }
  }

  async ok(): Promise<boolean> {
    return this.pool.query("select 1").then(() => true, () => false);
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.listener?.end().catch(() => undefined);
    await this.pool.end();
  }
}
