// PoTomon 서비스 (메인 프로세스). Patchbay 의 potomon/ipc.js 를 옮겼다.
//   성장: companion(알·파티·도감·아이템·체육관·챔피언) + usage(Claude 로그의 토큰 → 성장). Patchbay 와 같은 규칙.
//   대전: 원격(socket.io /patchbay, ptm:* 프로토콜) + 이 PC 안의 AI 대전(야생·체육관·챔피언).
//   서버 설정은 수신함 설정(설정 › 수신함)을 따른다. 개발용으로 환경변수가 있으면 그것을 쓴다:
//     DRIFT_POTOMON_URL, DRIFT_POTOMON_PATH(기본 /wannassong/socket.io), DRIFT_POTOMON_TOKEN
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Notification, safeStorage } from "electron";
import { io, type Socket } from "socket.io-client";
import * as battle from "./battle";
import * as mega from "./mega";
import { createPokeAPI, collectNames, resolveName } from "./pokeapi";
import { createCompanion, EGG_TIERS, GYMS } from "./companion";
import { createUsageScanner, defaultRoots } from "./usage";
import { createRelay, buildFrames } from "./relay";
import { createAssets } from "./assets";
import {
  SCAN_INTERVAL_MS, CANDY_SHOW_MS, PLAN_LATE_MS, DAY_MS, LANG, EGG_LABEL, EGG_DESC, ITEM_INFO, NOT_SOLD,
  RARITY_KO, NATURE_KO, TYPE_KO, rewardText, fmtTokens, cleanPeek,
  BATTLE_HIDDEN_IPS,
} from "./data";

export type PotomonConfig = { url: string | null; path: string; token: string | null; version: string | null };

export function readConfig(env = process.env): PotomonConfig {
  return {
    url: env.DRIFT_POTOMON_URL || null,
    path: env.DRIFT_POTOMON_PATH || "/wannassong/socket.io",
    token: env.DRIFT_POTOMON_TOKEN || null,
    version: null,
  };
}

type ConnStatus = "offline" | "connecting" | "checking" | "online" | "error";

/** 수신함 소켓을 같이 쓰기 위한 연결 (main.ts 가 inbox/service.ts 와 이어 준다).
 *  같은 서버에 소켓을 두 개 붙이면 접속자 목록에 두 번 보이므로, 수신함이 붙어 있으면 그 소켓을 빌려 쓴다. */
export type SharedSocket = {
  /** 지금 수신함 소켓과 그 서버 주소 (숨김·미설정이면 null) */
  get: () => { sock: Socket; url: string } | null;
  /** 수신함 서버 설정 (주소·경로·토큰·버전). PoTomon 은 이 설정을 따른다 */
  config: () => PotomonConfig;
  /** 수신함 소켓이 바뀌면(새로 붙음·끊음·숨김) 부른다 */
  onChange: (cb: () => void) => void;
  /** 수신함 서버 설정이 바뀌면 부른다 */
  onConfigChange: (cb: () => void) => void;
  /** 수신함 이름 (설정 › 수신함). 비면 익명 */
  name: () => string;
  /** 수신함 숨김이면 PoTomon 도 참여하지 않는다 */
  hidden: () => boolean;
  /** 수신함 hello 에 PoTomon 표시를 얹는다. null = 뺀다 */
  setHelloExtra: (extra: Record<string, unknown> | null) => void;
};

/** 소켓에 건 이벤트만 기억했다가 한꺼번에 뗀다(빌린 소켓을 돌려줄 때). 나머지는 원래 소켓 그대로. */
function scopedSocket(s: Socket): { sock: Socket; detach: () => void } {
  const added: Array<[string, (...a: any[]) => void]> = [];
  const proxy: Socket = new Proxy(s, {
    get(t, k) {
      if (k === "on") return (ev: string, fn: (...a: any[]) => void) => { added.push([ev, fn]); t.on(ev, fn); return proxy; };
      const v = (t as any)[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { sock: proxy, detach: () => { for (const [ev, fn] of added) s.off(ev, fn); added.length = 0; } };
}

export function createPotomonService(opts: {
  dataDir: string;
  appVersion: string;
  send: (channel: string, payload: unknown) => void;
  config?: PotomonConfig;
  shared?: SharedSocket;
  /** 그림·이름을 받는 외부 연결. 설정에서 끄면 실패로 처리되고 캐시만 쓴다 */
  fetch?: typeof globalThis.fetch;
}) {
  const { appVersion, send } = opts;
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const dir = path.join(opts.dataDir, "potomon");
  fs.mkdirSync(path.join(dir, "sprites"), { recursive: true });

  // ── 서버 설정 ── 환경변수(개발용)가 있으면 그것을 쓰고, 없으면 수신함 설정을 따른다(설정 › 수신함).
  const envConfig: PotomonConfig = opts.config ?? readConfig();
  const DEFAULT_PATH = "/wannassong/socket.io";
  let runtime: PotomonConfig = { url: null, path: DEFAULT_PATH, token: null, version: null };
  /** Patchbay hello 등으로 보낼 클라 버전. 설정값이 있으면 그걸, 없으면 Drift 앱 버전. */
  const clientVersion = () => runtime.version || appVersion;
  function resolveConfig() {
    if (envConfig.url && envConfig.token) {
      runtime = { ...envConfig, version: envConfig.version ?? null };
      return;
    }
    const c = opts.shared?.config();
    if (c?.url && c.token) {
      runtime = { url: c.url, path: c.path || DEFAULT_PATH, token: c.token, version: c.version ?? null };
      return;
    }
    runtime = { url: null, path: DEFAULT_PATH, token: null, version: null };
  }

  // ── 데이터 ──
  const api = createPokeAPI({ fetch: fetchFn, cacheDir: path.join(dir, "pokeapi"), isMega: mega.isMega } as any);
  const assets = createAssets(api, fetchFn);
  const companion: any = createCompanion({ provider: api, path: path.join(dir, "companion-state.json"), keepsGraduate: true, mega } as any);
  const scanner = createUsageScanner({
    roots: defaultRoots({ env: process.env, homedir: os.homedir(), platform: process.platform }),
    cachePath: path.join(dir, "usage-cache.json"),
  } as any);

  // ── 설정: 숨김 모드(알림·사탕·상대 보기 요청을 끈다) ──
  const settingsPath = path.join(dir, "settings.json");
  const readJSON = (p: string, fallback: any) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
  let silentManual: boolean = readJSON(settingsPath, { silent: false }).silent === true;
  // 숨김 IP PC 인지: 이 PC 의 IPv4 주소 중 숨김 목록에 있는 것이 있으면 이 PC 에서는 게임을 쓰지 않는다. 주소는 매번 다시 본다(네트워크가 바뀔 수 있음)
  const pcHidden = (): boolean => Object.values(os.networkInterfaces()).flat()
    .some((a) => a && a.family === "IPv4" && !a.internal && BATTLE_HIDDEN_IPS.includes(a.address));
  const silentOn = (): boolean => silentManual || pcHidden();
  // Patchbay 와 같이 hello.potomon 으로 원격 대전·보기 목록에 오른다. 숨김 모드면 false.
  let helloName = "";
  const emitHello = () => {
    if (!sock?.connected) return;
    // 수신함 소켓을 빌려 쓰는 중이면 hello 는 수신함이 보낸다(이름·받는 채널 포함). PoTomon 표시만 얹는다
    if (detachShared) { opts.shared?.setHelloExtra({ potomon: !silentOn() }); return; }
    const name = (helloName || auth.name || "").trim().slice(0, 30)
      || (deviceKey ? anonymousName(deviceKey.pub) : "트레이너");
    sock.emit("hello", { name, version: clientVersion(), potomon: !silentOn() });
  };
  const setSilentPersist = (on: boolean) => {
    silentManual = on;
    fs.writeFileSync(settingsPath, JSON.stringify({ silent: on }));
    emitHello();
    pushState();
  };

  // ── 사용량 → 성장 (처음 켠 순간을 기준선으로, 그 뒤 늘어난 만큼만) ──
  const cursorPath = path.join(dir, "usage-cursor.json");
  const readCursor = (): number | null => {
    try { return JSON.parse(fs.readFileSync(cursorPath, "utf8")).lastGrowth ?? null; } catch { return null; }
  };
  const writeCursor = (lastGrowth: number) => {
    const tmp = `${cursorPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ lastGrowth }));
    fs.renameSync(tmp, cursorPath);
  };
  let scanning = false;
  async function scanOnce() {
    if (scanning) return;
    scanning = true;
    try {
      const { growthTokens: total } = await scanner.scan();
      const last = readCursor();
      if (last != null && total > last) await companion.applyUsage(total - last);
      else await companion.tick();
      if (last !== total) writeCursor(total);
    } catch (e) {
      console.error("potomon scan:", (e as Error).message);
    } finally {
      scanning = false;
    }
  }
  const scanTimer = setInterval(scanOnce, SCAN_INTERVAL_MS);
  scanTimer.unref?.();
  void scanOnce();

  // ── 알림 (성장 이벤트) — 숨김 모드면 끈다 ──
  const osNotify = (body: string) => {
    if (!silentOn() && Notification.isSupported()) new Notification({ title: "PoTomon", body, silent: true }).show();
  };
  const nameOf = (id: number) => companion.speciesName(id);
  companion.on("hatched", (e: any) => { emit("potomon:toast", `${nameOf(e.speciesID)} 알이 부화했어요!${e.shiny ? " ✨" : ""}`); osNotify(`알이 부화했어요! ${nameOf(e.speciesID)}${e.shiny ? " ✨" : ""}`); });
  companion.on("evolved", (e: any) => { emit("potomon:toast", `${nameOf(e.from)} → ${nameOf(e.to)} 진화!`); osNotify(`${nameOf(e.from)} → ${nameOf(e.to)} 진화!`); });
  companion.on("graduated", (e: any) => { emit("potomon:toast", `${nameOf(e.speciesID)} 졸업 → 도감에 보존!`); osNotify(`${nameOf(e.speciesID)} 졸업 → 도감에 보존!`); });

  // ── 연결·인증 상태 ──
  let sock: Socket | null = null;
  /** 수신함 소켓을 빌려 쓰는 중이면 그 이벤트를 떼는 함수 */
  let detachShared: (() => void) | null = null;
  let relay: ReturnType<typeof createRelay> | null = null;
  let connStatus: ConnStatus = "offline";
  let connError: string | null = null;
  let presence: any[] = [];
  let lives: any[] = [];
  // 기기 승인 상태 (Patchbay 와 같다): offline | checking | pending(승인 대기) | approved | revoked | error
  let auth: { id: string; status: string; admin: boolean; name: string } = { id: "", status: "offline", admin: false, name: "" };
  const canSpray = () => auth.admin && auth.status === "approved";

  // Only when it is needed: reading it can make the system ask the user for the key store.
  let deviceKeyP: ReturnType<typeof loadDeviceKey> | null = null;
  let deviceKey: { pub: string; priv: crypto.KeyObject } | null = null;
  let deviceID = "";

  const emit = (ev: string, data: unknown) => send("potomon:event", { ev, data });
  const pushState = () => emit("potomon:state", snapshot());
  companion.on("change", pushState);

  function setConn(next: ConnStatus, err: string | null = null) {
    connStatus = next;
    connError = err;
    pushState();
  }

  // 기기 키 (safeStorage 로 암호화. 예전 평문 파일은 같은 기기 ID 를 유지한 채 옮긴다. 암호화를 쓸 수 없으면 0600 평문)
  async function loadDeviceKey(): Promise<{ pub: string; priv: crypto.KeyObject }> {
    const keyPath = path.join(dir, "device-key.json");
    const encAvailable = await safeStorage.isAsyncEncryptionAvailable();
    const saveKey = async (pub: string, privPem: string) => {
      const body = encAvailable
        ? { v: 2, pub, privEnc: (await safeStorage.encryptStringAsync(privPem)).toString("base64") }
        : { v: 1, pub, priv: privPem };
      const tmp = `${keyPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
      fs.renameSync(tmp, keyPath);
    };
    if (fs.existsSync(keyPath)) {
      try {
        const j = JSON.parse(fs.readFileSync(keyPath, "utf8"));
        const pub = typeof j.pub === "string" ? j.pub : null;
        let privPem: string | null = null;
        if (typeof j.privEnc === "string") {
          if (encAvailable) {
            const r = await safeStorage.decryptStringAsync(Buffer.from(j.privEnc, "base64"));
            const plain: string = r.result;
            privPem = plain;
            if (r.shouldReEncrypt && pub) await saveKey(pub, plain);
          }
        } else if (typeof j.priv === "string") {
          const plain: string = j.priv;
          privPem = plain;
          if (encAvailable && pub) await saveKey(pub, plain);
        }
        if (pub && privPem) return { pub, priv: crypto.createPrivateKey(privPem) };
      } catch (e) {
        console.warn("potomon: 기기 키를 읽지 못해 새로 만듭니다", (e as Error).message);
      }
      // The key store is closed for now: the key stays for next time, this run uses one of its own.
      if (encAvailable) fs.renameSync(keyPath, `${keyPath}.bad-${Date.now()}`);
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const locked = !encAvailable && fs.existsSync(keyPath);
    const pub = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    if (!locked) await saveKey(pub, privPem);
    return { pub, priv: crypto.createPrivateKey(privPem) };
  }
  // 기기 키 해시 앞 4글자 (익명 이름용, 개인 정보 없음)
  const anonymousName = (pub: string) => `트레이너-${crypto.createHash("sha256").update(Buffer.from(pub, "base64")).digest("hex").slice(0, 4)}`;

  // 서버 응답을 8초까지 기다리는 요청
  const ask = (ev: string, data: unknown): Promise<any> =>
    new Promise((resolve) => {
      if (!sock?.connected) return resolve({ error: "서버에 연결되어 있지 않습니다" });
      sock.timeout(8000).emit(ev, data, (err: unknown, r: any) => resolve(err ? { error: "서버가 답하지 않습니다" } : r ?? { ok: true }));
    });

  async function authenticate(rawName: string) {
    const key = deviceKey ?? (deviceKey = await (deviceKeyP ??= loadDeviceKey()));
    deviceID = crypto.createHash("sha256").update(Buffer.from(key.pub, "base64")).digest("hex").slice(0, 16);
    const name = rawName.trim().slice(0, 30) || anonymousName(key.pub);
    helloName = name;
    auth = { ...auth, status: "checking", admin: false };
    setConn("checking");
    const k = await ask("ptm:key", { pub: key.pub });
    if (k.error || typeof k.nonce !== "string") { auth = { ...auth, status: "error" }; setConn("error", k.error ?? "인증 키를 받지 못했습니다"); return false; }
    const sig = crypto.sign(null, Buffer.from(k.nonce, "base64"), key.priv).toString("base64");
    const r = await ask("ptm:prove", { sig });
    if (r.error) { auth = { ...auth, status: "error" }; setConn("error", r.error); return false; }
    auth = { id: String(r.id), status: String(r.status), admin: r.admin === true, name: String(r.name ?? name) };
    // Patchbay mailHello 와 같이 potomon 플래그를 켠다. 없으면 상대·서버가 대전/보기 목록에서 뺀다.
    emitHello();
    return true;
  }

  async function connect(): Promise<{ ok: true } | { error: string }> {
    if (pcHidden()) return { error: "이 PC에서는 포켓몬 대전을 쓸 수 없어요" };
    resolveConfig();
    if (!runtime.url || !runtime.token) return { error: "설정 › 수신함에서 서버를 먼저 설정해 주세요" };
    if (sock) return { ok: true };
    const name = opts.shared?.name() ?? "";
    setConn("connecting");
    // 수신함이 같은 서버에 붙어 있으면 그 소켓을 빌린다(접속자 목록에 한 번만 보이게)
    const shared = opts.shared?.get();
    if (shared && shared.url.replace(/\/+$/, "") === runtime.url.replace(/\/+$/, "")) {
      const scoped = scopedSocket(shared.sock);
      sock = scoped.sock;
      detachShared = scoped.detach;
    } else {
      sock = io(runtime.url, {
        path: runtime.path,
        transports: ["websocket"],
        extraHeaders: { Authorization: `Bearer ${runtime.token}` },
        reconnectionDelayMax: 60_000,
      });
    }
    relay = createRelay(sock, { ...battle } as any, relayNotify);

    const onConnect = async () => {
      const ok = await authenticate(name);
      if (ok) {
        setConn("online");
        const lv = await ask("ptm:lives", {});
        if (Array.isArray(lv?.matches)) { lives = lv.matches; pushState(); }
      }
    };
    sock.on("connect", onConnect);
    // 빌린 소켓이 이미 붙어 있으면 connect 가 다시 오지 않는다 → 바로 인증
    if (detachShared && sock.connected) void onConnect();
    sock.on("presence", (list: any[]) => {
      presence = (Array.isArray(list) ? list : []).map((p) => ({ ...p, mine: p.id === sock?.id }));
      pushState();
    });
    // 서버가 보낸 사탕(관리자가 뿌림) — 숨김 모드면 띄우지 않는다
    sock.on("ptm:candy", (m: any) => showCandy(m?.id));
    // 상대가 내 PoTomon 을 보자고 함 — 숨김 모드면 거절
    sock.on("ptm:peek", (_m: unknown, cb: Function) => {
      if (typeof cb !== "function") return;
      if (silentOn()) return cb({ error: "볼 수 없는 PC입니다" });
      try { cb(peekSummary()); } catch { cb({ error: "정보를 만들지 못했습니다" }); }
    });
    sock.on("ptm:peeked", (m: any) => peekWaits.get(m?.req)?.(m.data));
    sock.on("ptm:auth", (a: any) => {
      if (a?.id === deviceID) { auth = { id: deviceID, status: String(a.status), admin: a.admin === true, name: String(a.name ?? "") }; pushState(); }
    });
    sock.on("ptm:devices-changed", () => emit("potomon:devices-changed", null));
    sock.on("connect_error", (e: Error) => setConn("error", e.message));
    sock.on("disconnect", () => {
      presence = [];
      auth = { ...auth, status: "offline", admin: false };
      setConn("offline");
    });
    return { ok: true };
  }

  function disconnect() {
    if (!sock) return { ok: true };
    if (detachShared) {
      // 빌린 소켓은 닫지 않고 내가 건 이벤트만 뗀다
      detachShared();
      detachShared = null;
      opts.shared?.setHelloExtra(null);
    } else {
      sock.close();
    }
    sock = null;
    relay = null;
    presence = [];
    auth = { ...auth, status: "offline", admin: false };
    setConn("offline");
    return { ok: true };
  }

  // 원격 대전 결과 → 전적 (끊김·시간초과 제외). Patchbay relayNotify 와 같다
  function relayNotify(ev: string, data: any) {
    // 진행 중인 대전 목록: potomon:state 스냅샷이 옛 값으로 덮어쓰지 않도록 여기서도 갱신한다
    if (ev === "potomon:live") lives = Array.isArray(data) ? data : [];
    if (ev === "potomon:battle" && data?.over && !data.dropped && !data.watch) {
      companion.recordBattle(data.winner == null ? null : data.winner === data.side);
    }
    // 도전 수신(탭 밖에서도 알리기). null 은 취소·만료·응답 후 배너 제거용이라 알림 안 띄움
    if (ev === "potomon:invite" && data) {
      osNotify(`${data.fromName ?? "상대"} 님이 대전을 신청했어요`);
    }
    emit(ev, data);
  }

  // ── 대전 팀 = 파티에서 배틀 표시를 켠 개체 (최대 3, 앞이 선봉) ──
  const myTeam = () => companion.battleTeam();

  // ── AI 대전 (야생·체육관·챔피언). 이 PC 에서 바로 시뮬레이션하고 결과를 원격 대전과 같은 모양으로 보낸다 ──
  let localSeq = 0;
  async function localBattle(kind: "wild" | "gym"): Promise<any> {
    const live = relay?.state();
    if (live && !live.watch && !live.over) return { error: "대전 중입니다" };
    const team = await myTeam();
    if (!team.length) return { error: "출전할 포켓몬이 없습니다(파티에서 배틀 표시를 켜세요)" };
    let mine = team;
    let foe: any[];
    let foeName: string;
    let gym: any = null;
    let champ = false;
    if (kind === "wild") {
      mine = team.slice(0, 1); // 야생은 선봉 1마리
      foe = [await companion.wildCard(mine[0].level)];
      const names = await api.species(foe[0].speciesID).then((sp: any) => collectNames(sp.names)).catch(() => null);
      foeName = `야생 ${names ? resolveName(names, LANG) : `#${foe[0].speciesID}`}`;
    } else if (companion.championOpen) {
      champ = true;
      foe = await companion.championTeam();
      foeName = `챔피언 리그 Lv.${companion.championLevel}`;
    } else {
      gym = companion.nextGym;
      foe = await companion.gymTeam(gym);
      foeName = `${gym.id}번 체육관 관장 (${TYPE_KO[gym.type] ?? gym.type})`;
    }
    const r: any = battle.simulate(mine, foe, crypto.randomBytes(8).readBigUInt64BE());
    const won = r.winner == null ? null : r.winner === "a";
    let note: string | null = null;
    if (won && kind === "wild") {
      const t = companion.recordWildWin();
      note = t ? `💰 ${fmtTokens(t)} 토큰을 얻었어요 (오늘 ${companion.wildRewardsLeft}번 더)` : "오늘 야생 보상은 다 받았어요";
    } else if (won && champ) {
      const rw = companion.recordChampionWin();
      note = `👑 챔피언 리그 승리! 다음 도전 Lv.${companion.championLevel}${rw ? ` · ${rewardText(rw)}` : " (보상은 하루 한 번)"}`;
    } else if (won && gym) {
      const rw = companion.recordGymWin(gym.id);
      if (rw) note = `🏅 ${gym.id}번째 배지! ${rewardText(rw)}`;
    }
    emit("potomon:battle", {
      id: `local-${++localSeq}`, side: "a", watch: false, local: true, names: { a: "나", b: foeName }, foeName,
      events: r.events, winner: r.winner, over: true, dropped: null, turn: 0, waiting: false, moves: [],
      frames: buildLocalFrames(mine, foe, r.events),
      note,
      species: { a: mine.map((c: any) => c.speciesID), b: foe.map((c: any) => c.speciesID) },
    });
    return { ok: true };
  }
  function buildLocalFrames(mine: any[], foe: any[], events: any[]) {
    const rs = { state: battle.createReplayState(mine, foe), frames: [] as any[] };
    return buildFrames(battle, rs, events);
  }

  // ── 사탕 뿌리기 (관리자가 뿌리면 접속자 모두에게 뜨고, 45초 안에 눌러 1개씩 줍는다) ──
  const candies = new Map<string, ReturnType<typeof setTimeout>>();
  const seenCandies = new Set<string>();
  function showCandy(id: unknown) {
    if (silentOn() || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || seenCandies.has(id)) return;
    seenCandies.add(id);
    candies.set(id, setTimeout(() => { candies.delete(id); emit("potomon:candy", { id, gone: true }); }, CANDY_SHOW_MS));
    emit("potomon:candy", { id, ms: CANDY_SHOW_MS });
  }
  function claimCandy(id: string) {
    if (!candies.has(id)) return { error: "사탕이 사라졌어요" };
    clearTimeout(candies.get(id));
    candies.delete(id);
    companion.grantItem("rareCandy", 1);
    emit("potomon:candy", { id, gone: true });
    return { ok: true, count: companion.itemCount("rareCandy") };
  }

  // ── 상대 PoTomon 보기 (ptm:peek 로 요청하고 ptm:peeked 로 답을 받는다) ──
  const peekWaits = new Map<string, (r: any) => void>();
  const peekSummary = () => {
    const party = companion.party.map((p: any) => p.fighter).filter(Boolean);
    return {
      egg: !companion.party[0]?.fighter,
      party: party.map((f: any) => ({
        name: nameOf(f.speciesID) || nameOf(f.megaID ?? f.speciesID) || "?",
        spriteID: f.megaID ?? f.speciesID,
        shiny: !!f.shiny,
        level: f.profile?.level ?? 1,
        moves: (Array.isArray(f.profile?.moves) ? f.profile.moves : [])
          .map((m: any) => (typeof m === "string" ? m : String(m?.name ?? "")))
          .filter(Boolean),
      })),
      badges: companion.gymBadges ?? companion.state.gymBadges ?? 0,
      championWins: companion.state.championWins ?? 0,
      wins: companion.state.battleWins ?? 0,
      losses: companion.state.battleLosses ?? 0,
      dex: companion.dexEntries?.length ?? 0,
    };
  };
  /** 원격 대전·보기·관전: 승인된 기기만 (Patchbay 와 동일) */
  const requireRemote = (): { error: string } | null => {
    if (!sock?.connected || connStatus !== "online") return { error: "서버에 연결되어 있지 않습니다" };
    const id = auth.id || deviceID;
    if (auth.status === "pending") {
      return { error: `기기 승인 대기 중이에요. 관리자에게 기기 번호 ${id} 를 알려 주세요` };
    }
    if (auth.status === "revoked") return { error: "승인이 취소된 기기예요. 관리자에게 다시 승인을 요청하세요" };
    if (auth.status !== "approved") return { error: "승인된 기기에서만 할 수 있어요" };
    return null;
  };
  async function peek(to: string) {
    const gate = requireRemote();
    if (gate) return gate;
    if (!to) return { error: "상대를 고르세요" };
    const req = crypto.randomUUID();
    const r: any = await new Promise((resolve) => {
      const timer = setTimeout(() => { peekWaits.delete(req); resolve({ error: "서버가 답하지 않습니다" }); }, 8000);
      peekWaits.set(req, (d) => { clearTimeout(timer); peekWaits.delete(req); resolve(d); });
      sock!.emit("ptm:peek", { to: String(to), req });
    });
    const d: any = cleanPeek(r);
    if (!d.error) for (const f of d.party ?? []) f.types = await api.pokemonDetails(f.spriteID).then((x: any) => x.types).catch(() => []);
    return d;
  }

  // ── 관리자 기기 기능 (관리자 + 승인된 기기만) ──
  const planPath = path.join(dir, "spray-plans.json");
  let sprayPlans: { id: string; at: number; daily: boolean }[] = readJSON(planPath, []).filter((x: any) => typeof x?.id === "string" && Number.isFinite(x.at));
  const savePlans = () => {
    sprayPlans.sort((a, b) => a.at - b.at);
    fs.writeFileSync(planPath, JSON.stringify(sprayPlans));
    pushState();
  };
  const spray = () => (canSpray() ? ask("ptm:spray", {}) : { error: "사탕을 뿌릴 수 없는 PC입니다" });
  let planBusy = false;
  async function runPlans() {
    if (!canSpray() || planBusy) return;
    planBusy = true;
    try {
      let changed = false;
      for (const plan of sprayPlans.filter((x) => x.at <= Date.now())) {
        const late = Date.now() - plan.at > PLAN_LATE_MS;
        if (!late) {
          if (!sock?.connected) continue; // 붙으면 다음 확인 때 뿌린다
          const r = await spray();
          osNotify(r.error ? `🍬 예약한 사탕을 뿌리지 못했어요: ${r.error}` : `🍬 예약한 사탕을 ${r.to ?? 0}명에게 뿌렸어요`);
        }
        if (plan.daily) while (plan.at <= Date.now()) plan.at += DAY_MS;
        else sprayPlans = sprayPlans.filter((x) => x !== plan);
        changed = true;
      }
      if (changed) savePlans();
    } finally {
      planBusy = false;
    }
  }
  const planTimer = setInterval(runPlans, 30_000);
  planTimer.unref?.();

  // ── 화면 상태 ──
  function fighterView(f: any) {
    return {
      id: f.id,
      name: nameOf(f.megaID ?? f.speciesID),
      speciesID: f.speciesID,
      spriteID: f.megaID ?? f.speciesID,
      shiny: !!f.shiny,
      level: f.profile.level,
      moves: f.profile.moves.map((m: any) => m.name),
      customized: f.profile.movesCustomized === true,
      isActive: !!f.isActive,
      ivs: f.profile.ivs ? { ...f.profile.ivs } : null,
      natureId: f.nature ?? null,
      statOverride: f.profile.statOverride ? { ...f.profile.statOverride } : null,
    };
  }
  function companionView() {
    const a = companion.state.active;
    const nextGym = companion.nextGym;
    return {
      balance: companion.balance,
      canBattle: companion.battleFighters.length > 0,
      active: a
        ? {
          name: nameOf(companion.currentSpeciesID),
          speciesID: companion.currentSpeciesID,
          spriteID: companion.currentMegaID ?? companion.currentSpeciesID,
          shiny: !!a.isShiny,
          level: a.profile?.level ?? null,
          graduated: !!a.graduated,
          nature: NATURE_KO[a.nature] ?? null,
          rarity: RARITY_KO[a.rarity] ?? null,
          stageLabel: a.graduated ? "졸업 · 계속 함께해요" : `${a.stageIndex + 1} / ${a.totalForms}단계`,
          progress: companion.progress,
        }
        : null,
      egg: a ? null : {
        tier: EGG_LABEL[String(companion.state.eggTier)] ?? "보통 알",
        progress: companion.eggProgress,
      },
      eggs: EGG_TIERS.map((tier: any) => ({
        tier, label: EGG_LABEL[String(tier)], desc: EGG_DESC[String(tier)], price: companion.eggPrice(tier), canBuy: companion.canBuyEgg(tier),
      })),
      party: companion.party.filter((p: any) => p.fighter).map((p: any) => ({
        key: p.key, ...fighterView(p.fighter), main: p.key === "main",
        battle: companion.isShown(p.key, "battle"),
      })),
      partners: companion.partnerCandidates.map((f: any) => ({ id: f.id, name: nameOf(f.megaID ?? f.speciesID), level: f.profile.level })),
      storedCount: companion.storedFighters.length,
      items: Object.entries(ITEM_INFO).map(([kind, info]) => ({
        kind, label: info.label, emoji: info.emoji, desc: info.desc, count: companion.itemCount(kind),
        price: NOT_SOLD.has(kind) ? null : companion.price(kind),
        canBuy: !NOT_SOLD.has(kind) && companion.canBuy(kind),
      })),
      record: {
        wins: companion.state.battleWins, losses: companion.state.battleLosses,
        badges: companion.state.gymBadges, gyms: GYMS.length,
        nextGym: companion.state.gymBadges < GYMS.length ? { id: nextGym.id, type: TYPE_KO[nextGym.type] ?? nextGym.type, level: nextGym.level } : null,
        championOpen: companion.championOpen, championLevel: companion.championLevel,
        championWins: companion.state.championWins, championRewardReady: companion.championRewardReady,
        wildLeft: companion.wildRewardsLeft, wildReward: companion.wildReward,
      },
      dex: companion.dexEntries.map((e: any) => ({
        id: e.id, speciesID: e.finalID, name: nameOf(e.finalID), rarity: RARITY_KO[e.rarity] ?? e.rarity,
        shiny: !!e.isShiny, nature: NATURE_KO[e.nature] ?? null,
        kind: e.releasedAt !== undefined ? "놓아줌" : e.storedMon ? "보관" : "졸업",
      })),
    };
  }
  function snapshot() {
    return {
      conn: { status: connStatus, error: connError },
      auth, canSpray: canSpray(), silent: silentManual, pcHidden: pcHidden(),
      presence, lives,
      battle: relay?.state() ?? null,
      configured: !!(runtime.url && runtime.token),
      inboxHidden: opts.shared?.hidden() ?? false,
      companion: companionView(),
      sprayPlans: canSpray() ? sprayPlans : [],
    };
  }

  // ── 화면에서 부르는 동작 (이름표에 있는 것만 허용) ──
  const ACTS: Record<string, (...args: any[]) => any> = {
    setTeam: (ids: string[]) => { companion.setTeam(Array.isArray(ids) ? ids.map(String) : []); return { ok: true }; },
    makeMain: (id: string) => (companion.makeMain(String(id)) ? { ok: true } : { error: "메인으로 바꿀 수 없습니다" }),
    returnToEgg: () => (companion.returnToEgg() ? { ok: true } : { error: "지금은 알로 돌아갈 수 없어요" }),
    setInTeam: (key: string, on: boolean) => {
      if (on && !companion.isShown(String(key), "battle") && companion.battleFighters.length >= 3) return { error: "대전 팀은 최대 3마리입니다" };
      companion.setShown(String(key), "battle", on === true);
      return { ok: true };
    },
    cheatSetSpecies: async (speciesID: number) => {
      const ok = await companion.cheatSetSpecies(speciesID);
      return ok ? { ok: true } : { error: "그 번호의 포켓몬을 불러오지 못했어요 (1~1025)" };
    },
    cheatAdd: async (speciesID: number) => {
      const ok = await companion.cheatAdd(speciesID);
      return ok ? { ok: true } : { error: "그 번호의 포켓몬을 추가하지 못했어요 (1~1025)" };
    },
    cheatRelease: (fighterID: string) => {
      const ok = companion.cheatRelease(String(fighterID || "main"));
      return ok ? { ok: true } : { error: "놓아줄 포켓몬을 찾지 못했어요" };
    },
    cheatEdit: (fighterID: string, patch: any) => {
      const ok = companion.cheatEdit(String(fighterID || "main"), patch && typeof patch === "object" ? patch : {});
      return ok ? { ok: true } : { error: "대상을 찾지 못했어요" };
    },
    buyEgg: (tier: string | null) => (EGG_TIERS.includes(tier as any) && companion.buyEgg(tier) ? { ok: true } : { error: "토큰이 부족하거나 지금은 살 수 없습니다" }),
    buyItem: (kind: string, count = 1) => {
      if (!ITEM_INFO[kind] || NOT_SOLD.has(kind) || !Number.isInteger(count) || count < 1) return { error: "살 수 없는 물건입니다" };
      return companion.buy(kind, count) ? { ok: true } : { error: "토큰이 부족합니다" };
    },
    useCandy: (count = 1) => {
      const r = companion.useRareCandy(Number.isInteger(count) ? count : 1);
      return r === "unavailable" || !r ? { error: "지금은 사탕을 쓸 수 없어요" } : { ok: true };
    },
    useMint: () => {
      const n = companion.useMint();
      return n ? { ok: true, nature: NATURE_KO[n] ?? n } : { error: "지금은 민트를 쓸 수 없어요" };
    },
    learnable: (id: string) => companion.learnableMoves(String(id)),
    teach: (id: string, move: string, slot: number | null) =>
      companion.teachMove(String(id), String(move), Number.isInteger(slot) ? slot : null).then((ok: boolean) => (ok ? { ok: true } : { error: "기술을 가르칠 수 없어요" })),
    resetMoves: (id: string) => companion.resetMoves(String(id)).then((ok: boolean) => (ok ? { ok: true } : { error: "되돌릴 기술이 없어요" })),
    wild: () => localBattle("wild"),
    gym: () => localBattle("gym"),
    watch: async (id: string) => {
      const gate = requireRemote();
      if (gate) return gate;
      if (!relay) return { error: "서버에 연결되어 있지 않습니다" };
      return relay.watch(String(id));
    },
    moveNames: () => api.moveNamesKo(),
    speciesNames: async (ids: number[]) => {
      const out: Record<number, string> = {};
      for (const id of (Array.isArray(ids) ? ids : []).filter((x) => Number.isInteger(x) && x > 0 && x <= 1025).slice(0, 12)) {
        out[id] = (await speciesName(id)) ?? `#${id}`;
      }
      return out;
    },
    peek: (to: string) => peek(to),
    devices: () => (canSpray() ? ask("ptm:devices", {}) : { error: "관리자 기기만 볼 수 있습니다" }),
    approveDevice: (id: string, name: string) => (canSpray() ? ask("ptm:approve", { id: String(id), name: String(name ?? "").slice(0, 30) }) : { error: "관리자 기기만 할 수 있습니다" }),
    revokeDevice: (id: string) => (canSpray() ? ask("ptm:revoke", { id: String(id) }) : { error: "관리자 기기만 할 수 있습니다" }),
    forgetDevice: (id: string) => (canSpray() ? ask("ptm:forget", { id: String(id) }) : { error: "관리자 기기만 할 수 있습니다" }),
    spray: () => spray(),
    claimCandy: (id: string) => claimCandy(String(id)),
    addSprayPlan: (at: number, daily: boolean) => {
      if (!canSpray()) return { error: "사탕을 뿌릴 수 없는 PC입니다" };
      if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 60 * DAY_MS) return { error: "지금 이후 60일 안의 시간을 고르세요" };
      if (sprayPlans.length >= 20) return { error: "예약은 20개까지입니다" };
      sprayPlans.push({ id: crypto.randomUUID(), at: Math.floor(at), daily: daily === true });
      savePlans();
      return { ok: true };
    },
    removeSprayPlan: (id: string) => { sprayPlans = sprayPlans.filter((x) => x.id !== String(id)); savePlans(); return { ok: true }; },
    setSilent: (on: boolean) => { setSilentPersist(on === true); return { ok: true }; },
    surrender: () => relay?.surrender(),
    leave: () => relay?.leave(),
    challenge: async (to: string, foeName: string) => {
      const gate = requireRemote();
      if (gate) return gate;
      if (!relay) return { error: "서버에 연결되어 있지 않습니다" };
      try {
        const team = await myTeam();
        if (!team.length) return { error: "출전할 포켓몬이 없습니다(내 포켓몬에서 대전 팀에 넣어 주세요)" };
        return await relay.challenge(String(to), String(foeName ?? ""), team);
      } catch { return { error: "내 포켓몬 정보를 불러오지 못했습니다(네트워크)" }; }
    },
    respond: async (accept: boolean) => {
      if (!relay) return { error: "서버에 연결되어 있지 않습니다" };
      try {
        if (accept) {
          const gate = requireRemote();
          if (gate) {
            await relay.respond(false, null);
            return gate;
          }
        }
        const team = accept ? await myTeam() : null;
        if (accept && !team?.length) {
          await relay.respond(false, null);
          return { error: "출전할 포켓몬이 없습니다(내 포켓몬에서 대전 팀에 넣어 주세요)" };
        }
        return await relay.respond(!!accept, team);
      } catch { return relay.respond(false, null); }
    },
    chat: (text: string) => relay?.chat(text, auth.name || "나"),
  };
  async function speciesName(id: number): Promise<string | null> {
    return assets.speciesName(id);
  }

  resolveConfig();
  // 수신함 서버 설정이 바뀌면 화면의 "설정됨" 상태를 다시 그린다(붙어 있으면 아래 onChange 가 다시 붙인다)
  opts.shared?.onConfigChange(() => { resolveConfig(); pushState(); });
  // 따로 접속하지 않는다: 수신함 소켓이 붙어 있으면 그 소켓으로 바로 참여하고, 수신함이 숨김·미설정이면 빠진다.
  // (개발용 환경변수 서버만 자기 소켓을 연다)
  function autoJoin() {
    if (sock) disconnect();
    if (pcHidden()) return;
    if ((envConfig.url && envConfig.token) || opts.shared?.get()) void connect();
  }
  opts.shared?.onChange(autoJoin);
  autoJoin();

  return {
    snapshot,
    pcHidden,
    /** 화면 이름표에 있는 동작만 실행한다 */
    async act(name: string, args: unknown[]): Promise<any> {
      if (!Object.hasOwn(ACTS, name)) return { error: "없는 동작입니다" };
      try { return await ACTS[name](...(args as any[])); }
      catch (e) { return { error: (e as Error).message || "처리하지 못했습니다" }; }
    },
    sprite: (id: number, shiny: boolean, back: boolean) => assets.sprite(Number(id), !!shiny, !!back),
    speciesName,
    choose: (move: number) => relay?.choose(move),
    chatLine: (text: string) => relay?.chat(text, auth.name || "나"),
    peek,
    scanNow: scanOnce,
  };
}

export type PotomonService = ReturnType<typeof createPotomonService>;

// 렌더러 요청을 서비스에 연결한다 (main.ts 에서 한 번 부른다)
export function registerPotomonIpc(ipcMain: { handle: Function; on: Function }, svc: PotomonService) {
  ipcMain.handle("potomon:state", () => svc.snapshot());
  ipcMain.handle("potomon:hidden-pc", () => svc.pcHidden());
  ipcMain.handle("potomon:act", async (_e: unknown, name: string, ...args: unknown[]) => {
    try { return await svc.act(String(name), args); }
    catch (e) { return { error: (e as Error).message || "처리하지 못했습니다" }; }
  });
  ipcMain.handle("potomon:sprite", (_e: unknown, id: number, shiny: boolean, back: boolean) => svc.sprite(id, shiny, back));
  ipcMain.handle("potomon:species-name", (_e: unknown, id: number) => svc.speciesName(id));
  ipcMain.on("potomon:choose", (_e: unknown, move: number) => svc.choose(move));
  ipcMain.on("potomon:chat", (_e: unknown, text: string) => svc.chatLine(text));
  ipcMain.on("potomon:surrender", () => svc.act("surrender", []));
  ipcMain.on("potomon:leave", () => svc.act("leave", []));
}
