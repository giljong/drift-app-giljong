import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import type { ApiError, ErrorCode } from "./protocol.js";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400, not_found: 404, too_large: 413, signed_out: 401, bad_login: 401, too_many_tries: 429, bad_invite: 403,
  email_taken: 409, account_disabled: 403, sso_failed: 403, conflict: 409, busy: 409, last_member: 409, unavailable: 503, internal: 500,
};

export class Refused extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly current?: unknown) {
    super(message);
  }
}

/** Database down or going down, as opposed to a mistake in a query. */
export function isOutage(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e = err as { code?: string; message?: string; cause?: unknown } | undefined; e && !seen.has(e); e = e.cause as typeof e) {
    seen.add(e);
    if (/^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|57P0[1-3]|08\w{3}|53300)$/.test(e.code ?? "")) return true;
    if (/connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error/i.test(e.message ?? "")) return true;
  }
  return false;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private log = new Logger("Http");
  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const send = (e: ApiError, status = STATUS[e.error]): void => void res.status(status).json(e);
    if (err instanceof Refused) return send({ error: err.code, message: err.message, ...(err.current === undefined ? {} : { current: err.current }) });
    if (err instanceof HttpException) {
      const s = err.getStatus();
      return send({ error: s === 404 ? "not_found" : s === 413 ? "too_large" : "bad_request", message: s === 404 ? "No such address." : "The request cannot be read." }, s);
    }
    const type = (err as { type?: string })?.type;
    if (type === "entity.too.large") return send({ error: "too_large", message: "The request is too large." });
    if (type?.startsWith("entity.")) return send({ error: "bad_request", message: "The request cannot be read." });
    if (isOutage(err)) {
      this.log.warn("database unavailable");
      return send({ error: "unavailable", message: "The server cannot reach its database." });
    }
    // The text may quote what a user wrote; the kind and the place are enough to find a bug.
    this.log.error(`${(err as Error)?.name}: ${String((err as Error)?.stack ?? "").split("\n").slice(1, 6).join(" ")}`);
    send({ error: "internal", message: "Something went wrong on the server." });
  }
}

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw new Refused("bad_request", `${i?.path.join(".") || "request"}: ${i?.message ?? "invalid"}`);
}
