/**
 * Values for the formulas an AI writes into a spreadsheet, so phones and previews show numbers too.
 * Excel recalculates on opening. Anything this does not know stays without a value; it never guesses.
 */
type Val = number | string;
type Sheet = { name: string; rows: string[][] };

class Unknown extends Error {}
const no = (): never => {
  throw new Unknown();
};

/** Excel's criteria: 5, "A형", ">=10", "<>x". */
function matches(want: Val): (v: Val) => boolean {
  const m = typeof want === "string" ? want.match(/^(<>|>=|<=|=|>|<)(.*)$/s) : null;
  const target = m ? cellValue(m[2]!) : want;
  if (typeof target === "string" && /[*?~]/.test(target)) return no();
  return (v) => compare(m?.[1] ?? "=", v, target);
}
function compare(op: string, a: Val, b: Val): boolean {
  const [x, y] = [a, b].map((v) => (typeof v === "string" ? v.toLowerCase() : v)) as [Val, Val];
  if (op === "=") return x === y;
  if (op === "<>") return x !== y;
  if (typeof x !== typeof y) return false;
  return op === ">" ? x > y : op === "<" ? x < y : op === ">=" ? x >= y : x <= y;
}
function where(args: Val[][]): (i: number) => boolean {
  if (!args.length || args.length % 2) return no();
  const rules = args.flatMap((range, i) => (i % 2 ? [] : [{ range, ok: matches(args[i + 1]!.length === 1 ? args[i + 1]![0]! : no()) }]));
  return (i) => rules.every((r) => r.range.length > i && r.ok(r.range[i]!));
}
const sumWhere = (from: Val[], ok: (i: number) => boolean): number => from.reduce<number>((n, v, i) => (typeof v === "number" && ok(i) ? n + v : n), 0);

const FUNCS: Record<string, (args: Val[][]) => Val> = {
  IF: (a) => (a.length === 3 && a.every((x) => x.length === 1) ? (one(a[0]) ? a[1]![0]! : a[2]![0]!) : no()),
  COUNTIF: (a) => FUNCS.COUNTIFS!(a.length === 2 ? a : no()),
  COUNTIFS: (a) => {
    const ok = where(a);
    return a[0]!.filter((_, i) => ok(i)).length;
  },
  SUMIF: (a) => sumWhere(a[2] ?? a[0]!, where(a.slice(0, 2))),
  SUMIFS: (a) => sumWhere(a[0] ?? no(), where(a.slice(1))),
  SUM: (a) => nums(a).reduce((x, y) => x + y, 0),
  AVERAGE: (a) => (nums(a).length ? nums(a).reduce((x, y) => x + y, 0) / nums(a).length : no()),
  MIN: (a) => (nums(a).length ? Math.min(...nums(a)) : 0),
  MAX: (a) => (nums(a).length ? Math.max(...nums(a)) : 0),
  COUNT: (a) => nums(a).length,
  ABS: (a) => Math.abs(one(a[0])),
  ROUND: (a) => {
    const x = one(a[0]);
    const f = 10 ** (a[1] ? one(a[1]) : 0);
    return (Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9)) / f;
  },
};
const nums = (a: Val[][]): number[] => a.flat().filter((v): v is number => typeof v === "number");
const one = (v: Val[] | undefined): number => (v?.length === 1 ? (v[0] === "" ? 0 : typeof v[0] === "number" ? v[0] : no()) : no());

const colOf = (s: string): number => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Plain text of a cell as Excel would read it. */
export function cellValue(raw: string): Val {
  const s = raw.trim();
  // Excel stores dates as numbers: comparing them as text would be a guess.
  if (/^\d{4}-\d\d-\d\d$/.test(s)) return no();
  if (/^-?\d+(\.\d+)?%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  const n = s.replace(/^(-?\d{1,3})((?:,\d{3})+)(\.\d+)?$/, (m) => m.replace(/,/g, ""));
  return /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(n) ? Number(n) : s;
}

export function evaluator(sheets: Sheet[]): (sheet: number, row: number, col: number) => Val | null {
  const done = new Map<string, Val>();
  const open = new Set<string>();

  function cell(s: number, r: number, c: number): Val {
    const raw = sheets[s]?.rows[r]?.[c] ?? "";
    if (!raw.startsWith("=") || raw.length < 2) return cellValue(raw);
    const key = `${s}:${r}:${c}`;
    const have = done.get(key);
    if (have !== undefined) return have;
    if (open.has(key)) return no();
    open.add(key);
    try {
      const v = parse(raw.slice(1), s);
      done.set(key, v);
      return v;
    } finally {
      open.delete(key);
    }
  }

  function parse(src: string, here: number): Val {
    const tokens = src.match(/"(?:[^"]|"")*"|<>|>=|<=|'(?:[^']|'')+'!|[^\s'!()+\-*/,:%"&<>=^]+!|\$?[A-Za-z]{1,3}\$?\d+(?![\w.(])|[A-Za-z]+(?=\()|\d+(?:\.\d+)?|\S/g) ?? [];
    let i = 0;
    const eat = (t: string): boolean => (tokens[i] === t ? (i++, true) : false);
    const REF = /^\$?([A-Za-z]{1,3})\$?(\d+)$/;

    function range(): Val[] | null {
      let s = here;
      const start = i;
      if (tokens[i]?.endsWith("!")) {
        const name = tokens[i++]!.slice(0, -1).replace(/^'|'$/g, "").replace(/''/g, "'").toLowerCase();
        s = sheets.findIndex((x) => x.name.toLowerCase() === name);
        if (s < 0) return no();
      }
      const a = tokens[i]?.match(REF);
      if (!a) {
        i = start;
        return null;
      }
      i++;
      const [c1, r1] = [colOf(a[1]!), Number(a[2]) - 1];
      if (!eat(":")) return [cell(s, r1, c1)];
      const b = tokens[i++]?.match(REF);
      if (!b) return no();
      const [c2, r2] = [colOf(b[1]!), Number(b[2]) - 1];
      if ((Math.abs(r2 - r1) + 1) * (Math.abs(c2 - c1) + 1) > 200_000) return no();
      const out: Val[] = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.push(cell(s, r, c));
      return out;
    }

    const num = (v: Val): number => (v === "" ? 0 : typeof v === "number" ? v : no());

    function atom(): Val {
      if (eat("(")) {
        const v = expr();
        return eat(")") ? v : no();
      }
      if (eat("-")) return -num(atom());
      if (eat("+")) return atom();
      const t = tokens[i];
      if (t === undefined) return no();
      if (t.startsWith('"')) {
        i++;
        return t.slice(1, -1).replace(/""/g, '"');
      }
      if (/^\d/.test(t)) {
        i++;
        return Number(t);
      }
      const ref = range();
      if (ref) return ref.length === 1 ? ref[0]! : no();
      const f = FUNCS[t.toUpperCase()];
      if (!f || tokens[i + 1] !== "(") return no();
      i += 2;
      const args: Val[][] = [];
      do {
        const at = i;
        const r = range();
        // `A1:A3` is a list, `A1*2` an expression that starts with a cell.
        if (r && (tokens[i] === "," || tokens[i] === ")")) args.push(r);
        else {
          i = at;
          args.push([expr()]);
        }
      } while (eat(","));
      return eat(")") ? f(args) : no();
    }
    function percent(): Val {
      let v = atom();
      while (eat("%")) v = num(v) / 100;
      return v;
    }
    function product(): Val {
      let v = percent();
      for (;;) {
        if (eat("*")) v = num(v) * num(percent());
        else if (eat("/")) {
          const d = num(percent());
          v = d === 0 ? no() : num(v) / d;
        } else return v;
      }
    }
    function sum(): Val {
      let v = product();
      for (;;) {
        if (eat("+")) v = num(v) + num(product());
        else if (eat("-")) v = num(v) - num(product());
        else return v;
      }
    }
    function text(): Val {
      let v = sum();
      while (eat("&")) v = `${v}${sum()}`;
      return v;
    }
    function expr(): Val {
      const v = text();
      const op = tokens[i];
      if (op === undefined || !["=", "<>", ">", "<", ">=", "<="].includes(op)) return v;
      i++;
      return compare(op, v, text()) ? 1 : 0;
    }
    const v = expr();
    return i === tokens.length && (typeof v === "string" || Number.isFinite(v)) ? v : no();
  }

  return (s, r, c) => {
    try {
      return cell(s, r, c);
    } catch (err) {
      if (err instanceof Unknown) return null;
      throw err;
    }
  };
}
