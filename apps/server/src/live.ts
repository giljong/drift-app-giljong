import { Inject, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { WebSocketGateway, WebSocketServer, type OnGatewayInit } from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { Auth, type Caller } from "./auth.js";
import { Db, type Signal } from "./db.js";
import type { ServerEvents } from "./protocol.js";

type Data = { caller: Caller; token: string };
type Io = Server<Record<string, never>, ServerEvents, Record<string, never>, Data>;
type Sock = Socket<Record<string, never>, ServerEvents, Record<string, never>, Data>;

/**
 * Announces changes. Sockets carry no content and take no commands; reading and writing go
 * through the HTTP API, which checks every request on its own.
 */
@WebSocketGateway({ serveClient: false, transports: ["websocket"], maxHttpBufferSize: 10_000 })
export class Live implements OnGatewayInit, OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger("Live");
  @WebSocketServer() private io!: Io;
  private timer: NodeJS.Timeout | null = null;
  constructor(@Inject(Db) private db: Db, @Inject(Auth) private auth: Auth) {}

  afterInit(io: Io): void {
    io.use((s: Sock, next) => {
      const token = String((s.handshake.auth as { token?: unknown }).token ?? "");
      this.auth.caller(token).then(
        (caller) => {
          if (!caller) return next(new Error("signed_out"));
          s.data = { caller, token };
          next();
        },
        () => next(new Error("unavailable"))
      );
    });
    io.on("connection", (s: Sock) => {
      void s.join([`user:${s.data.caller.userId}`, `session:${s.data.caller.sessionId}`]);
      void this.enter(s);
      s.on("disconnecting", () => {
        const spaces = [...s.rooms].filter((r) => r.startsWith("ws:"));
        setImmediate(() => spaces.forEach((r) => this.presence(r.slice(3))));
      });
    });
  }

  /** Rooms follow the memberships, also when those change while connected. */
  private async enter(s: Sock): Promise<void> {
    const now = new Set((await this.auth.workspacesOf(s.data.caller.userId).catch(() => null))?.map((w) => `ws:${w.id}`) ?? [...s.rooms].filter((r) => r.startsWith("ws:")));
    if (!s.connected) return;
    const was = [...s.rooms].filter((r) => r.startsWith("ws:"));
    for (const r of was) if (!now.has(r)) await s.leave(r);
    await s.join([...now]);
    for (const r of new Set([...was, ...now])) this.presence(r.slice(3));
  }

  private presence(w: string): void {
    const ids = [...(this.io.sockets.adapter.rooms.get(`ws:${w}`) ?? [])].map((id) => this.io.sockets.sockets.get(id)?.data.caller.userId);
    this.io.to(`ws:${w}`).emit("presence", { workspaceId: w, online: [...new Set(ids.filter((u): u is string => Boolean(u)))] });
  }

  private on(s: Signal): void {
    if (s.t === "changed") this.io.to(`ws:${s.w}`).emit("changed", { workspaceId: s.w, seq: s.seq });
    else if (s.t === "session") this.end(`session:${s.s}`, "ended");
    else if (s.what === "disabled") this.end(`user:${s.u}`, "disabled");
    else {
      this.io.to(`user:${s.u}`).emit(s.what);
      if (s.what === "me") for (const x of this.socketsIn(`user:${s.u}`)) void this.enter(x);
    }
  }
  private socketsIn(room: string): Sock[] {
    return [...(this.io.sockets.adapter.rooms.get(room) ?? [])].flatMap((id) => this.io.sockets.sockets.get(id) ?? []);
  }
  private end(room: string, reason: "ended" | "disabled"): void {
    this.io.to(room).emit("signed_out", { reason });
    this.io.in(room).disconnectSockets(true);
  }

  onApplicationBootstrap(): void {
    void this.db.listen((s) => this.on(s), () => void this.catchUp());
    // Sessions also end by time.
    this.timer = setInterval(() => void this.recheck(), 60_000);
    this.timer.unref();
  }
  /** Signals were missed. Sockets stay open: a client does not come back by itself when the server hangs up. */
  private async catchUp(): Promise<void> {
    await this.recheck();
    for (const s of this.io.sockets.sockets.values()) {
      await this.enter(s);
      s.emit("me");
    }
  }
  private async recheck(): Promise<void> {
    for (const s of this.io.sockets.sockets.values()) {
      const ok = await this.auth.caller(s.data.token).catch(() => undefined);
      if (ok === undefined) return; // The database is down; that ends nobody's session.
      if (!ok) this.end(`session:${s.data.caller.sessionId}`, "ended");
    }
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
