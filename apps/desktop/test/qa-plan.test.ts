import { describe, expect, it } from "vitest";
import { asksForCheck, classify, planQa, type FileChange, type QaInput } from "../src/shared/qa-plan";

const ch = (path: string, removed: string[], added: string[], text?: string): FileChange => ({ path, removed, added, ...(text ? { text } : {}) });
const plan = (changes: FileChange[], extra: Partial<QaInput> = {}) => planQa({ policy: "auto", changes, verify: "passed", ...extra });
const DOM = `const search = document.querySelector("#search");`;

describe("small changes that can break something are checked", () => {
  it.each([
    ["one operator", ch("src/rank.py", ["  if a > b:"], ["  if a >= b:"]), ["func"]],
    ["a statement turned into a comment", ch("src/app.js", ['  search.value = "";'], ["  /* cleared */;"], DOM), ["ui"]],
    ["code switched off by a comment around it", ch("src/a.ts", [], ["/*", "*/"]), ["func"]],
    ["code commented out", ch("src/a.ts", ["  save(x);"], ["  // save(x);"]), ["func"]],
    ["a permission check", ch("src/auth.ts", ["  if (!user.admin) return;"], ["  if (!user) return;"]), ["func"]],
    ["a lint directive", ch("src/a.ts", [], ["// @ts-ignore"]), ["func"]],
    ["indentation in Python", ch("a.py", ["    return x"], ["  return x"]), ["func"]],
    ["a stylesheet value", ch("a.css", ["  display: block;"], ["  display: none;"]), ["ui"]],
    ["a config value", ch("config.json", ['  "retries": 3'], ['  "retries": 0']), ["func"]],
    ["one attribute", ch("index.html", ['<button id="a">Go</button>'], ['<button id="b">Go</button>']), ["ui"]],
  ] as const)("%s", (_n, c, kinds) => {
    expect(plan([c]).kinds).toEqual(kinds);
  });

  it("names the risk of a change, and a changed value with one is checked even when tests passed over it", () => {
    expect(plan([ch("src/auth.ts", ["  if (!user.admin) return;"], ["  if (!user) return;"])]).risks).toContain("access");
    const c = ch("src/session.ts", ["const TOKEN_TTL = 60;"], ["const TOKEN_TTL = 6000;"]);
    expect(plan([c], { tested: ["src/session.ts"] })).toMatchObject({ kinds: ["func"] });
    expect(plan([c], { tested: ["src/session.ts"] }).risks).toContain("secrets");
  });
});

describe("changes that cannot break anything are not", () => {
  it.each([
    ["documents", ch("docs/a.md", ["old"], ["new"]), "docsOnly"],
    ["comments", ch("src/a.ts", ["// old", ""], ["// new", "/**", " * More words.", " */"]), "noBehaviour"],
    ["spacing", ch("src/a.ts", ["if(a){"], ["  if(a){"]), "noBehaviour"],
    ["editor settings", ch(".gitignore", [], ["dist"]), "noBehaviour"],
    ["words on a page", ch("index.html", ["  <h1>Board</h1>"], ["  <h1>Today's board</h1>"]), "textOnly"],
    ["tests that Drift ran", ch("test/a.test.ts", [], ["it('x', () => {})"]), "testsOnly"],
    ["generated files", ch("dist/a.js", ["a"], ["b"]), "noChanges"],
  ])("%s", (_n, c, reason) => {
    expect(plan([c])).toMatchObject({ kinds: [], reason });
  });

  it("a value covered by passing tests, but not one nobody tests", () => {
    const c = ch("src/limits.ts", ["export const MAX = 10;"], ["export const MAX = 20;"]);
    expect(plan([c], { tested: ["src/limits.ts"] })).toMatchObject({ kinds: [], reason: "valuesTested" });
    expect(plan([c]).kinds).toEqual(["func"]);
    expect(plan([c], { tested: ["src/limits.ts"], verify: "skipped" }).kinds).toEqual(["func"]);
  });

  it("the number of lines does not matter", () => {
    const many = Array.from({ length: 400 }, (_, i) => `// line ${i}`);
    expect(plan([ch("src/a.ts", [], many)]).kinds).toEqual([]);
  });
});

describe("which reviewer", () => {
  it("screen code needs one, both when work behind the screen changed too", () => {
    expect(plan([ch("src/app.js", [], ['reset.addEventListener("click", clear);'], DOM)]).kinds).toEqual(["ui"]);
    expect(plan([ch("src/app.js", [], ["const rows = await fetch(url);"], DOM)]).kinds).toEqual(["func", "ui"]);
    expect(plan([ch("src/a.css", [], ["a{}"]), ch("src/calc.ts", [], ["return a + b;"])]).kinds).toEqual(["func", "ui"]);
  });
  it("an unknown difference counts as behaviour", () => {
    expect(classify({ path: "src/a.ts" })).toMatchObject({ weight: "behaviour", kinds: ["func"] });
    // How the folders around its repository are called does not make it generated, or a test.
    for (const under of ["build/lib", "test/lib"]) {
      expect(classify({ path: `${under}/src/a.py`, at: under }).weight).toBe("behaviour");
      expect(classify({ path: `/x/${under}/src/a.py` }).weight).toBe("behaviour");
    }
    expect(plan([{ path: "src/View.tsx" }]).kinds).toEqual(["func", "ui"]);
  });
  it("failing checks bring a functional reviewer whatever changed, also where only risks are looked at", () => {
    const label = [ch("src/label.ts", ['const LABEL = "a";'], ['const LABEL = "b";'])];
    expect(plan(label, { policy: "risk" })).toMatchObject({ kinds: [], reason: "lowRisk" });
    for (const verify of ["failed", "error"] as const) expect(plan(label, { policy: "risk", verify }).kinds).toEqual(["func"]);
    expect(plan([ch("README.md", [], ["x"])], { verify: "failed" })).toMatchObject({ kinds: ["func"], reason: "checksFailed" });
  });
  it("the user's own wish counts, and the policy wins", () => {
    const c = ch("index.html", ["<h1>A</h1>"], ["<h1>B</h1>"]);
    expect(plan([c], { goal: "제목을 바꾸고 화면도 검수해줘" })).toMatchObject({ kinds: ["ui"], reason: "asked" });
    expect(asksForCheck("파일을 확인한 다음 README를 작성해")).toBe(false);
    expect(plan([c], { policy: "always" }).kinds).toEqual(["func", "ui"]);
    expect(plan([ch("a.ts", [], ["x()"])], { policy: "off" })).toMatchObject({ kinds: [], reason: "off" });
  });
});

describe("work that is only looked at where it is risky", () => {
  const risk = (changes: Parameters<typeof planQa>[0]["changes"], more = {}) => planQa({ policy: "risk", verify: "passed", changes, ...more });
  it("reads the whole file when it is not known what changed in it", () => {
    expect(risk([{ path: "users.ts", text: "export const drop = () => db.users.delete();" }]).kinds).toEqual(["func"]);
    expect(risk([{ path: "users.ts", text: "export const a = 1;" }]).reason).toBe("lowRisk");
    expect(risk([{ path: "users.ts" }]).kinds).toEqual(["func"]);
    // Taken out of a file the user had edited already.
    expect(risk([{ path: "users.ts", text: "export const a = 1;", gone: ['if (user.role !== "admin") throw Error("denied");'] }]).risks).toContain("access");
  });
  it("sees a page that signs somebody in, also among documents", () => {
    const added = ['<form action="/login"><input type="password"></form>'];
    expect(risk([{ path: "login.html", added, removed: [] }], { work: "document", code: true }).kinds.length).toBeGreaterThan(0);
    expect(risk([{ path: "guide.html", added: ["<p>Hello</p>"], removed: [] }], { work: "document", code: true }).kinds).toEqual([]);
  });
});
