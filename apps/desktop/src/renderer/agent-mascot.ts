/**
 * Agent mascots: one soft 3D character per CLI (Claude · Codex · Gemini) and
 * small accessories (hat, glasses, bow…) that tell several cards of the same
 * agent apart. Drawn as SVG in a 100×100 box.
 *
 * Every state's face and badge is in the markup, tagged `cr-s-<state>`, so the
 * top-strip crew CSS shows the current one by `data-s` — the same rules the
 * old animal crew used. `cr-s-hi` is a happy face with no badge (hover).
 * Original art: inspired by each product's colour and shape, not its logo.
 */

export type MascotAgent = "claude" | "codex" | "gemini" | "cursor" | "opencode" | "acp";

export type MascotAccessory =
  | ""
  | "beanie"
  | "glasses"
  | "bow"
  | "headphones"
  | "party"
  | "sprout"
  | "crown";

/** Accessory order per agent: card #1 plain, #2 the first one, … */
export const MASCOT_VARIANTS: Record<MascotAgent, MascotAccessory[]> = {
  claude: ["", "beanie", "glasses", "bow", "headphones", "party", "sprout", "crown"],
  codex: ["", "headphones", "beanie", "party", "bow", "crown", "sprout"],
  gemini: ["", "bow", "crown", "glasses", "beanie", "party", "sprout"],
  cursor: ["", "glasses", "party", "beanie", "bow", "crown", "sprout"],
  opencode: ["", "beanie", "glasses", "party", "bow", "crown", "sprout"],
  acp: ["", "bow", "glasses", "party", "beanie", "crown", "sprout"],
};

type Geo = {
  base: string;
  light: string;
  dark: string;
  /** Accessory accent that contrasts with the body. */
  acc: string;
  eye: string;
  glowEyes: boolean;
  /** Eye centre and half gap. */
  ex: number;
  ey: number;
  gap: number;
  /** Where a hat sits (bottom centre) and how big. */
  hx: number;
  hy: number;
  hs: number;
  /** Half head width at eye level (headphones). */
  hw: number;
  blush?: { y: number; gap: number; op: number };
  label: string;
};

const GEO: Record<MascotAgent, Geo> = {
  claude: {
    base: "#e2825e", light: "#ffcdb3", dark: "#b2552f", acc: "#4a86d8",
    eye: "#2a140b", glowEyes: false, ex: 50, ey: 57, gap: 8, hx: 50, hy: 31, hs: 0.95, hw: 33,
    blush: { y: 66, gap: 15, op: 0.4 }, label: "Claude",
  },
  codex: {
    base: "#33c3d8", light: "#b4f6ff", dark: "#11798b", acc: "#ff8a4c",
    eye: "#7ff6ff", glowEyes: true, ex: 50, ey: 56, gap: 9, hx: 50, hy: 30, hs: 1, hw: 35,
    label: "Codex",
  },
  gemini: {
    base: "#9f6df5", light: "#e0ccff", dark: "#5d30b8", acc: "#ffc94a",
    eye: "#21103f", glowEyes: false, ex: 48, ey: 50, gap: 7.1, hx: 48, hy: 26, hs: 0.62, hw: 26,
    blush: { y: 57, gap: 14, op: 0.28 }, label: "Gemini",
  },
  cursor: {
    base: "#8d99a8", light: "#eef3f8", dark: "#4a5563", acc: "#5fd0a0",
    eye: "#161b22", glowEyes: false, ex: 50, ey: 58, gap: 9, hx: 50, hy: 30, hs: 0.95, hw: 33,
    blush: { y: 67, gap: 16, op: 0.25 }, label: "Cursor",
  },
  opencode: {
    base: "#e0b04a", light: "#fff0c4", dark: "#8f6512", acc: "#4a86d8",
    eye: "#2b1d05", glowEyes: false, ex: 50, ey: 58, gap: 9, hx: 50, hy: 30, hs: 0.95, hw: 33,
    blush: { y: 67, gap: 16, op: 0.25 }, label: "OpenCode",
  },
  acp: {
    base: "#6fae8c", light: "#d5f3e2", dark: "#2f6b4c", acc: "#ff8a4c",
    eye: "#0d2418", glowEyes: false, ex: 50, ey: 58, gap: 9, hx: 50, hy: 30, hs: 0.95, hw: 33,
    blush: { y: 67, gap: 16, op: 0.25 }, label: "ACP",
  },
};

/** Claude's body: a round core with ten soft petals (a plush "spark"). */
const SPARK_PATH = (() => {
  const cx = 50, cy = 57, core = 26.5, n = 10, pr = 8.2, pd = 25.5;
  const petals: Array<[number, number]> = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n - Math.PI / 2;
    petals.push([pd * Math.cos(a), pd * Math.sin(a)]);
  }
  const pts: string[] = [];
  const N = 160;
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / N - Math.PI / 2;
    const dx = Math.cos(t), dy = Math.sin(t);
    let r = core;
    for (const [ox, oy] of petals) {
      const b = ox * dx + oy * dy;
      const disc = b * b - (ox * ox + oy * oy - pr * pr);
      if (disc >= 0) r = Math.max(r, b + Math.sqrt(disc));
    }
    pts.push(`${(cx + r * dx).toFixed(1)} ${(cy + r * dy * 0.96).toFixed(1)}`);
  }
  return `M${pts.join("L")}Z`;
})();

let uidSeq = 0;

function defs(u: string, g: Geo): string {
  return `<defs>
<radialGradient id="${u}b" cx="36%" cy="28%" r="78%"><stop offset="0" stop-color="${g.light}"/><stop offset=".42" stop-color="${g.base}"/><stop offset="1" stop-color="${g.dark}"/></radialGradient>
<radialGradient id="${u}h" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<radialGradient id="${u}a" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#000" stop-opacity=".38"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="${u}u" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>
<radialGradient id="${u}t" cx="38%" cy="30%" r="75%"><stop offset="0" stop-color="#ffe0f1"/><stop offset=".45" stop-color="#ff9fd2"/><stop offset="1" stop-color="#d0579a"/></radialGradient>
<filter id="${u}s" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.2"/></filter>
<filter id="${u}g" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>`;
}

function blush(u: string, g: Geo): string {
  if (!g.blush) return "";
  const { y, gap, op } = g.blush;
  return `<g filter="url(#${u}s)" opacity="${op}"><ellipse cx="${g.ex - gap}" cy="${y}" rx="5.5" ry="3.2" fill="#ff6f8e"/><ellipse cx="${g.ex + gap}" cy="${y}" rx="5.5" ry="3.2" fill="#ff6f8e"/></g>`;
}

/** All faces, one per state class; eyes drawn for a half gap of 9, then scaled. */
function faces(u: string, g: Geo): string {
  const c = g.eye;
  const hl = g.glowEyes ? 0 : 0.95;
  const oval = (rx: number, ry: number, hx: number, hy: number, hrx: number, hry: number) =>
    `<ellipse cx="-9" cy="0" rx="${rx}" ry="${ry}" fill="${c}"/><ellipse cx="9" cy="0" rx="${rx}" ry="${ry}" fill="${c}"/>` +
    `<ellipse cx="${-9 + hx}" cy="${hy}" rx="${hrx}" ry="${hry}" fill="#fff" opacity="${hl}"/><ellipse cx="${9 + hx}" cy="${hy}" rx="${hrx}" ry="${hry}" fill="#fff" opacity="${hl}"/>`;
  const line = (d: string) => `<path d="${d}" stroke="${c}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
  const filter = g.glowEyes ? ` filter="url(#${u}g)"` : "";
  return `<g transform="translate(${g.ex} ${g.ey}) scale(${(g.gap / 9).toFixed(3)})"${filter}>
<g class="cr-s-run cr-look cr-tb">${oval(4, 6.2, 1.3, -3.2, 1.5, 2)}</g>
<g class="cr-s-wait">${oval(4.8, 7, 1.5, -3.6, 1.8, 2.3)}</g>
<g class="cr-s-done cr-s-hi">${line("M-13.5 1.5q4.5-6.5 9 0M4.5 1.5q4.5-6.5 9 0")}</g>
<g class="cr-s-err">${line("M-12.5-3.5l7 7M-5.5-3.5l-7 7M5.5-3.5l7 7M12.5-3.5l-7 7")}</g>
<g class="cr-s-idle">${line("M-13.5 0q4.5 4 9 0M4.5 0q4.5 4 9 0")}</g>
</g>`;
}

function badges(): string {
  // Position on the outer group; the crew CSS animates the inner one (a CSS
  // transform would replace an SVG transform attribute on the same element).
  const at = (cls: string, fill: string, inner: string) =>
    `<g class="${cls}" transform="translate(84 15)"><g class="cr-bdg-in"><circle r="10" fill="${fill}" stroke="#0b0d11" stroke-width="2.5"/>${inner}</g></g>`;
  return (
    at("cr-s-wait", "#f0a22a", `<path d="M0-4.6v5M0 4.6v.2" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>`) +
    at("cr-s-done", "#2fb57c", `<path d="M-4.4.3l3 3.2 6-6.5" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`) +
    at("cr-s-err", "#e5484d", `<path d="M-3.6-3.6l7.2 7.2M3.6-3.6l-7.2 7.2" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>`) +
    `<g class="cr-s-idle"><text class="cr-zz cr-tb" x="76" y="22" font-size="15" font-weight="800" fill="#8b95a1" font-family="system-ui,sans-serif">z</text><text class="cr-zz cr-b cr-tb" x="66" y="12" font-size="11" font-weight="800" fill="#8b95a1" font-family="system-ui,sans-serif">z</text></g>`
  );
}

function claudeBody(u: string): string {
  return `<path d="${SPARK_PATH}" fill="url(#${u}b)"/><path d="${SPARK_PATH}" fill="url(#${u}u)"/>
<ellipse cx="39" cy="40" rx="11" ry="7" fill="url(#${u}h)" transform="rotate(-22 39 40)"/>`;
}

const HATS = new Set<MascotAccessory>(["beanie", "party", "crown", "sprout"]);

function codexBody(u: string, g: Geo, hat: boolean): string {
  const head = "M50 26c22 0 32 6 32 28 0 24-10 36-32 36S18 78 18 54c0-22 10-28 32-28z";
  // A hat replaces the antenna (it would poke out behind it).
  const antenna = hat
    ? ""
    : `<path d="M50 27V15" stroke="${g.dark}" stroke-width="3.2" stroke-linecap="round"/>
<circle class="cr-ant" cx="50" cy="12" r="5.2" fill="#7ff6ff" filter="url(#${u}g)"/><circle cx="48.4" cy="10.4" r="1.6" fill="#fff" opacity=".9"/>`;
  return `${antenna}
<rect x="11" y="48" width="10" height="16" rx="5" fill="url(#${u}b)"/><rect x="79" y="48" width="10" height="16" rx="5" fill="url(#${u}b)"/>
<path d="${head}" fill="url(#${u}b)"/><path d="${head}" fill="url(#${u}u)"/>
<rect x="27" y="40" width="46" height="31" rx="13" fill="#13263a"/>
<rect x="27" y="40" width="46" height="31" rx="13" fill="none" stroke="${g.dark}" stroke-width="2" opacity=".55"/>
<path d="M33 45c6-2.6 14-3.4 23-2.4" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".18"/>
<text x="41" y="85" font-size="9" font-weight="800" font-family="Menlo,monospace" fill="${g.dark}" opacity=".7">&gt;_</text>
<ellipse cx="36" cy="33" rx="11" ry="5" fill="url(#${u}h)" transform="rotate(-10 36 33)"/>`;
}

function geminiBody(u: string, g: Geo): string {
  const big = "M48 14c4 0 6 9 10 16 4 6 15 8 22 12 3 2 3 6 0 8-7 4-18 6-22 12-4 7-6 18-10 20-4 1-6-12-10-19-4-6-16-8-22-13-3-2-3-6 0-8 6-5 18-7 22-13 4-7 6-15 10-15z";
  const twin = "M80 60c2 0 3 4 5 7 2 3 7 4 10 6 1 1 1 3 0 4-3 2-8 3-10 6-2 3-3 8-5 9-2 0-3-6-5-9s-7-4-10-6c-1-1-1-3 0-4 3-2 8-3 10-6 2-3 3-7 5-7z";
  return `<path d="${big}" fill="url(#${u}b)"/><path d="${big}" fill="url(#${u}u)"/>
<path d="${twin}" fill="url(#${u}t)"/><circle cx="77.6" cy="73" r="1.3" fill="#3b1240"/><circle cx="82.4" cy="73" r="1.3" fill="#3b1240"/>
<ellipse cx="40" cy="36" rx="9" ry="6" fill="url(#${u}h)" transform="rotate(-25 40 36)"/>
<circle cx="14" cy="22" r="2" fill="${g.light}"/><circle cx="20" cy="14" r="1.2" fill="${g.light}"/>`;
}

/** A soft cube standing on its corner edge. */
function cursorBody(u: string, g: Geo): string {
  const cube = "M46 22q4-2.300 8 0l25 14q5 2.800 5 8.500v23q0 5.700-5 8.500l-25 13q-4 2-8 0l-25-13q-5-2.800-5-8.500v-23q0-5.700 5-8.500z";
  return `<path d="${cube}" fill="url(#${u}b)"/><path d="M20 40q0-2 3-3.500l23-13q4-2 8 0l23 13q3 1.500 3 3.500l-26 11q-4 1.600-8 0z" fill="${g.light}" opacity=".55"/><path d="${cube}" fill="url(#${u}u)"/>
<ellipse cx="37" cy="33" rx="11" ry="4.500" fill="url(#${u}h)" transform="rotate(-27 37 33)"/>`;
}

/** Accessories drawn around (0,0) = where they sit, then placed per agent. */
function accessoryParts(a: MascotAccessory, g: Geo): { back: string; front: string } {
  const hat = (inner: string, s = g.hs) => `<g transform="translate(${g.hx} ${g.hy}) scale(${s})">${inner}</g>`;
  const acc = g.acc;
  switch (a) {
    case "beanie":
      return {
        back: "",
        front: hat(`<path d="M-20 0C-20-19 20-19 20 0z" fill="${acc}"/><path d="M-13-9c3-4 9-6 13-6" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".35" fill="none"/>
<rect x="-22" y="-5" width="44" height="9" rx="4.5" fill="${acc}"/><rect x="-22" y="-5" width="44" height="9" rx="4.5" fill="#000" opacity=".16"/>
<circle cx="0" cy="-19" r="5.5" fill="#fff6ec"/>`),
      };
    case "party":
      return {
        back: "",
        front: hat(`<path d="M-11 2L0-27 11 2z" fill="${acc}"/><path d="M-7.5-7L3.5-11M-4-17l6-2.4" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".8"/>
<circle cx="0" cy="-28" r="4.2" fill="#ff7ab6"/>`),
      };
    case "crown":
      return {
        back: "",
        front: hat(`<path d="M-15 2l-2-17 9 8 8-13 8 13 9-8-2 17z" fill="#ffc83d" stroke="#d99a14" stroke-width="1.6" stroke-linejoin="round"/>
<circle cx="0" cy="-3" r="2.6" fill="#ff5d7a"/><circle cx="-9" cy="-2" r="1.8" fill="#5fb3ff"/><circle cx="9" cy="-2" r="1.8" fill="#5fb3ff"/>`),
      };
    case "sprout":
      return {
        back: "",
        front: hat(`<path d="M0 2V-12" stroke="#3e9a3d" stroke-width="3" stroke-linecap="round"/>
<path d="M0-10c-3-8-12-9-15-6 2 6 9 8 15 6z" fill="#6fcf6a"/><path d="M0-12c3-9 12-10 15-7-2 7-9 9-15 7z" fill="#8fe08a"/>`),
      };
    case "bow": {
      const x = g.hx + 15 * g.hs + 4, y = g.hy + 2;
      return {
        back: "",
        front: `<g transform="translate(${x} ${y}) rotate(18) scale(${Math.max(0.7, g.hs)})">
<path d="M0 0L-13-8c-3 6-3 11 0 16z" fill="#ff7ab6"/><path d="M0 0L13-8c3 6 3 11 0 16z" fill="#ff7ab6"/>
<path d="M0 0L-13-8c-1 3-1 5 0 7z" fill="#fff" opacity=".25"/><circle r="4" fill="#e85a9c"/></g>`,
      };
    }
    case "glasses": {
      const s = g.gap / 9;
      const lens = (x: number) => `<circle cx="${x}" cy="0" r="7.6" fill="#fff" fill-opacity=".12" stroke="#2b2230" stroke-width="2.6"/>`;
      return {
        back: "",
        front: `<g transform="translate(${g.ex} ${g.ey}) scale(${s.toFixed(3)})">${lens(-9.5)}${lens(9.5)}<path d="M-2 -1q2-2 4 0" stroke="#2b2230" stroke-width="2.4" fill="none" stroke-linecap="round"/></g>`,
      };
    }
    case "headphones": {
      const W = g.hw, y = g.ey - 2, top = g.hy - 10;
      return {
        back: `<path d="M${g.ex - W} ${y}C${g.ex - W} ${top} ${g.ex + W} ${top} ${g.ex + W} ${y}" stroke="#2b3240" stroke-width="5" fill="none" stroke-linecap="round"/>`,
        front: `<rect x="${g.ex - W - 6}" y="${y - 8}" width="12" height="18" rx="5.5" fill="${acc}"/><rect x="${g.ex + W - 6}" y="${y - 8}" width="12" height="18" rx="5.5" fill="${acc}"/>
<rect x="${g.ex - W - 3}" y="${y - 5}" width="4" height="12" rx="2" fill="#fff" opacity=".3"/>`,
      };
    }
    default:
      return { back: "", front: "" };
  }
}

/**
 * SVG for an agent's mascot. Put it in an element with class `crew-ch` and
 * `data-s` = run | wait | done | err | idle | hi | calm to pick the face.
 */
export function mascotSvg(agent: MascotAgent, accessory: MascotAccessory = ""): string {
  const g = GEO[agent];
  const u = `am${++uidSeq}`;
  const body = agent === "claude" ? claudeBody(u) : agent === "codex" ? codexBody(u, g, HATS.has(accessory)) : agent === "gemini" ? geminiBody(u, g) : cursorBody(u, g);
  const acc = accessoryParts(accessory, g);
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${defs(u, g)}
<ellipse cx="50" cy="93" rx="30" ry="4.5" fill="url(#${u}a)"/>
<g class="cr-bd">${acc.back}${body}${blush(u, g)}${faces(u, g)}${acc.front}</g>${badges()}</svg>`;
}

export function mascotLabel(agent: MascotAgent): string {
  return GEO[agent].label;
}
