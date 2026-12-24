import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, eq, isNull, lt } from "drizzle-orm";
import type { Request, Response } from "express";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Caller } from "./auth.js";
import { CONFIG, type Config } from "./config.js";
import { Db } from "./db.js";
import { Refused } from "./errors.js";
import type { TeamFile } from "./protocol.js";
import { files } from "./schema.js";
import { Team } from "./team.js";

/** Shared files. The path is made of ids only, never of a name somebody sent. */
@Injectable()
export class Files implements OnModuleInit, OnModuleDestroy {
  private log = new Logger("Files");
  private timer: NodeJS.Timeout | null = null;
  constructor(@Inject(Db) private db: Db, @Inject(Team) private team: Team, @Inject(CONFIG) private config: Config) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), 6 * 3_600_000);
    this.timer.unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private at = (w: string, id: string): string => path.join(this.config.dataDir, "files", w, id);

  async put(caller: Caller, w: string, id: string, rawName: string | undefined, req: Request): Promise<TeamFile> {
    await this.team.mustBeIn(caller.userId, w);
    let name = "";
    try {
      name = decodeURIComponent(rawName ?? "");
    } catch {
      /* refused below */
    }
    name = name.replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "_").trim().slice(0, 200);
    if (!name || /^\.+$/.test(name)) throw new Refused("bad_request", "X-File-Name: missing");
    const [old] = await this.db.q.select().from(files).where(eq(files.id, id));
    if (old) {
      if (old.workspaceId !== w || old.userId !== caller.userId) throw new Refused("bad_request", "id: already used");
      req.resume();
      return { id, name: old.name, size: old.size };
    }
    const file = this.at(w, id);
    const tmp = `${file}.${process.pid}.${Date.now()}.part`;
    await mkdir(path.dirname(file), { recursive: true });
    const hash = createHash("sha256");
    let size = 0;
    const max = this.config.maxFileBytes;
    const count = new Transform({
      transform(chunk: Buffer, _e, cb) {
        size += chunk.length;
        if (size > max) return cb(new Refused("too_large", "The file is too large."));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, count, createWriteStream(tmp, { mode: 0o600 }));
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    await this.db.q.insert(files).values({ id, workspaceId: w, userId: caller.userId, name, size, sha256: hash.digest("hex") }).onConflictDoNothing();
    return { id, name, size };
  }

  async get(caller: Caller, w: string, id: string, res: Response): Promise<void> {
    await this.team.mustBeIn(caller.userId, w);
    const [f] = await this.db.q.select().from(files).where(and(eq(files.id, id), eq(files.workspaceId, w)));
    // Not shared yet: still its owner's.
    if (!f || (!f.resultId && f.userId !== caller.userId)) throw new Refused("not_found", "No such file.");
    const file = this.at(w, id);
    if (!(await stat(file).catch(() => null))) throw new Refused("not_found", "The file is missing on the server.");
    res.set({
      "content-type": "application/octet-stream",
      "content-length": String(f.size),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "x-content-type-options": "nosniff",
      "x-sha256": f.sha256,
    });
    await pipeline(createReadStream(file), res).catch(() => undefined);
  }

  /** Uploads that never became part of a result. */
  async sweep(): Promise<void> {
    const old = await this.db.q.delete(files).where(and(isNull(files.resultId), lt(files.createdAt, new Date(Date.now() - 86_400_000)))).returning({ id: files.id, w: files.workspaceId });
    for (const f of old) await rm(this.at(f.w, f.id), { force: true });
    if (old.length) this.log.warn(`removed ${old.length} unused uploads`);
  }
}
