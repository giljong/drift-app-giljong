/** The phone link: what both ends agree on. The Android app has the same names in Kotlin (apps/mobile). */

export const LINK_PROTOCOL = 1;
export const LINK_PORT = 47830;

/** What a paired phone may do. */
export const LEVELS = ["view", "answer", "full"] as const;
export type Level = (typeof LEVELS)[number];

/** Every command a phone can send, and the least level it needs. Nothing else is reachable. */
export const COMMANDS = {
  seen: "answer",
  decide: "answer",
  pause: "answer",
  create: "full",
  instruct: "full",
  act: "full",
  edit: "full",
  handoff: "full",
  propose: "full",
  share: "full",
  memory: "full",
  /** Make a task of an issue of another service, and report there. */
  issue: "full",
  report: "full",
} as const satisfies Record<string, Level>;
export type Command = keyof typeof COMMANDS;
export const mayDo = (level: Level, c: Command): boolean => LEVELS.indexOf(level) >= LEVELS.indexOf(COMMANDS[c]);

/** Actions on a task the phone offers; the rest (opening a terminal, for example) needs the computer. */
export const PHONE_ACTIONS = ["pause", "resume", "cancel", "retry", "start", "worktree", "over", "first", "recheck", "fix", "accept", "archive", "unarchive", "wait", "server-start", "server-stop", "tidy"] as const;
export type PhoneAction = (typeof PHONE_ACTIONS)[number];

export type AlertKind = "done" | "failed" | "needsUser" | "handoff" | "origin" | "qa" | "limit" | "approval" | "question";
/** Something worth a notification. `n` counts up, so a phone that was away knows what it missed. */
export type Alert = { n: number; at: number; kind: AlertKind; taskId: string; title: string; text: string; folder: string };

/** Only addresses of the own network, a VPN such as Tailscale, or this computer. */
export function isOwnNetwork(address: string): boolean {
  const a = address.replace(/^::ffff:/i, "").toLowerCase();
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (!m) return a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  const [x, y] = [Number(m[1]), Number(m[2])];
  return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y < 32) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y < 128);
}

/** An address of a private network such as Tailscale: it works wherever both devices are. */
export const isPrivateNet = (address: string): boolean => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);

export type PairingInfo = { addresses: string[]; pin: string; code: string; name: string; /** Stays when the key is another one: the phone sees that it knows this computer. */ id: string };
/** The QR code. A link, so that scanning it with the camera app opens Drift as well. */
export const pairingLink = (p: PairingInfo): string =>
  `drift://pair?v=${LINK_PROTOCOL}&a=${encodeURIComponent(p.addresses.join(","))}&p=${p.pin}&c=${p.code}&n=${encodeURIComponent(p.name)}&i=${p.id}`;

export type MobileDevice = { id: string; name: string; level: Level; pairedAt: number; lastSeen: number; online: boolean };
export type MobileAsk = { id: string; name: string; check: string };
export type MobileLog = { at: number; device: string; what: string; task: string; ok: boolean };
export type MobileView = {
  on: boolean;
  /** Listening. `problem`: why not. */
  running: boolean;
  /** `key_lost`: the phones know a key that is gone. `key_open`: others could have read it. `key_place`: no key may lie where this program keeps its files. `key_folder`: the folder for it is not its own. */
  problem: "" | "port" | "secrets" | "failed" | "address" | "key_lost" | "key_open" | "key_place" | "key_folder";
  port: number;
  addresses: string[];
  /** A computer that may be reachable from the internet: it listens on one private address only. "" = the one of the VPN. */
  only?: { chosen: string; from: string[] };
  /** Keep working when the window is closed. */
  background: boolean;
  /** Keep the computer awake while tasks run. */
  awake: boolean;
  devices: MobileDevice[];
  /** Folders the user opened to phones here, besides those tasks have run in. */
  folders: string[];
  /** A QR code on screen, until it is used or too old. */
  pairing: { link: string; until: number } | null;
  /** A phone that scanned it and waits for the user's yes. */
  ask: MobileAsk | null;
  log: MobileLog[];
};
