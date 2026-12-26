/**
 * Secrets in what an AI runs, found by where they stand and not by how they look: the value of `--password` is one
 * also when it is "abcd", and `--max-tokens 9000` is none. A command is read as a shell would split it, so each
 * word is known as an option, a value, a header or an address. What was found once is hidden in the same session's
 * later output, too.
 */
import { closed, headersIn, isSecretName, loginsIn, maskSecrets, type Span } from "./task-handoff";

export const HIDDEN = "[hidden]";
type Word = { from: number; to: number; text: string; /** Position in the source of each character of `text`. */ at: number[] };

/** Words and operators of a command line. A quoted text is one word, without its quotes. */
function split(s: string, base: number[]): Array<Word | null> {
  const out: Array<Word | null> = [];
  let w: Word | null = null;
  let quote = "";
  const put = (c: string, i: number): void => {
    w ??= { from: i, to: i, text: "", at: [] };
    w.text += c;
    w.at.push(base[i]!);
    w.to = i + 1;
  };
  const end = (): void => { if (w) out.push(w); w = null; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < s.length && '"\\$`'.includes(s[i + 1]!)) put(s[++i]!, i);
      else put(c, i);
    } else if (c === '"' || c === "'") {
      quote = c;
      w ??= { from: i, to: i, text: "", at: [] };
    } else if (c === "$" && s[i + 1] === "{" && closed(s, i) > 0) {
      // `${NAME:-two words}` is one, whatever stands in it.
      for (const to = closed(s, i); i < to; i++) put(s[i]!, i);
      i--;
    } else if (c === "\\" && s[i + 1] === "\n") i++;
    else if (c === "\\" && i + 1 < s.length) put(s[++i]!, i);
    else if (/[ \t]/.test(c)) end();
    else if (/[\n;|&()]/.test(c)) {
      end();
      if (out.at(-1) !== null || c === "|") out.push(null);
    } else put(c, i);
  }
  end();
  return out;
}

/** Where a program takes a secret that no option's name tells of. `at`: only the part of the value after this sign. */
type Take = { programs: RegExp; flags?: string[]; /** Written together: `-pSECRET`. */ joined?: string[]; after?: string };
const TAKES: Take[] = [
  { programs: /^(?:mysql\w*|mariadb[\w-]*|mysqldump)$/, joined: ["-p"] },
  { programs: /^sshpass$/, flags: ["-p"], joined: ["-p"] },
  { programs: /^(?:curl|http|https|xh|httpie)$/, flags: ["-u", "--user", "--proxy-user", "-U", "-a", "--auth"], joined: ["-u"], after: ":" },
  { programs: /^curl$/, flags: ["-b", "--cookie"], after: "=" },
  { programs: /^wget$/, flags: ["--http-passwd"] },
  { programs: /^redis-cli$/, flags: ["-a"] },
  { programs: /^(?:docker|podman|nerdctl|helm|az|mongosh?|mongodump|mongorestore)$/, flags: ["-p"] },
  { programs: /^smbclient$/, flags: ["-U"], after: "%" },
  { programs: /^openssl$/, flags: ["-passin", "-passout", "-pass"], after: "pass:" },
  { programs: /^openssl$/, flags: ["-k", "-K"] },
  { programs: /^(?:ldap\w+)$/, flags: ["-w"] },
  { programs: /^(?:zip|unzip)$/, flags: ["-P"], joined: ["-P"] },
  { programs: /^7z[a-z]*$/, joined: ["-p"] },
  { programs: /^keytool$/, flags: ["-storepass", "-keypass"] },
  { programs: /^sqlcmd$/, flags: ["-P"], joined: ["-P"] },
];
/** `-p` of these two sub-commands only: elsewhere it is a port, a path or a project. */
const LOGIN = /^(?:docker|podman|nerdctl|helm|az)$/;
/** In a word that is known to be one, a password may hold any sign. */
const LOGIN_WORD = /((?!localhost:\d{2,5}[,;])[^\s/@:]*:)(?!\d{2,5}[?#(])([^\s/@]+)@/y;
const RUNS_TEXT = /^(?:ba|z|da|k)?sh$|^(?:ssh|eval|cmd|pwsh|powershell|watch|timeout|env|su)$/;
const SECRET_HEADER = /^(?:proxy-)?authorization$|^(?:set-)?cookie$|(?:^|[-_])(?:key|token|secret|auth|password|signature)$/i;
/** A name that a variable has: here `*_KEY` and `*_AUTH` are what they say. */
const secretVar = (name: string): boolean => isSecretName(name) || (/(?:key|auth|_pat|_dsn)$/i.test(name) && !/(?:public|pub|primary|foreign|sort|cache|hot|partition|idempotency)_?key$/i.test(name));
/** The value comes from somewhere else: the command does not hold it. Not `$NAME-and-more`, and not a name with a value to fall back on. */
const reference = (v: string): boolean => !v || /^(?:\$[A-Za-z_]\w*$|\$\{\w+(?::?\?[^}]*)?\}$|\$\(|\$$|`|@[\w~-]*[./]|-$|%\w+%$|<[\w ./~-]*>?$|\[hidden\]$)/.test(v);
/** `${NAME:-abcd}`: what is used when there is no NAME. */
const FALLBACK = /^\$\{\w+:?[-=+]/;
const PLAIN_VALUE = /^(?:true|false|null|none|yes|no|on|off)$/i;
/** Whether what stands after this name is a secret. A number may be one of a password, but hardly of a key. */
const holds = (name: string, value: string): boolean =>
  secretVar(name) && !PLAIN_VALUE.test(value) && !(/^\d{1,5}$/.test(value) && !/pass|pwd|secret/i.test(name)) && !(/^(?:old)?pwd$/i.test(name) && /^(?:[/~]|[A-Za-z]:\\)/.test(value));
const secretFlag = (flag: string): boolean => {
  const name = flag.replace(/^-+/, "");
  return name.length > 1 && !/^(?:max|min|num|total|no|with|show|use|prompt|ask|generate)[-_]/i.test(name) && !/(?:stdin|file|path|env|from|dir)$/i.test(name) && (isSecretName(name) || /(?:^|[-_])(?:pass|pw|auth-?key|api-?key)$/i.test(name));
};

/** What a program may print of a header: one cookie of many, or the answer to a digest. */
function learnParts(v: string, values: Set<string>): void {
  values.add(v);
  for (const c of v.split(/;\s*/)) {
    const at = c.indexOf("=");
    if (at > 0 && /^\s*[^\s"']+\s*$/.test(c.slice(0, at))) values.add(c.slice(at + 1).trim().replace(/^(\\*["'])(.*)\1$/, "$2"));
  }
  for (const m of v.matchAll(/(?:^|[\s,])(?:response|c?nonce)\s*=\s*\\*"?([^\s"\\,]+)/gi)) values.add(m[1]!);
}

function find(words: Array<Word | null>, spans: Span[], values: Set<string>, depth: number): void {
  const hide = (w: Word, from = 0, to = w.text.length): void => {
    const v = w.text.slice(from, to);
    const fall = FALLBACK.exec(v);
    if (fall) return v.endsWith("}") ? hide(w, from + fall[0].length, to - 1) : hide(w, from + fall[0].length, to);
    if (reference(v)) return;
    spans.push({ from: w.at[from]!, to: w.at[to - 1]! + 1 });
    values.add(v);
    // `${NAME:-abc}def`: a program gets it without the sign in it, or only what stands after.
    const shut = from > 0 && w.text.slice(0, from).includes("${") ? v.indexOf("}") : -1;
    if (shut >= 0) { values.add(v.slice(0, shut) + v.slice(shut + 1)); values.add(v.slice(shut + 1).replace(/^\W/, "")); }
  };
  let begin = 0;
  for (let i = 0; i <= words.length; i++) {
    if (words[i]) continue;
    const part = words.slice(begin, i) as Word[];
    const feeds = words[i] === null && words[i + 1] !== undefined;
    begin = i + 1;
    if (!part.length) continue;
    let k = 0;
    const assigned = (w: Word, from = 0): boolean => {
      const m = /^([A-Za-z_]\w*)\+?=/.exec(w.text.slice(from));
      if (!m) return false;
      if (holds(m[1]!, w.text.slice(from + m[0].length))) hide(w, from + m[0].length);
      return true;
    };
    while (part[k] && (assigned(part[k]!) || /^(?:sudo|env|export|exec|time|nohup|command|set|declare|npx)$/.test(part[k]!.text))) k++;
    if (!part[k]) continue;
    const program = part[k]!.text.split(/[\\/]/).at(-1)!.replace(/\.exe$/i, "").toLowerCase();
    const rest = part.slice(k + 1);
    const takes = TAKES.filter((x) => x.programs.test(program) && !(LOGIN.test(program) && !rest.some((w) => w.text === "login")));
    /** `user:secret` hides what stands after the sign, and all of it when the sign is missing only where that says so. */
    const take = (w: Word, x: Take, from = 0): void => {
      if (!x.after) return hide(w, from);
      const at = w.text.indexOf(x.after, from);
      if (at >= 0) hide(w, at + x.after.length);
      else if (x.after === "pass:") return;
    };
    rest.forEach((w, n) => {
      const next = rest[n + 1];
      const text = w.text;
      const eq = text.indexOf("=");
      const flag = eq > 0 && text.startsWith("-") ? text.slice(0, eq) : text;
      if (/^--?[A-Za-z]/.test(text)) {
        const own = takes.some((x) => x.flags?.includes(flag));
        if (!own && secretFlag(flag)) {
          if (eq > 0) hide(w, eq + 1);
          else if (next && !/^--?[A-Za-z]/.test(next.text)) hide(next);
        }
        for (const x of takes) {
          if (x.flags?.includes(flag)) { if (eq > 0) take(w, x, eq + 1); else if (next) take(next, x); }
          const j = x.joined?.find((f) => text.startsWith(f) && text.length > f.length && !text.startsWith("--"));
          if (j && !(program.startsWith("mysql") && /^-p(?:rot|ort)/.test(text))) take(w, x, j.length);
        }
        if (/^(?:-H|--header|-e|--env|--build-arg|--set|--set-string|-d|--data(?:-raw|-urlencode|-binary)?|-F|--form)$/.test(flag) && next && eq < 0) pair(next);
        // Written together: `-H"Name: value"`, `--header="Name: value"`.
        else if (/^--(?:header|env|build-arg|set|set-string|data(?:-raw|-urlencode|-binary)?|form)=/.test(text)) pair(w, eq + 1);
        else if (/^-[HedF][^-]/.test(text)) pair(w, 2);
      } else pair(w);
      // Text that is run again: `bash -c "…"`, `ssh host "…"`.
      if (depth < 3 && /\s/.test(text) && RUNS_TEXT.test(program)) find(split(text, w.at.concat(w.at.at(-1)! + 1)), spans, values, depth + 1);
      // An address with who signs in.
      for (const x of loginsIn(text, LOGIN_WORD)) hide(w, x.from, x.to);
      for (const m of text.matchAll(/[?&]([\w.-]+)=([^&#\s]+)/g)) if (secretVar(m[1]!) || /^sig$/i.test(m[1]!)) hide(w, m.index + m[0].length - m[2]!.length, m.index + m[0].length);
    });
    function pair(w: Word, from = 0): void {
      const text = w.text.slice(from);
      const header = /^([\w-]+):\s*(\S.*)$/s.exec(text);
      if (header && SECRET_HEADER.test(header[1]!)) {
        const at = w.text.length - header[2]!.length;
        // The scheme is worth knowing, the rest is the secret.
        const scheme = /^(?:Bearer|Basic|Digest|token|ApiKey)\s+/i.exec(header[2]!)?.[0].length ?? 0;
        hide(w, at + scheme);
        return learnParts(w.text.slice(at + scheme), values);
      }
      // `http.extraHeader=Name: value`
      if (/^[\w.-]+=[\w-]+:\s*\S/.test(text) && SECRET_HEADER.test(/=([\w-]+):/.exec(text)![1]!)) return pair(w, from + text.indexOf("=") + 1);
      if (assigned(w, from)) return;
      const field = /^([\w.-]+)=(.+)$/s.exec(text);
      if (field && holds(field[1]!.split(".").at(-1)!, field[2]!)) return hide(w, from + field[1]!.length + 1);
      // A value in quotes goes on to the closing one, whatever is in it.
      for (const m of text.matchAll(/(?:^|[&{,\s])["']?([\w.-]+)["']?\s*[=:]\s*(?:"((?:[^"\\]|\\.)*)|'([^']*)|([^"'&,}\s]+))/g)) {
        const value = m[2] ?? m[3] ?? m[4] ?? "";
        if (value && holds(m[1]!.split(".").at(-1)!, value)) hide(w, from + m.index + m[0].length - value.length, from + m.index + m[0].length);
      }
    }
    // echo SECRET | docker login --password-stdin
    if (feeds && /^(?:echo|printf|print)$/.test(program)) {
      const to = words.slice(i + 1, (words.indexOf(null, i + 1) + words.length + 1) % (words.length + 1) || undefined) as Array<Word | null>;
      if (to.some((w) => w && (/pass(?:word)?-stdin$|^--(?:with-token|token-stdin)$/.test(w.text) || w.text === "chpasswd" || w.text === "-S"))) for (const w of rest) if (!/^-|^%s(?:\\n)?$/.test(w.text)) hide(w);
    }
  }
}

/** Spans of a command that hold a secret, and the secrets. */
export function secretsOf(command: string): { spans: Span[]; values: string[] } {
  // Learned from and shown: the same command is asked for twice in a row.
  if (lately?.command !== command) lately = { command, found: readCommand(command) };
  return lately.found;
}
let lately: { command: string; found: { spans: Span[]; values: string[] } } | null = null;
function readCommand(command: string): { spans: Span[]; values: string[] } {
  const spans: Span[] = [];
  const values = new Set<string>();
  // A text of many pages is a document that is written, not a command: patterns are enough for it.
  if (command.length <= 20_000) find(split(command, Array.from({ length: command.length + 1 }, (_, i) => i)), spans, values, 0);
  for (const x of headersIn(command)) {
    spans.push(x);
    const v = command.slice(x.from, x.to);
    learnParts(v, values);
  }
  return { spans: spans.sort((a, b) => a.from - b.from), values: [...values] };
}

/** A command as it may be shown and kept. Also what only looks like a secret is hidden. */
export function maskCommand(command: string): string {
  let out = "";
  let at = 0;
  for (const s of secretsOf(command).spans) {
    if (s.to <= at) continue;
    out += command.slice(at, Math.max(at, s.from)) + HIDDEN;
    at = s.to;
  }
  return maskSecrets(out + command.slice(at));
}

/** Data with names: what stands under the name of a secret is hidden whatever it looks like. */
export function maskData(v: unknown, name = "", depth = 0): unknown {
  if (typeof v === "string") {
    if (name && (secretVar(name) || SECRET_HEADER.test(name)) && !reference(v) && !PLAIN_VALUE.test(v) && !(secretVar(name) && !holds(name, v))) return HIDDEN;
    return /^(?:command|cmd|script)$/i.test(name) ? maskCommand(v) : maskSecrets(v);
  }
  if (!v || typeof v !== "object" || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => maskData(x, typeof x === "string" ? name : "", depth + 1));
  const o = v as Record<string, unknown>;
  // [{ name: "Authorization", value: "…" }]
  const called = ["name", "key", "header"].map((k) => o[k]).find((x): x is string => typeof x === "string");
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, maskData(x, k === "value" && called ? called : k, depth + 1)]));
}

/**
 * Values that turned out to be secrets, for the texts that come after: a program may print what it was given.
 * An everyday word is not kept: hiding it everywhere would tell more than it hides.
 */
export class KnownSecrets {
  private values = new Set<string>();
  learn(command: string): void {
    for (const v of secretsOf(command).values) this.add(v);
  }
  add(v: string): void {
    if (v.length < 6 || v.length > 4096 || (v.length < 12 && /^[a-z]+$/i.test(v))) return;
    this.values.delete(v);
    this.values.add(v);
    if (this.values.size > 200) this.values.delete(this.values.values().next().value!);
  }
  hide(s: string): string {
    for (const v of this.values) if (s.includes(v)) s = s.split(v).join(HIDDEN);
    return s;
  }
}
