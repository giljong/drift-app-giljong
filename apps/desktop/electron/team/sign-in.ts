import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

const PAGE = (ok: boolean): string =>
  `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Drift</title><style>body{font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;color-scheme:light dark}</style><p>${ok ? "로그인했습니다. 이 창을 닫고 Drift로 돌아가세요." : "로그인하지 못했습니다. Drift에서 다시 시도하세요."}</p></html>`;

/**
 * Waits on this computer for the browser to come back from the organisation's sign-in page.
 * Only the answer to the sign-in that was started here is taken, and only once.
 */
export async function browserSignIn(o: {
  begin: (p: { returnTo: string; state: string; challenge: string }) => Promise<{ url: string }>;
  open: (url: string) => void;
  signal: AbortSignal;
}): Promise<{ code: string; verifier: string } | { error: string }> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  let settle!: (r: { code: string; verifier: string } | { error: string }) => void;
  const answer = new Promise<{ code: string; verifier: string } | { error: string }>((r) => (settle = r));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || u.pathname !== "/team-login" || u.searchParams.get("state") !== state) {
      res.writeHead(404).end();
      return;
    }
    const code = u.searchParams.get("code");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", connection: "close" }).end(PAGE(Boolean(code)));
    settle(code ? { code, verifier } : { error: u.searchParams.get("error") ?? "sso_failed" });
  });
  const stop = (): void => settle({ error: "cancelled" });
  try {
    await new Promise<void>((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
    o.signal.addEventListener("abort", stop, { once: true });
    if (o.signal.aborted) stop();
    const { port } = server.address() as AddressInfo;
    const { url } = await o.begin({ returnTo: `http://127.0.0.1:${port}/team-login`, state, challenge: createHash("sha256").update(verifier).digest("base64url") });
    if (!/^https?:\/\//i.test(url)) return { error: "sso_failed" };
    o.open(url);
    const timer = setTimeout(() => settle({ error: "timeout" }), 5 * 60_000);
    return await answer.finally(() => clearTimeout(timer));
  } finally {
    o.signal.removeEventListener("abort", stop);
    server.close();
  }
}
