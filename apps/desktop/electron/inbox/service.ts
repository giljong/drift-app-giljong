// 수신함 (메인 프로세스). Patchbay 의 개발서버 수신함과 같은 서버·같은 프로토콜을 쓴다.
//   받기: <서버>/inbox/<채널>/*.md (nginx autoindex JSON) + 소켓 알림(socket.io, "inbox" 이벤트)
//   보내기: 소켓 "upload" (서버가 inbox/<채널>/<이름> 으로 저장하고 구독자에게 알린다)
//   처리 기록: 소켓 "inbox:done" / "inbox:handled-list" / "inbox:handled"
// 서버 주소·토큰은 코드에 넣지 않는다(공개 저장소). 설정 화면에서 받아 safeStorage 로 암호화해 둔다.
// 설정이 없으면 PoTomon 서버 설정(같은 서버)을 그대로 쓴다.
//   개발용 환경변수: DRIFT_INBOX_URL, DRIFT_INBOX_PATH, DRIFT_INBOX_TOKEN, DRIFT_INBOX_HTTP(목록 주소 바꾸기)
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Notification, app, net, powerMonitor, safeStorage } from "electron";
import { io, type Socket } from "socket.io-client";
import { runClaudePrint } from "../claude-print";

import { requestText, type RequestList } from "../../src/shared/task-origin";

export const INBOX_CHANNELS = ["aos", "ios", "web", "back"] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];
const isChannel = (c: unknown): c is InboxChannel => INBOX_CHANNELS.includes(c as InboxChannel);

const DEFAULT_SOCKET_PATH = "/wannassong/socket.io";
const DAY = 24 * 3600 * 1000;
const KEEP_MS = 3 * DAY; // 서버가 3일 지난 지시서를 지운다. 목록도 3일까지만
const SENT_KEEP_MS = 30 * DAY; // 보낸 것은 본문까지 이 PC 에 적어 두므로 서버가 지운 뒤에도 30일 보인다
const DEFAULT_PREFIX = "개발서버 수신함({채널})에서 받은 작업 지시서입니다. 읽고 진행해 주세요.";

export type InboxPrefs = {
  name: string;
  channels: InboxChannel[];
  prefix: string;
  notify: boolean;
  badge: boolean;
  /** 숨김: 소켓을 붙여 두지 않아 다른 사람 접속자 목록에 안 보인다. 목록은 HTTP 로 1분마다 */
  hidden: boolean;
  /** 답할 폴더: 그 채널로 질문이 오면 이 PC 가 그 폴더 코드를 읽기만 해서 답한다(ask_channel) */
  answerFolders: Array<{ cwd: string; channel: InboxChannel }>;
  /** 채널마다 마지막으로 지시서를 넣은 Claude 세션 폴더 → 다음에 추천 */
  lastCwdByChannel: Partial<Record<InboxChannel, string>>;
};

export type InboxPart = { ch: InboxChannel; name: string; mtime: string; title: string; text: string };
export type InboxHandled = { by: string; how: string; at: number };
export type InboxEntry = {
  id: string;
  title: string;
  from: string;
  bundle: string | null;
  direct: boolean;
  at: number;
  chs: InboxChannel[];
  parts: InboxPart[];
  unread: boolean;
  handled: InboxHandled | null;
  /** 보낸 것: 골라 보낸 사람 이름(이 PC 에서 보낼 때 적어 둔 것) */
  to?: string[];
};
export type InboxPerson = {
  id: string;
  name: string;
  mine: boolean;
  version: string;
  channels: InboxChannel[];
  /** 이 사람 PC 가 답하는 채널(답할 폴더) */
  answers: InboxChannel[];
  state: "idle" | "working" | "away";
};
export type QaItem = {
  id: string;
  to: InboxChannel;
  question: string;
  from: string;
  at: number;
  answer: string | null;
  by: string | null;
  answeredAt: number | null;
  /** 이 PC 에서 물은 것 */
  mine: boolean;
  /** 이 PC 가 지금 답하는 중 */
  answering: boolean;
};
export type InboxConn = "unconfigured" | "connecting" | "online" | "offline" | "error" | "hidden";
export type InboxState = {
  conn: InboxConn;
  connError: string | null;
  server: { source: "env" | "saved" | "none"; url: string | null; tokenSaved: boolean; version: string | null };
  prefs: InboxPrefs;
  entries: InboxEntry[];
  /** The name others see for what is done here. */
  me: string;
  presence: InboxPerson[];
  loading: boolean;
  listError: string | null;
  checkedAt: number;
  qa: QaItem[];
  qaError: string | null;
  /** 내가 보낸 지시서(서버 묶음 기록의 보낸 사람 + 이 PC 보낸 기록). 최근 3일 */
  sent: InboxEntry[];
};
export type InboxSession = { cardId: string; tabId: string; title: string; cwd: string; status: string };

type ServerConfig = { url: string | null; path: string; token: string | null; version: string | null };

export function createInboxService(opts: {
  dataDir: string;
  appVersion: string;
  send: (channel: string, payload: unknown) => void;
  /** 목록이나 처리 기록을 새로 읽었을 때 (개인 업무가 원본 지시서의 변화를 안다) */
  onEntries?: (list: RequestList) => void;
  isReviewer?: (cardId: string) => boolean;
  listClaudeSessions: () => InboxSession[];
  writeToTab: (tabId: string, data: string) => boolean;
}) {
  const dir = path.join(opts.dataDir, "inbox");
  fs.mkdirSync(dir, { recursive: true });
  const readJSON = <T>(p: string, fallback: T): T => {
    try { return JSON.parse(fs.readFileSync(p, "utf8")) as T; } catch { return fallback; }
  };
  const writeJSON = (p: string, data: unknown) => {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, p);
  };

  // ── 설정 ──
  const prefsFile = path.join(dir, "prefs.json");
  const rawPrefs = readJSON<Partial<InboxPrefs>>(prefsFile, {});
  let prefs: InboxPrefs = {
    name: typeof rawPrefs.name === "string" ? rawPrefs.name : "",
    channels: Array.isArray(rawPrefs.channels) ? rawPrefs.channels.filter(isChannel) : [],
    prefix: typeof rawPrefs.prefix === "string" ? rawPrefs.prefix : DEFAULT_PREFIX,
    notify: rawPrefs.notify !== false,
    badge: rawPrefs.badge !== false,
    hidden: rawPrefs.hidden === true,
    answerFolders: Array.isArray(rawPrefs.answerFolders)
      ? rawPrefs.answerFolders.filter((f: any) => typeof f?.cwd === "string" && isChannel(f?.channel))
      : [],
    lastCwdByChannel: rawPrefs.lastCwdByChannel && typeof rawPrefs.lastCwdByChannel === "object" ? rawPrefs.lastCwdByChannel : {},
  };
  const savePrefs = () => writeJSON(prefsFile, prefs);

  // 읽음 = "채널/이름|수정 시각" (덮어쓰면 시각이 바뀌어 다시 안 읽음이 된다)
  const readFile = path.join(dir, "read.json");
  let readKeys = new Set<string>(readJSON<string[]>(readFile, []));
  // 처음 보는 채널은 지금 있는 것을 모두 읽은 것으로 친다(켜자마자 예전 지시서가 쏟아지지 않게)
  const seenChFile = path.join(dir, "seen-channels.json");
  const seenChannels = new Set<string>(readJSON<string[]>(seenChFile, []));
  // 나에게 골라 보낸 지시서(소켓으로만 온다). 3일 보관
  const directFile = path.join(dir, "direct.json");
  let directs = readJSON<Array<{ ch: InboxChannel; name: string; from: string; at: number }>>(directFile, [])
    .filter((d) => isChannel(d.ch) && Date.now() - d.at < KEEP_MS);
  // 이 PC 에서 보낸 기록(받는 사람 이름은 서버 기록에 없어서 여기 적어 둔다). 본문·묶음 이름도 함께 적어 30일 보관
  const sentFile = path.join(dir, "sent.json");
  type SentLog = { ch: InboxChannel; name: string; to: string[]; at: number; text?: string; bundle?: string };
  const fresh = (x: SentLog) => Date.now() - x.at < SENT_KEEP_MS;
  let sentLog = readJSON<SentLog[]>(sentFile, []).filter((x) => isChannel(x?.ch) && fresh(x));
  function logSent(ch: InboxChannel, name: string, to: string[], text?: string, bundle?: string) {
    sentLog = [...sentLog.filter((x) => !(x.ch === ch && x.name === name) && fresh(x)), { ch, name, to, at: Date.now(), text, bundle }];
    writeJSON(sentFile, sentLog);
  }

  // ── 서버 설정: 환경변수 > 수신함 설정. PoTomon 도 이 설정을 쓴다(shared.config) ──
  const serverFile = path.join(dir, "server-config.json");
  const potomonFile = path.join(opts.dataDir, "potomon", "server-config.json");
  let runtime: ServerConfig = { url: null, path: DEFAULT_SOCKET_PATH, token: null, version: null };
  let serverSource: InboxState["server"]["source"] = "none";
  let tokenSaved = false;

  async function decrypt(enc: string): Promise<string | null> {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
      return (await safeStorage.decryptStringAsync(Buffer.from(enc, "base64"))).result;
    } catch { return null; }
  }
  async function resolveConfig() {
    const env = process.env;
    if (env.DRIFT_INBOX_URL && env.DRIFT_INBOX_TOKEN) {
      runtime = { url: env.DRIFT_INBOX_URL, path: env.DRIFT_INBOX_PATH || DEFAULT_SOCKET_PATH, token: env.DRIFT_INBOX_TOKEN, version: null };
      serverSource = "env";
      tokenSaved = true;
      return;
    }
    // 예전에 PoTomon 탭에서 저장한 설정이 있으면 수신함 설정으로 한 번 옮긴다(이제 PoTomon 은 수신함 설정을 따른다)
    if (!fs.existsSync(serverFile)) {
      const old = readJSON<any>(potomonFile, null);
      if (typeof old?.url === "string" && typeof old?.tokenEnc === "string") {
        writeJSON(serverFile, { url: old.url.replace(/\/+$/, ""), path: DEFAULT_SOCKET_PATH, tokenEnc: old.tokenEnc, ...(typeof old.version === "string" && old.version.trim() ? { version: old.version.trim() } : {}) });
      }
    }
    try { if (fs.existsSync(serverFile)) fs.unlinkSync(potomonFile); } catch { /* 없음 */ }
    const saved = readJSON<any>(serverFile, null);
    const token = typeof saved?.url === "string" && typeof saved?.tokenEnc === "string" ? await decrypt(saved.tokenEnc) : null;
    if (token) {
      runtime = {
        url: saved.url,
        path: typeof saved.path === "string" && saved.path ? saved.path : DEFAULT_SOCKET_PATH,
        token,
        version: typeof saved.version === "string" && saved.version.trim() ? saved.version.trim() : null,
      };
      serverSource = "saved";
      tokenSaved = true;
      return;
    }
    runtime = { url: null, path: DEFAULT_SOCKET_PATH, token: null, version: null };
    serverSource = "none";
    tokenSaved = false;
  }

  /** 지시서 폴더 주소: 소켓 주소 + /inbox/ (Patchbay 배포처와 같은 자리) */
  const httpBase = (): string | null => {
    const env = process.env.DRIFT_INBOX_HTTP;
    if (env) return env.replace(/\/?$/, "/");
    if (!runtime.url) return null;
    return runtime.url.replace(/\/+$/, "") + "/inbox/";
  };

  // ── 상태 ──
  let sock: Socket | null = null;
  let conn: InboxConn = "unconfigured";
  let connError: string | null = null;
  let presence: InboxPerson[] = [];
  let entries: InboxEntry[] = [];
  let sent: InboxEntry[] = [];
  let loading = false;
  let listError: string | null = null;
  let checkedAt = 0;
  const handled = new Map<string, InboxHandled & { channel: string; name: string }>();
  const textCache = new Map<string, string>(); // "채널/이름|시각" → 본문
  /** 내가 방금 보낸 것("채널/이름" → 보낸 시각): 내 수신함에 안 읽음으로 다시 뜨지 않게 */
  const ownSent = new Map<string, number>();
  const markOwnSent = (ch: string, name: string) => ownSent.set(`${ch}/${name}`, Date.now());
  let notifiedIds = new Set<string>();
  let qaItems: QaItem[] = [];
  let qaError: string | null = null;
  let firstLoad = true;

  const snapshot = (): InboxState => ({
    conn, connError,
    server: { source: serverSource, url: runtime.url, tokenSaved, version: runtime.version },
    prefs, me: myName(), entries, presence, loading, listError, checkedAt,
    qa: qaItems, qaError, sent,
  });
  const pushState = () => {
    opts.send("inbox:event", { ev: "state", data: snapshot() });
    paintBadge();
  };
  const toast = (message: string, kind: "info" | "ok" | "error" = "info") =>
    opts.send("inbox:event", { ev: "toast", data: { message, kind } });

  function paintBadge() {
    if (process.platform !== "darwin") return;
    const n = prefs.badge ? entries.filter((e) => e.unread).length : 0;
    app.dock?.setBadge(n ? String(n) : "");
  }

  // ── 소켓 ──
  const myName = () => prefs.name.trim() || `${os.userInfo().username}@${os.hostname()}`;
  /** PoTomon 이 이 소켓을 빌려 쓸 때 hello 에 얹는 값 ({ potomon: true } 등) */
  let helloExtra: Record<string, unknown> = {};
  const socketListeners: Array<() => void> = [];
  const socketChanged = () => { for (const cb of socketListeners) { try { cb(); } catch { /* 무시 */ } } };
  /** 서버 설정(주소·토큰·버전)이 바뀌면 PoTomon 에 알린다 */
  const configListeners: Array<() => void> = [];
  const configChanged = () => { for (const cb of configListeners) { try { cb(); } catch { /* 무시 */ } } };
  function hello() {
    if (!sock?.connected) return;
    sock.emit("hello", {
      name: prefs.name.trim(),
      sessions: [
        ...(prefs.channels.length ? [{ name: "수신함", channels: prefs.channels, qa: "", state: "idle" }] : []),
        // 답할 폴더: 서버가 "그 채널에 답할 세션" 으로 센다(질문한 쪽에 바로 기다릴지 알려 준다)
        ...prefs.answerFolders.map((f) => ({ name: path.basename(f.cwd), channels: [], qa: f.channel, state: answeringIds.size ? "working" : "idle" })),
      ],
      potomon: false, duel: false, duelTeam: false, critters: [],
      ...helloExtra,
      user: os.userInfo().username, host: os.hostname(), version: runtime.version || `drift-${opts.appVersion}`,
    });
  }
  function subscribe() {
    // qa:<채널> = 이 PC 가 그 채널 질문에 답한다
    const qaChs = [...new Set(prefs.answerFolders.map((f) => `qa:${f.channel}`))];
    if (sock?.connected) sock.emit("subscribe", [...prefs.channels, ...qaChs].sort());
  }

  async function connect() {
    await resolveConfig();
    configChanged();
    disconnect(false);
    if (!runtime.url || !runtime.token) {
      conn = "unconfigured";
      pushState();
      return;
    }
    // 숨김: 소켓을 붙이지 않는다(접속자 목록에 안 오른다). 지시서는 HTTP 로 읽는다
    if (prefs.hidden) {
      conn = "hidden";
      connError = null;
      pushState();
      void refresh();
      return;
    }
    conn = "connecting";
    connError = null;
    pushState();
    const s = io(runtime.url, {
      path: runtime.path,
      transports: ["websocket"],
      extraHeaders: { Authorization: `Bearer ${runtime.token}` },
      reconnectionDelayMax: 15_000,
    });
    sock = s;
    socketChanged();
    s.on("connect", () => {
      conn = "online";
      connError = null;
      subscribe();
      hello();
      pushState();
      void loadHandled();
      void loadQa();
      void refresh();
    });
    s.on("disconnect", () => {
      presence = [];
      if (sock === s) { conn = "offline"; pushState(); }
    });
    s.on("connect_error", (e: Error) => {
      conn = "error";
      connError = /401|403|unauthor|forbidden|token/i.test(e.message) ? "토큰이 맞지 않습니다" : e.message;
      pushState();
    });
    s.on("presence", (list: any[]) => {
      presence = (Array.isArray(list) ? list : []).map((p) => toPerson(p, s.id));
      pushState();
    });
    s.on("inbox", (m: any) => {
      if (m?.direct && isChannel(m.channel) && typeof m.name === "string") {
        directs = [...directs.filter((d) => !(d.ch === m.channel && d.name === m.name)),
          { ch: m.channel, name: m.name, from: String(m.from || ""), at: Date.now() }];
        writeJSON(directFile, directs);
      }
      void refresh();
    });
    s.on("question", (q: any) => void onQuestion(q, q?.sid === s.id));
    s.on("answer", (a: any) => onAnswer(a));
    s.on("inbox:handled", (r: any) => {
      if (r?.channel && r?.name) {
        handled.set(`${r.channel}/${r.name}`, { channel: r.channel, name: r.name, by: String(r.by || "?"), how: String(r.how || ""), at: Number(r.at) || Date.now() });
        applyHandled();
        tellEntries();
        pushState();
      }
    });
  }
  function disconnect(push = true) {
    // 내가 건 이벤트만 뗀다(PoTomon 이 같은 소켓에 건 것은 PoTomon 이 onChange 에서 뗀다)
    if (sock) { sock.off(); sock.close(); sock = null; socketChanged(); }
    presence = [];
    if (push) { conn = runtime.url ? "offline" : "unconfigured"; pushState(); }
  }
  // 절전에서 깨면 소켓이 죽은 채 붙어 있는 것처럼 남는다 → 바로 다시 붙는다
  powerMonitor.on("resume", () => { if (sock) { sock.disconnect(); sock.connect(); } });

  function toPerson(p: any, myId: string | undefined): InboxPerson {
    const ss: any[] = Array.isArray(p?.sessions) ? p.sessions : [];
    const chs = [...new Set(ss.flatMap((x) => (Array.isArray(x?.channels) ? x.channels : [])))].filter(isChannel);
    const working = ss.some((x) => x?.state === "working");
    return {
      id: String(p?.id ?? ""),
      name: String(p?.name || "이름 없음"),
      mine: p?.id === myId,
      version: String(p?.version || ""),
      channels: chs,
      answers: [...new Set(ss.map((x) => x?.qa))].filter(isChannel),
      state: working ? "working" : p?.away ? "away" : "idle",
    };
  }

  const ack = async (ev: string, data: unknown, ms = 15_000): Promise<any> => {
    if (conn === "hidden") return brief((s) => s.timeout(ms).emitWithAck(ev, data));
    if (!sock?.connected) return { error: "수신함 서버에 연결되어 있지 않습니다" };
    try { return await sock.timeout(ms).emitWithAck(ev, data); } catch { return { error: "서버 응답이 없습니다" }; }
  };
  /** 숨김일 때: 보내기·처리 알림에만 잠깐 붙었다가 바로 끊는다(subscribe·hello 를 보내지 않는다).
   *  붙은 김에 팀 처리 기록도 받아 둔다. */
  async function brief<T>(fn: (s: Socket) => Promise<T>): Promise<T | { error: string }> {
    if (!runtime.url || !runtime.token) return { error: "수신함 서버가 설정되지 않았습니다" };
    const s = io(runtime.url, {
      path: runtime.path,
      transports: ["websocket"],
      extraHeaders: { Authorization: `Bearer ${runtime.token}` },
      reconnection: false,
      timeout: 10_000,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        s.once("connect", () => resolve());
        s.once("connect_error", (e: Error) => reject(e));
      });
      const r = await fn(s);
      try {
        const h: any = await s.timeout(5_000).emitWithAck("inbox:handled-list", {});
        for (const x of h?.items || []) {
          if (x?.channel && x?.name) handled.set(`${x.channel}/${x.name}`, { channel: x.channel, name: x.name, by: String(x.by || "?"), how: String(x.how || ""), at: Number(x.at) || 0 });
        }
        applyHandled();
      } catch { /* 예전 서버는 답이 없다 */ }
      return r;
    } catch (e: any) {
      return { error: e?.message ? `서버에 붙지 못했습니다: ${e.message}` : "서버 응답이 없습니다" };
    } finally {
      s.removeAllListeners();
      s.close();
    }
  }

  async function loadHandled() {
    const r = await ack("inbox:handled-list", {}, 10_000);
    for (const x of r?.items || []) {
      if (x?.channel && x?.name) handled.set(`${x.channel}/${x.name}`, { channel: x.channel, name: x.name, by: String(x.by || "?"), how: String(x.how || ""), at: Number(x.at) || 0 });
    }
    applyHandled();
    pushState();
  }
  function handledOf(parts: InboxPart[], at: number): InboxHandled | null {
    for (const p of parts) {
      const r = handled.get(`${p.ch}/${p.name}`);
      if (r && r.at >= at - 1000) return { by: r.by, how: r.how, at: r.at };
    }
    return null;
  }
  /** 이번에 오류 없이 읽은 채널 */
  let readable: string[] = [];
  function tellEntries() {
    if (!checkedAt) return;
    opts.onEntries?.({
      requests: entries.map((e) => ({ id: e.id, at: e.at, text: requestText(e.parts), handled: e.handled?.how === "run" ? e.handled : null })),
      channels: readable, me: myName(), keepMs: KEEP_MS,
    });
  }
  function applyHandled() {
    for (const e of sent) e.handled = handledOf(e.parts, e.at);
    for (const e of entries) {
      e.handled = handledOf(e.parts, e.at);
      // 누가(나·팀원) 처리했으면 안 읽음에서 뺀다
      if (e.handled && e.unread) { e.unread = false; markKeys(e.parts); }
    }
  }

  // ── 목록 읽기 ──
  const httpGet = async (url: string) => {
    const res = await net.fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) } as any);
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res;
  };
  async function listChannel(base: string, ch: InboxChannel): Promise<Array<{ name: string; mtime: string }>> {
    try {
      const list = (await (await httpGet(`${base}${ch}/`)).json()) as any[];
      return list.filter((f) => f?.type === "file" && /\.md$/i.test(f.name)).map((f) => ({ name: String(f.name), mtime: String(f.mtime) }));
    } catch (err: any) {
      if (err?.status === 404) return [];
      throw new Error(`${ch}: ${err?.message || err}`);
    }
  }
  type Bundle = { bundle: string; from?: string; updatedAt: number; single?: boolean; toWho?: boolean; items: Array<{ channel: string; name: string }> };
  const bundleCache = new Map<string, { mtime: string; data: Bundle }>();
  async function listBundles(base: string): Promise<Bundle[]> {
    try {
      const list = ((await (await httpGet(`${base}_bundle/`)).json()) as any[]).filter((f) => f?.type === "file" && String(f.name).endsWith(".json"));
      const out: Bundle[] = [];
      for (const f of list) {
        if (Date.now() - Date.parse(f.mtime) > 4 * DAY) continue;
        let c = bundleCache.get(f.name);
        if (c?.mtime !== f.mtime) {
          c = { mtime: f.mtime, data: (await (await httpGet(`${base}_bundle/${encodeURIComponent(f.name)}`)).json()) as Bundle };
          bundleCache.set(f.name, c);
        }
        if (c && Array.isArray(c.data?.items)) out.push(c.data);
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  }
  async function readText(base: string, ch: InboxChannel, name: string, mtime: string): Promise<string> {
    const k = `${ch}/${name}|${mtime}`;
    const hit = textCache.get(k);
    if (hit != null) return hit;
    const text = await (await httpGet(`${base}${ch}/${encodeURIComponent(name)}`)).text();
    textCache.set(k, text);
    return text;
  }
  const titleOf = (text: string, name: string) => {
    const body = text.replace(/^---[\s\S]*?---\s*/, "");
    const head = body.split("\n").find((l) => /^#{1,6}\s/.test(l));
    return (head ? head.replace(/^#+\s*/, "") : name.replace(/\.md$/i, "")).replace(/[*`]/g, "").trim();
  };
  const keyOf = (p: { ch: string; name: string; mtime: string }) => `${p.ch}/${p.name}|${p.mtime}`;
  function markKeys(parts: InboxPart[]) {
    for (const p of parts) readKeys.add(keyOf(p));
    writeJSON(readFile, [...readKeys]);
  }

  let refreshing: Promise<void> | null = null;
  let again = false;
  function refresh(): Promise<void> {
    if (refreshing) { again = true; return refreshing; }
    refreshing = doRefresh().finally(() => {
      refreshing = null;
      if (again) { again = false; void refresh(); }
    });
    return refreshing;
  }
  async function doRefresh() {
    const base = httpBase();
    if (!base) return;
    loading = true;
    pushState();
    try {
      const mine = new Set<InboxChannel>(prefs.channels);
      for (const d of directs) mine.add(d.ch);
      const files: Array<{ ch: InboxChannel; name: string; mtime: string }> = [];
      const errors: string[] = [];
      const listed = new Map<InboxChannel, Array<{ name: string; mtime: string }>>();
      await Promise.all([...mine].map(async (ch) => {
        try {
          const list = await listChannel(base, ch);
          listed.set(ch, list);
          for (const f of list) {
            if (Date.now() - Date.parse(f.mtime) < KEEP_MS) files.push({ ch, ...f });
          }
        } catch (err: any) { errors.push(err.message); }
      }));
      // 내가 보낸 것은 읽음으로(보낸 뒤 2분 안에 올라온 그 파일만)
      for (const f of files) {
        const at = ownSent.get(`${f.ch}/${f.name}`);
        if (at && Math.abs(Date.parse(f.mtime) - at) < 120_000) readKeys.add(keyOf(f));
      }
      for (const [k, at] of ownSent) if (Date.now() - at > 600_000) ownSent.delete(k);
      // 처음 보는 채널은 지금 있는 것을 모두 읽음으로
      let seenChanged = false;
      for (const ch of prefs.channels) {
        if (seenChannels.has(ch)) continue;
        for (const f of files.filter((x) => x.ch === ch)) readKeys.add(keyOf(f));
        seenChannels.add(ch);
        seenChanged = true;
      }
      if (seenChanged) writeJSON(seenChFile, [...seenChannels]);

      const bundles = await listBundles(base);
      const isDirect = (f: { ch: string; name: string }) => directs.find((d) => d.ch === f.ch && d.name === f.name);
      const groups = new Map<Bundle, typeof files>();
      const singles: Array<(typeof files)[number] & { from: string; direct: boolean }> = [];
      for (const f of files) {
        const d = isDirect(f);
        const bd = bundles.find((b) => b.items.some((i) => i.channel === f.ch && i.name === f.name));
        // 남에게 골라 보낸 것은 나에게 안 보인다(받을 사람에게만 소켓으로 간다)
        if (!d && (bd?.toWho || !prefs.channels.includes(f.ch))) continue;
        if (!bd || bd.single || d) singles.push({ ...f, from: d?.from || bd?.from || "", direct: !!d });
        else (groups.get(bd) || groups.set(bd, []).get(bd)!).push(f);
      }
      const next: InboxEntry[] = [];
      const read = async (f: { ch: InboxChannel; name: string; mtime: string }): Promise<InboxPart | null> => {
        try {
          const text = await readText(base, f.ch, f.name, f.mtime);
          return { ...f, text, title: titleOf(text, f.name) };
        } catch (err: any) { errors.push(`${f.name}: ${err?.message || err}`); return null; }
      };
      for (const [bd, fs_] of groups) {
        const parts = (await Promise.all(fs_.map(read))).filter((p): p is InboxPart => !!p)
          .sort((a, b) => INBOX_CHANNELS.indexOf(a.ch) - INBOX_CHANNELS.indexOf(b.ch));
        if (!parts.length) continue;
        next.push(makeEntry(`b:${bd.bundle}`, bd.bundle, bd.bundle, bd.from || "", false, parts));
      }
      for (const f of singles) {
        const p = await read(f);
        if (!p || !p.text.trim()) continue;
        next.push(makeEntry(`f:${f.ch}/${f.name}`, p.title, null, f.from, f.direct, [p]));
      }
      next.sort((a, b) => b.at - a.at);
      entries = next;
      sent = await buildSent(base, bundles, listed);
      applyHandled();
      // 지금 목록에 있는 것만 읽음 기록에 남긴다
      const present = new Set(files.map(keyOf));
      readKeys = new Set([...readKeys].filter((k) => present.has(k)));
      writeJSON(readFile, [...readKeys]);
      listError = errors.length && !entries.length ? errors[0] : null;
      checkedAt = Date.now();
      // 본문을 못 읽은 지시서가 있으면 "없어졌다"고 보지 않는다
      readable = errors.length ? [] : prefs.channels.filter((c) => listed.has(c));
      tellEntries();
      notifyNew();
    } finally {
      loading = false;
      pushState();
    }
  }
  /** 보낸 것: 서버 묶음 기록 중 보낸 사람이 나인 것 + 이 PC 보낸 기록. 본문은 지금 서버에 있는 파일 */
  async function buildSent(base: string, bundles: Bundle[], listed: Map<InboxChannel, Array<{ name: string; mtime: string }>>): Promise<InboxEntry[]> {
    const me = myName();
    const mineB = bundles.filter((b) => (b.from || "").trim() === me && Date.now() - b.updatedAt < KEEP_MS);
    const groups: Array<{ bundle: Bundle | null; items: Array<{ ch: InboxChannel; name: string }> }> = [];
    const seen = new Set<string>();
    for (const b of mineB) {
      const items = b.items.filter((i) => isChannel(i.channel)).map((i) => ({ ch: i.channel as InboxChannel, name: i.name }));
      if (b.single) for (const i of items) groups.push({ bundle: null, items: [i] });
      else groups.push({ bundle: b, items });
      for (const i of items) seen.add(`${i.ch}/${i.name}`);
    }
    // 서버 기록에 없는 것(서버가 지웠거나 묶음 기록이 사라진 것)은 이 PC 기록으로. 같은 묶음 이름은 한 건으로 합친다
    const localB = new Map<string, { ch: InboxChannel; name: string }[]>();
    for (const x of sentLog) {
      if (seen.has(`${x.ch}/${x.name}`)) continue;
      if (x.bundle) localB.set(x.bundle, [...(localB.get(x.bundle) || []), { ch: x.ch, name: x.name }]);
      else groups.push({ bundle: null, items: [{ ch: x.ch, name: x.name }] });
    }
    const localBundleName = new Map<number, string>();
    for (const [bn, items] of localB) { localBundleName.set(groups.length, bn); groups.push({ bundle: null, items }); }
    // 받지 않는 채널도 목록을 읽어 파일 시각을 안다
    const need = [...new Set(groups.flatMap((g) => g.items.map((i) => i.ch)))].filter((ch) => !listed.has(ch));
    await Promise.all(need.map(async (ch) => { try { listed.set(ch, await listChannel(base, ch)); } catch { /* 이번엔 건너뛴다 */ } }));
    const out: InboxEntry[] = [];
    for (const [gi, g] of groups.entries()) {
      const parts: InboxPart[] = [];
      for (const i of g.items) {
        const f = listed.get(i.ch)?.find((x) => x.name === i.name);
        let got = false;
        if (f && Date.now() - Date.parse(f.mtime) < KEEP_MS) {
          try {
            const text = await readText(base, i.ch, f.name, f.mtime);
            if (text.trim()) { parts.push({ ch: i.ch, name: f.name, mtime: f.mtime, text, title: titleOf(text, f.name) }); got = true; }
          } catch { /* 지워졌거나 못 읽음 */ }
        }
        if (got) continue;
        // 서버에 없으면 보낼 때 적어 둔 본문으로 보여 준다
        const x = sentLog.find((l) => l.ch === i.ch && l.name === i.name);
        if (x?.text?.trim()) parts.push({ ch: i.ch, name: i.name, mtime: new Date(x.at).toISOString(), text: x.text, title: titleOf(x.text, i.name) });
      }
      if (!parts.length) continue;
      parts.sort((a, b) => INBOX_CHANNELS.indexOf(a.ch) - INBOX_CHANNELS.indexOf(b.ch));
      const b = g.bundle;
      const lb = localBundleName.get(gi);
      const e = b
        ? makeEntry(`s:b:${b.bundle}`, b.bundle, b.bundle, me, false, parts)
        : lb
        ? makeEntry(`s:b:${lb}`, lb, lb, me, false, parts)
        : makeEntry(`s:f:${parts[0].ch}/${parts[0].name}`, parts[0].title, null, me, false, parts);
      const log = sentLog.find((x) => parts.some((p) => p.ch === x.ch && p.name === x.name));
      const bd = b ?? mineB.find((x) => x.items.some((i) => i.channel === parts[0].ch && i.name === parts[0].name));
      e.unread = false;
      e.direct = !!bd?.toWho || !!log?.to.length;
      if (log?.to.length) e.to = log.to;
      out.push(e);
    }
    return out.sort((a, b) => b.at - a.at);
  }
  function makeEntry(id: string, title: string, bundle: string | null, from: string, direct: boolean, parts: InboxPart[]): InboxEntry {
    return {
      id, title, bundle, direct,
      from: from && !from.startsWith("/") ? from : "",
      at: Math.max(...parts.map((p) => Date.parse(p.mtime) || 0)),
      chs: [...new Set(parts.map((p) => p.ch))],
      parts,
      unread: parts.some((p) => !readKeys.has(keyOf(p))),
      handled: null,
    };
  }
  function notifyNew() {
    const fresh = entries.filter((e) => e.unread && !notifiedIds.has(`${e.id}@${e.at}`));
    notifiedIds = new Set(entries.filter((e) => e.unread).map((e) => `${e.id}@${e.at}`));
    if (firstLoad) { firstLoad = false; return; }
    for (const e of fresh) {
      const title = e.bundle ? `묶음 · ${e.title} (${e.parts.length}건)` : e.title;
      opts.send("inbox:event", { ev: "arrived", data: { id: e.id, title, from: e.from } });
      if (prefs.notify && Notification.isSupported()) {
        new Notification({ title: e.direct ? "나에게 온 지시서" : "새 지시서", body: `${title}${e.from ? ` · ${e.from}` : ""}` }).show();
      }
    }
  }

  // 소켓이 붙어 있어도 알림이 빠질 수 있다(죽은 연결 등) → 3분마다, 끊겼으면 1분마다 폴더를 본다
  setInterval(() => { if (conn === "online") void refresh(); }, 3 * 60_000).unref?.();
  setInterval(() => { if (conn !== "online" && httpBase()) void refresh(); }, 60_000).unref?.();

  // ── 동작 ──
  function markRead(id: string) {
    const e = entries.find((x) => x.id === id);
    if (!e || !e.unread) return;
    e.unread = false;
    markKeys(e.parts);
    pushState();
  }
  function markAllRead() {
    for (const e of entries) if (e.unread) { e.unread = false; markKeys(e.parts); }
    pushState();
  }

  const entryText = (e: InboxEntry) => e.bundle
    ? [`[묶음] ${e.bundle}${e.from ? ` · 보낸 사람 ${e.from}` : ""} · ${e.parts.map((p) => `${p.ch}/${p.name}`).join(", ")}`,
      ...e.parts.map((p) => `===== ${p.ch}: ${p.name} =====\n\n${p.text.trim()}`)].join("\n\n")
    : e.parts[0].text;

  function deliver(id: string, cardId: string, run: boolean): { ok: true } | { error: string } {
    const e = entries.find((x) => x.id === id);
    if (!e) return { error: "지시서를 찾지 못했습니다. 목록을 새로 고쳐 주세요" };
    const s = opts.listClaudeSessions().find((x) => x.cardId === cardId);
    if (!s) return { error: "그 Claude 세션이 닫혔습니다" };
    const top = prefs.prefix.trim().replaceAll("{채널}", e.chs.join(", "));
    const msg = top ? `${top}\n\n${entryText(e).trim()}` : entryText(e).trim();
    // 여러 줄을 한 덩어리로 넣으려고 붙여넣기(bracketed paste)로 보내고, Enter 는 따로 보낸다
    if (!opts.writeToTab(s.tabId, `\x1b[200~${msg.replace(/\r?\n/g, "\r")}\x1b[201~`)) return { error: "세션 터미널에 쓸 수 없습니다" };
    if (run) setTimeout(() => opts.writeToTab(s.tabId, "\r"), 300);
    recordHandled(e, run ? "run" : "put", s.cwd);
    return { ok: true };
  }

  /** 개인 AI 팀에 맡긴 지시서: 팀에는 "실행"으로만 보인다 (업무 내용·대화는 보내지 않는다) */
  function markDelegated(id: string, cwd: string): void {
    const e = entries.find((x) => x.id === id);
    if (e) recordHandled(e, "run", cwd);
  }

  function recordHandled(e: InboxEntry, how: "run" | "put", cwd: string): void {
    const done = e.parts.map((p) => ({ channel: p.ch, name: p.name, how }));
    if (conn === "hidden") void brief(async (bs) => { for (const d of done) bs.emit("inbox:done", d); await new Promise((r) => setTimeout(r, 300)); });
    else for (const d of done) sock?.emit("inbox:done", d);
    const h = { by: myName(), how, at: Date.now() };
    for (const p of e.parts) handled.set(`${p.ch}/${p.name}`, { channel: p.ch, name: p.name, ...h });
    e.handled = h;
    if (e.unread) { e.unread = false; markKeys(e.parts); }
    for (const ch of e.chs) prefs.lastCwdByChannel[ch] = cwd;
    savePrefs();
    pushState();
  }

  /** 아무 글이나 Claude 카드 입력칸에 (질문·답 탭의 "세션에 넣기") */
  function deliverText(cardId: string, text: string, run: boolean): { ok: true } | { error: string } {
    const s = opts.listClaudeSessions().find((x) => x.cardId === cardId);
    if (!s) return { error: "그 Claude 세션이 닫혔습니다" };
    const msg = String(text ?? "").trim();
    if (!msg) return { error: "넣을 내용이 없습니다" };
    if (!opts.writeToTab(s.tabId, `\x1b[200~${msg.replace(/\r?\n/g, "\r")}\x1b[201~`)) return { error: "세션 터미널에 쓸 수 없습니다" };
    if (run) setTimeout(() => opts.writeToTab(s.tabId, "\r"), 300);
    return { ok: true };
  }

  function sessions() {
    return opts.listClaudeSessions().filter((s) => !opts.isReviewer?.(s.cardId)).map((s) => ({ cardId: s.cardId, title: s.title, cwd: s.cwd, status: s.status }));
  }

  async function upload(req: { channels: string[]; name: string; text: string; to?: string[] }) {
    const chs = [...new Set(req.channels)].filter(isChannel);
    if (!chs.length) return { error: "채널을 하나 이상 고르세요" };
    const name = String(req.name || "").replace(/[\\/]/g, "-").trim();
    if (!name || /^\.\.?$/.test(name)) return { error: "파일 이름이 올바르지 않습니다" };
    const text = String(req.text ?? "");
    if (!text.trim()) return { error: "빈 파일은 보낼 수 없습니다" };
    if (Buffer.byteLength(text) > 1024 * 1024) return { error: "1MB 보다 큰 파일은 보낼 수 없습니다" };
    const to = Array.isArray(req.to) ? req.to.map(String).filter(Boolean) : [];
    const sent: string[] = [];
    const missed: string[] = [];
    const failed: string[] = [];
    for (const ch of chs) {
      const fileName = /\.md$/i.test(name) ? name : `${name}.md`;
      const r = await ack("upload", { channel: ch, name: fileName, text, ...(to.length ? { to } : {}), from: myName() });
      if (r?.error) { failed.push(`${ch}: ${r.error}`); continue; }
      markOwnSent(ch, fileName);
      for (const n of r?.sent || []) if (!sent.includes(n)) sent.push(n);
      for (const id of r?.missed || []) {
        const n = presence.find((p) => p.id === id)?.name || "나간 사람";
        if (!missed.includes(n)) missed.push(n);
      }
      logSent(ch, fileName, to.map((id) => presence.find((p) => p.id === id)?.name || id), text);
    }
    if (failed.length === chs.length) return { error: failed.join(" / ") };
    void refresh(); // 보낸 것 탭 (받지 않는 채널은 소켓 알림이 안 온다)
    return { ok: true as const, sent, missed, failed };
  }

  // ── Claude 카드의 MCP send_to_inbox ──
  // 그 세션 폴더 안의 .md, 또는 바로 쓴 내용(title+text)을 보낸다. 묶음(bundle+items)도 된다.
  // 폴더 밖·md 아닌 파일·1MB 넘는 것은 거절한다. 보내면 화면에 알려 사용자가 알게 한다. (Patchbay inboxFromSession 과 같은 규칙)
  async function sendFromSession(cwd: string, sessionName: string, body: any): Promise<{ result: string } | { error: string }> {
    if (!httpBase()) return { error: "수신함 서버가 설정되지 않았습니다. Drift 설정 › 수신함에서 서버를 먼저 설정해 달라고 사용자에게 알려 주세요." };
    const base = path.resolve(cwd || os.homedir());
    const readMd = (p: unknown): { name: string; text: string } | { error: string } => {
      const abs = path.resolve(base, String(p || ""));
      const rel = path.relative(base, abs);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { error: `이 세션 폴더 안의 파일만 보낼 수 있습니다: ${p}` };
      if (!/\.md$/i.test(abs)) return { error: `.md 파일만 보낼 수 있습니다: ${p}` };
      try {
        // 심볼릭 링크로 폴더 밖을 가리키는 것도 막는다
        const real = fs.realpathSync(abs);
        const realRel = path.relative(fs.realpathSync(base), real);
        if (realRel.startsWith("..") || path.isAbsolute(realRel)) return { error: `이 세션 폴더 안의 파일만 보낼 수 있습니다: ${p}` };
        if (fs.statSync(real).size > 1024 * 1024) return { error: `1MB 를 넘는 파일은 보낼 수 없습니다: ${p}` };
        return { name: path.basename(abs), text: fs.readFileSync(real, "utf8") };
      } catch (err: any) {
        return { error: `파일을 읽지 못했습니다: ${err?.message || err}` };
      }
    };
    const fromText = (title: unknown, text: unknown): { name: string; text: string } | { error: string } => {
      const t = String(title || "").replace(/[\\/:*?"<>|\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
      const b = String(text ?? "");
      if (!t) return { error: "바로 보낼 때는 title(제목)이 필요합니다." };
      if (!b.trim()) return { error: "보낼 내용(text)이 비었습니다." };
      if (Buffer.byteLength(b) > 1024 * 1024) return { error: "1MB 를 넘는 내용은 보낼 수 없습니다." };
      return { name: `${t}.md`, text: /^#\s/.test(b.trimStart()) ? b : `# ${t}\n\n${b}` };
    };
    const pick = (it: any) => (it?.text != null ? fromText(it.title, it.text) : readMd(it?.path));
    const announce = (name: string, chs: string[]) =>
      toast(`${sessionName} 세션이 ${name} 을(를) 수신함 ${chs.join(", ")} 에 보냈습니다`, "ok");

    // 묶음: 소켓 한 번으로. 받는 쪽에서 한 건으로 합쳐진다. 같은 이름을 하루 안에 다시 보내면 덧붙는다
    if (Array.isArray(body?.items) && body.items.length) {
      const bundle = String(body.bundle || "").trim();
      if (!bundle) return { error: "묶어 보낼 때는 bundle(묶음 이름)이 필요합니다." };
      if ([].concat(body.to || []).length) return { error: "묶음은 사람을 골라 보낼 수 없습니다. to 를 빼거나 낱개(channels)로 보내세요." };
      const items: Array<{ channel: string; name: string; text: string }> = [];
      for (const it of body.items) {
        if (!isChannel(it?.channel)) return { error: `channel 은 ${INBOX_CHANNELS.join(", ")} 중에서 고르세요: ${it?.channel}` };
        const f = pick(it);
        if ("error" in f) return f;
        items.push({ channel: it.channel, name: f.name, text: f.text });
      }
      const r = await ack("upload", { bundle, items, from: myName() });
      if (r?.error) return { error: `보내지 못했습니다. ${r.error}` };
      for (const i of items) { markOwnSent(i.channel, i.name); logSent(i.channel as InboxChannel, i.name, [], i.text, bundle); }
      void refresh();
      const list = items.map((i) => `${i.channel}/${i.name}`);
      announce(`묶음 "${bundle}"${r.appended ? " 추가" : ""}`, [...new Set(items.map((i) => i.channel))]);
      return { result: `묶음 "${bundle}" ${r.appended ? `에 덧붙였습니다(묶음 전체 ${r.total}건)` : "으로 보냈습니다"}: ${list.join(", ")}` };
    }

    const chs = [...new Set([].concat(body?.channels || []).map(String))].filter(isChannel);
    if (!chs.length) return { error: `channels 는 ${INBOX_CHANNELS.join(", ")} 중에서 고르세요.` };
    // 특정 사람에게만: 이름을 지금 접속자 목록에서 찾는다(나는 뺀다). 하나라도 못 찾으면 아무에게도 안 보낸다
    const toNames = [...new Set([].concat(body?.to || []).map((x) => String(x).trim()).filter(Boolean))];
    if (toNames.length && conn === "hidden") return { error: "수신함이 숨김 상태라 접속자 목록이 없어 사람을 골라 보낼 수 없습니다. to 를 빼고 채널로 보내거나, 사용자에게 숨김을 꺼 달라고 하세요." };
    const ids: string[] = [], unknown: string[] = [], twice: string[] = [];
    for (const nm of toNames) {
      const hit = presence.filter((x) => !x.mine && x.name === nm);
      if (hit.length === 1) ids.push(hit[0].id);
      else (hit.length ? twice : unknown).push(nm);
    }
    const others = () => presence.filter((x) => !x.mine).map((x) => x.name).join(", ") || "없음";
    if (unknown.length) return { error: `받을 사람을 접속자에서 찾지 못해 보내지 않았습니다: ${unknown.join(", ")}. 이름을 접속자 목록과 똑같이 쓰세요. 지금 접속자: ${others()}` };
    if (twice.length) return { error: `같은 이름의 접속자가 여럿이라 보내지 않았습니다: ${twice.join(", ")}.` };
    const f = pick(body);
    if ("error" in f) return f;
    const r = await upload({ channels: chs, name: f.name, text: f.text, ...(ids.length ? { to: ids } : {}) });
    if ("error" in r) return { error: `보내지 못했습니다. ${r.error}` };
    const done = chs.filter((c) => !r.failed.some((x) => x.startsWith(`${c}:`)));
    announce(f.name, done);
    const who = ids.length ? ` 받은 사람: ${r.sent.join(", ") || "없음"}.${r.missed.length ? ` 못 받은 사람(접속 안 함): ${r.missed.join(", ")}.` : ""}` : "";
    return { result: `${f.name} 을(를) 수신함 ${done.map((c) => `inbox/${c}/`).join(", ")} 에 보냈습니다.${who}${r.failed.length ? ` 실패: ${r.failed.join(" / ")}` : ""}` };
  }

  // ── 질문·답 (Patchbay 와 같은 서버 프로토콜: ask / question / claim / answer / qa:list) ──
  const answeringIds = new Set<string>();
  const qaSeen = new Set<string>();
  /** 내가(카드가) 물은 질문: 답을 기다리는 중이면 done, 아니면 늦게 온 답을 넣을 카드 */
  const qaWaits = new Map<string, { cardId: string | null; done?: (a: any) => void }>();
  const firstLine = (t: string) => (t || "").split("\n").map((l) => l.trim()).find(Boolean)?.replace(/[#*`>|]/g, "").slice(0, 80) ?? "";
  const QA_PROMPT = (q: { from: string; to: string; question: string }) =>
    `다른 팀(${q.from})이 ${q.to} 채널로 이 프로젝트에 대해 질문했습니다.\n`
    + "이 폴더의 코드를 읽고 사실대로 짧고 정확하게 답하세요. 파일 경로·API·필드 이름을 근거로 붙이고, 모르면 모른다고 하세요. 파일은 고치지 않습니다.\n\n"
    + `질문:\n${q.question}`;

  function upsertQa(x: Partial<QaItem> & { id: string }) {
    const i = qaItems.findIndex((q) => q.id === x.id);
    const base: QaItem = i >= 0 ? qaItems[i] : { id: x.id, to: "back", question: "", from: "", at: Date.now(), answer: null, by: null, answeredAt: null, mine: false, answering: false };
    const next = { ...base, ...Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) } as QaItem;
    if (i >= 0) qaItems[i] = next; else qaItems.unshift(next);
    // 최근 3일만
    qaItems = qaItems.filter((q) => Date.now() - q.at < KEEP_MS).sort((a, b) => b.at - a.at).slice(0, 200);
  }
  async function loadQa() {
    const r = await ack("qa:list", {}, 10_000);
    if (r?.error || !Array.isArray(r?.items)) { qaError = r?.error ? String(r.error) : "질문·답 기록이 없는 서버입니다"; pushState(); return; }
    qaError = null;
    for (const q of r.items) {
      if (!q?.id || !isChannel(q.to)) continue;
      upsertQa({
        id: String(q.id), to: q.to, question: String(q.question || ""), from: String(q.from || ""),
        at: Number(q.at) || Date.now(), answer: q.answer != null ? String(q.answer) : null,
        by: q.by != null ? String(q.by) : null, answeredAt: Number(q.answeredAt) || null,
      });
    }
    pushState();
  }

  async function onQuestion(q: any, mine: boolean) {
    if (!q?.id || !isChannel(q.to)) return;
    const id = String(q.id);
    // 채널 방과 전체 방에 둘 다 있으면 같은 질문이 두 번 온다
    if (qaSeen.has(`q${id}`)) return;
    qaSeen.add(`q${id}`);
    upsertQa({ id, to: q.to, question: String(q.question || ""), from: String(q.from || ""), at: Number(q.at) || Date.now(), mine: mine || undefined });
    pushState();
    if (mine) return;
    const folder = prefs.answerFolders.find((f) => f.channel === q.to && fs.existsSync(f.cwd));
    if (!folder) return;
    // 여러 PC 가 받으면 서버가 한 PC 에만 답하게 한다
    const claim = await ack("claim", { id }, 10_000);
    if (claim?.ok !== true) return;
    answeringIds.add(id);
    upsertQa({ id, answering: true });
    hello();
    pushState();
    toast(`${q.from || "다른 팀"} → ${q.to} 질문에 ${path.basename(folder.cwd)} 폴더로 답하는 중`);
    const r = await runClaudePrint({ prompt: QA_PROMPT({ from: String(q.from || "?"), to: q.to, question: String(q.question || "") }), cwd: folder.cwd, timeoutMs: 10 * 60_000, readOnlyTools: true });
    const text = r.ok ? r.text : `(자동 답변 실패: ${r.error === "claude_not_found" ? "이 PC 에서 claude 를 찾지 못했습니다" : r.error})`;
    const by = `${myName()} / ${path.basename(folder.cwd)}`;
    sock?.emit("answer", { id, text, by });
    answeringIds.delete(id);
    upsertQa({ id, answering: false, answer: text, by, answeredAt: Date.now() });
    hello();
    pushState();
    toast(r.ok ? `${q.to} 질문에 답했습니다 (${q.from || "?"})` : `${q.to} 질문에 답하지 못했습니다`, r.ok ? "ok" : "error");
  }

  function onAnswer(a: any) {
    if (!a?.id) return;
    const id = String(a.id);
    if (qaSeen.has(`a${id}`)) return;
    qaSeen.add(`a${id}`);
    upsertQa({
      id, answer: String(a.text ?? ""), by: a.by != null ? String(a.by) : null, answeredAt: Date.now(),
      ...(isChannel(a.to) ? { to: a.to } : {}), ...(a.question ? { question: String(a.question) } : {}), ...(a.from ? { from: String(a.from) } : {}),
    });
    pushState();
    const w = qaWaits.get(id);
    if (w) {
      qaWaits.delete(id);
      if (w.done) w.done(a);
      else if (w.cardId) void deliverLate(w.cardId, a);
      else toast(`${a.to} 채널에서 답이 왔습니다: ${firstLine(a.question || "")}`, "ok");
      return;
    }
    // 앱을 다시 켜서 기다림이 없을 때: 서버가 "이 PC 질문의 답" 이라고 표시한 것만, 질문한 카드를 이름으로 찾아 넣는다
    if (a.forYou) {
      const name = String(a.from || "").split(" / ").slice(1).join(" / ");
      const s = opts.listClaudeSessions().find((x) => x.title === name);
      if (s) void deliverLate(s.cardId, a);
    }
  }
  /** 늦게 온 답을 질문한 카드 입력칸에 넣고 실행한다. 카드가 일하는 중이면 끝날 때까지 기다린다(최대 30분) */
  async function deliverLate(cardId: string, a: any) {
    const head = `[${a.to} 채널 답변 · ${a.by || "알 수 없음"}] 아까 한 질문: ${firstLine(a.question || "")}`;
    const msg = `${head}\n\n${String(a.text ?? "").trim()}`;
    const until = Date.now() + 30 * 60_000;
    while (Date.now() < until) {
      const s = opts.listClaudeSessions().find((x) => x.cardId === cardId);
      if (!s) return;
      if (s.status !== "running") {
        if (opts.writeToTab(s.tabId, `\x1b[200~${msg.replace(/\r?\n/g, "\r")}\x1b[201~`)) setTimeout(() => opts.writeToTab(s.tabId, "\r"), 300);
        toast(`${a.to} 채널 답을 ${s.title} 세션에 넣었습니다`, "ok");
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  /** 질문하기. cardId 가 있으면(카드의 ask_channel) 답을 기다려 돌려주고, 늦으면 그 카드 입력칸에 넣는다 */
  async function askChannel(cardId: string | null, askerName: string, body: any): Promise<{ result: string; id?: string } | { error: string }> {
    const to = String(body?.channel || "");
    if (!isChannel(to)) return { error: `channel 은 ${INBOX_CHANNELS.join(", ")} 중에서 고르세요.` };
    const question = String(body?.question || "").trim();
    if (!question) return { error: "질문(question)이 비었습니다." };
    if (conn === "hidden") return { error: "수신함이 숨김 상태라 질문할 수 없습니다(답을 받으려면 서버에 붙어 있어야 합니다). 사용자에게 숨김을 꺼 달라고 하세요." };
    if (!sock?.connected) return { error: "수신함 서버에 연결되어 있지 않습니다" };
    const from = `${myName()} / ${askerName}`;
    const r = await ack("ask", { to, question, from });
    if (r?.error) return { error: String(r.error) };
    const id = String(r.id);
    qaSeen.add(`q${id}`);
    upsertQa({ id, to, question, from, at: Date.now(), mine: true });
    pushState();
    if (cardId) toast(`${askerName} 세션이 ${to} 채널에 질문했습니다. 답을 기다립니다`);
    if (r.listeners === 0) {
      qaWaits.set(id, { cardId });
      return { id, result: `지금 ${to} 채널에 답할 세션이 없어 서버에 맡겨 두었습니다(24시간). 그쪽에서 ${to} 를 답할 폴더로 정한 PC 가 켜지면 답해서 ${cardId ? "이 세션 입력칸에 넣어 드립니다" : "[질문·답] 탭에 보입니다"}.` };
    }
    if (!cardId) { qaWaits.set(id, { cardId: null }); return { id, result: `${to} 채널에 물었습니다. 답이 오면 [질문·답] 탭에 보입니다.` }; }
    const timeoutMs = Math.min(Math.max(Number(body?.timeout) || 300, 10), 1800) * 1000;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        qaWaits.set(id, { cardId });
        resolve({ id, result: `${timeoutMs / 1000}초 안에 ${to} 쪽 답이 오지 않았습니다. 답이 오면 이 세션 입력칸에 넣어 드립니다.` });
      }, timeoutMs);
      qaWaits.set(id, { cardId, done: (a) => { clearTimeout(timer); resolve({ id, result: `[${a.to} 답변 · ${a.by || "알 수 없음"}]\n${a.text}` }); } });
    });
  }

  async function setPrefs(next: Partial<InboxPrefs>) {
    const chsChanged = next.channels && next.channels.join() !== prefs.channels.join();
    const foldersChanged = Array.isArray(next.answerFolders);
    const hiddenChanged = typeof next.hidden === "boolean" && next.hidden !== prefs.hidden;
    prefs = {
      ...prefs,
      ...(typeof next.name === "string" ? { name: next.name.slice(0, 30) } : {}),
      ...(Array.isArray(next.channels) ? { channels: INBOX_CHANNELS.filter((c) => next.channels!.includes(c)) } : {}),
      ...(typeof next.prefix === "string" ? { prefix: next.prefix.slice(0, 2000) } : {}),
      ...(typeof next.notify === "boolean" ? { notify: next.notify } : {}),
      ...(typeof next.badge === "boolean" ? { badge: next.badge } : {}),
      ...(typeof next.hidden === "boolean" ? { hidden: next.hidden } : {}),
      ...(Array.isArray(next.answerFolders)
        ? { answerFolders: next.answerFolders.filter((f) => typeof f?.cwd === "string" && f.cwd.trim() && isChannel(f?.channel)).map((f) => ({ cwd: f.cwd, channel: f.channel })).slice(0, 20) }
        : {}),
    };
    savePrefs();
    subscribe();
    hello();
    pushState();
    if (foldersChanged) { subscribe(); hello(); }
    if (hiddenChanged) await connect();
    else if (chsChanged) await refresh();
  }

  /** version: 접속자 목록·서버에 보낼 버전. 비우면 Drift 앱 버전 */
  async function setServerConfig(url: string, token: string, version?: string) {
    const u = String(url || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(u)) return { error: "주소는 https:// 로 시작해야 합니다" };
    const prev = readJSON<any>(serverFile, null);
    let tokenEnc: string | null = typeof prev?.tokenEnc === "string" ? prev.tokenEnc : null;
    if (token && token.trim()) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return { error: "이 PC 에서는 토큰을 안전하게 저장할 수 없습니다" };
      tokenEnc = (await safeStorage.encryptStringAsync(token.trim())).toString("base64");
    }
    if (!tokenEnc) return { error: "토큰을 넣어 주세요" };
    const ver = String(version ?? "").trim().slice(0, 40);
    writeJSON(serverFile, { url: u, path: typeof prev?.path === "string" && prev.path ? prev.path : DEFAULT_SOCKET_PATH, tokenEnc, ...(ver ? { version: ver } : {}) });
    await connect();
    return { ok: true };
  }
  async function clearServerConfig() {
    try { fs.unlinkSync(serverFile); } catch { /* 없음 */ }
    await connect();
    return { ok: true };
  }

  void connect();

  return {
    state: snapshot,
    refresh: async () => { await refresh(); return snapshot(); },
    reconnect: connect,
    markRead, markAllRead, deliver, markDelegated, sessions, upload, sendFromSession, setPrefs, setServerConfig, clearServerConfig,
    askChannel, loadQa, deliverText,
    /** PoTomon 과 소켓 같이 쓰기 (potomon/service.ts SharedSocket) */
    shared: {
      get: () => (sock && runtime.url ? { sock, url: runtime.url } : null),
      /** 지금 서버 설정 (PoTomon 이 자기 소켓을 열 때도 이 값을 쓴다) */
      config: () => ({ ...runtime }),
      onChange: (cb: () => void) => { socketListeners.push(cb); },
      onConfigChange: (cb: () => void) => { configListeners.push(cb); },
      name: () => prefs.name.trim(),
      hidden: () => prefs.hidden,
      setHelloExtra: (extra: Record<string, unknown> | null) => { helloExtra = extra ?? {}; hello(); },
    },
  };
}

export type InboxService = ReturnType<typeof createInboxService>;

export function registerInboxIpc(ipcMain: Electron.IpcMain, svc: InboxService) {
  ipcMain.handle("inbox:state", () => svc.state());
  ipcMain.handle("inbox:refresh", () => svc.refresh());
  ipcMain.handle("inbox:reconnect", async () => { await svc.reconnect(); return svc.state(); });
  ipcMain.handle("inbox:mark-read", (_e, id: string) => svc.markRead(String(id)));
  ipcMain.handle("inbox:mark-all-read", () => svc.markAllRead());
  ipcMain.handle("inbox:mark-delegated", (_e, id: string, cwd: string) => svc.markDelegated(String(id), String(cwd)));
  ipcMain.handle("inbox:deliver", (_e, id: string, cardId: string, run: boolean) => svc.deliver(String(id), String(cardId), run === true));
  ipcMain.handle("inbox:sessions", () => svc.sessions());
  ipcMain.handle("inbox:upload", (_e, req: any) => svc.upload(req ?? {}));
  ipcMain.handle("inbox:set-prefs", (_e, p: any) => svc.setPrefs(p ?? {}));
  ipcMain.handle("inbox:config-set", (_e, url: string, token: string, version?: string) => svc.setServerConfig(url, token, version));
  ipcMain.handle("inbox:config-clear", () => svc.clearServerConfig());
  ipcMain.handle("inbox:ask", (_e, channel: string, question: string) => svc.askChannel(null, "수신함", { channel, question }));
  ipcMain.handle("inbox:deliver-text", (_e, cardId: string, text: string, run: boolean) => svc.deliverText(String(cardId), String(text ?? ""), run === true));
  ipcMain.handle("inbox:qa-refresh", async () => { await svc.loadQa(); return svc.state(); });
}
