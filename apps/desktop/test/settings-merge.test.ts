import { describe, expect, it } from "vitest";
import { keepCommands, mergeSettings } from "../src/shared/settings-merge";
import { normalizeSettings, type TaskSettings } from "../src/shared/task-core";

const base = (): TaskSettings => normalizeSettings({ profiles: [{ id: "a", label: "A", agent: "acp", command: "my-agent acp", runtime: { kind: "local" } }, { id: "b", label: "B", agent: "claude", runtime: { kind: "local" } }], roles: { review: "a" }, projects: { "/x": { name: "X" } } });
const with_ = (s: TaskSettings, id: string, part: object): TaskSettings => ({ ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, ...part } : p)) });

describe("settings changed in two places", () => {
  it("keeps what others saved since this one was read", () => {
    const old = base();
    const conn = { id: "ds", label: "DS", api: "anthropic", baseUrl: "https://a.example", auth: "bearer", model: "x" };
    const now = normalizeSettings({ ...with_(old, "a", { model: "m1" }), connections: [conn], projects: { ...old.projects, "/y": { name: "Y" } }, maxParallel: 5 });
    const mine = { ...with_(old, "a", { label: "Mine" }), roles: { ...old.roles, implement: "b" }, policy: { ...old.policy, qa: "off" as const } };
    const r = mergeSettings(now, old, mine);
    expect(r.connections.map((c) => c.id)).toEqual(["ds"]);
    expect(r.profiles.find((p) => p.id === "a")).toMatchObject({ label: "Mine", model: "m1" });
    expect(r.profiles.some((p) => p.connection === "ds")).toBe(true);
    expect(r).toMatchObject({ roles: { review: "a", implement: "b" }, policy: { qa: "off" }, maxParallel: 5, projects: { "/x": { name: "X" }, "/y": { name: "Y" } } });
  });
  it("removes and adds only what was removed and added there", () => {
    const old = base();
    const now = { ...old, profiles: [...old.profiles, { id: "new", label: "N", agent: "claude" as const, runtime: { kind: "local" as const } }] };
    const { review: _r, ...roles } = old.roles;
    const mine = { ...old, roles, profiles: [...old.profiles.filter((p) => p.id !== "b"), { id: "own", label: "O", agent: "codex" as const, runtime: { kind: "local" as const } }], projects: {} };
    const r = mergeSettings(now, old, mine);
    expect(r.profiles.map((p) => p.id)).toEqual(expect.arrayContaining(["a", "new", "own"]));
    expect(r.profiles.some((p) => p.id === "b")).toBe(false);
    expect([r.roles, r.projects]).toEqual([{}, {}]);
  });
  it("clears a command that was cleared, but not for one that is too long", () => {
    const old = base();
    const cmd = (command: string | undefined): string | undefined => {
      const asked = mergeSettings(old, old, with_(old, "a", { command }));
      return keepCommands(asked, normalizeSettings(asked), old).profiles.find((p) => p.id === "a")!.command;
    };
    expect([cmd("other acp"), cmd("x".repeat(1001)), cmd(undefined)]).toEqual(["other acp", "my-agent acp", undefined]);
  });
});

describe("projects and leave to choose an AI", () => {
  const project = (s: TaskSettings, dir: string, part: object | null): TaskSettings => { const projects = { ...s.projects }; if (part) projects[dir] = part; else delete projects[dir]; return { ...s, projects }; };
  it("joins two changes to one project, also inside its server settings", () => {
    const old = project(base(), "/x", { name: "X", env: { dev: "a", copy: ["one"] } });
    const now = project(old, "/x", { name: "New", env: { dev: "a", copy: ["one", "two"] } });
    const mine = project(old, "/x", { name: "X", env: { dev: "b", copy: ["one"] } });
    expect(mergeSettings(now, old, mine).projects["/x"]).toEqual({ name: "New", env: { dev: "b", copy: ["one", "two"] } });
  });
  it("keeps a project removed that another form still had open", () => {
    const old = base();
    expect(mergeSettings(project(old, "/x", null), old, project(old, "/x", { name: "Z" })).projects).not.toHaveProperty("/x");
    expect(mergeSettings(old, old, project(old, "/x", null)).projects).not.toHaveProperty("/x");
    expect(mergeSettings(old, old, project(old, "/new", { name: "N" })).projects["/new"]).toEqual({ name: "N" });
  });
  it("lets no other program run by itself on the leave that was given to the one before", () => {
    const old = with_(base(), "a", { auto: true });
    const a = (s: TaskSettings) => s.profiles.find((p) => p.id === "a")!;
    expect(a(mergeSettings(old, old, with_(old, "a", { command: "other acp" }))).auto).toBeUndefined();
    expect(a(mergeSettings(old, old, with_(old, "a", { label: "B" }))).auto).toBe(true);
    // Leave given on an older picture, while the command changed elsewhere.
    const plainOld = with_(base(), "a", { auto: undefined });
    expect(a(mergeSettings(with_(plainOld, "a", { command: "other acp" }), plainOld, with_(plainOld, "a", { auto: true }))).auto).toBeUndefined();
  });
});
