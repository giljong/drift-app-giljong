import { describe, expect, it } from "vitest";
import {
  accountSuccessor, allowSwitchTo, connectAccount, defaultAccount, disconnectAccount, moveSwitchTarget, noteIdentity, renameAccount, setDefaultAccount, setSwitch, switchOn, switchTargets,
} from "../src/shared/account-policy";
import { nextAllowed } from "../src/shared/project-access";
import { accountKey, aiAccountsOf, normalizeSettings, type AgentProfile, type TaskSettings } from "../src/shared/task-core";

const key = (configDir?: string, agent: "claude" | "codex" = "claude") => accountKey({ agent, configDir });
const [A, B, C] = [key(), key("/b"), key("/c")];
/** As it is written to the disk and read again. */
const kept = (s: TaskSettings): TaskSettings => normalizeSettings(JSON.parse(JSON.stringify(s)));
let n = 0;
const id = () => `p-${++n}`;
/** The CLI's own account and others, connected one after the other. */
function connected(...dirs: string[]): TaskSettings {
  let s = connectAccount(normalizeSettings({}), { agent: "claude" }, { email: "a@example.com", plan: "pro" }, id);
  for (const d of dirs) s = connectAccount(s, { agent: "claude", configDir: d }, { email: `${d.slice(1)}@example.com`, plan: "max" }, id);
  return kept(s);
}
const on = (s: TaskSettings, k: string): AgentProfile[] => s.profiles.filter((p) => !p.connection && accountKey(p) === k);
const next = (s: TaskSettings, from: AgentProfile, mode: "wait" | "ask" | "auto" = "wait", dir = "/p", use = {}) =>
  nextAllowed(s, dir, from, use, 1, () => true, new Set([accountKey(from)]), true, mode)?.profile;

describe("connecting accounts", () => {
  it("makes one profile per account however often it is connected, without the address in its name", () => {
    const s = connected("/b", "/b", "/c");
    expect(aiAccountsOf(s).filter((a) => a.agent === "claude").map(accountKey)).toEqual([A, B, C]);
    expect([A, B, C].map((k) => on(s, k).length)).toEqual([1, 1, 1]);
    expect(new Set(s.profiles.map((p) => p.label)).size).toBe(s.profiles.length);
    expect(JSON.stringify(s.profiles)).not.toContain("@");
    // A second account takes no work by itself.
    expect(on(s, B)[0]!.auto).toBe(false);
    expect(accountKey(defaultAccount(s, "claude"))).toBe(A);
    expect(switchOn(s, "claude")).toBe(false);
  });

  it("makes the first connected account the default when nobody ever used the CLI's own folder", () => {
    const s = kept(connectAccount(normalizeSettings({}), { agent: "claude", configDir: "/b" }, {}, id));
    expect(accountKey(defaultAccount(s, "claude"))).toBe(B);
    expect(accountKey(s.profiles.find((p) => p.id === s.defaultProfileId)!)).toBe(B);
  });

  it("starts new work on the first account of all, whichever service it is, and leaves it there after that", () => {
    const codex = kept(connectAccount(normalizeSettings({}), { agent: "codex" }, { email: "x@example.com" }, id));
    expect(codex.defaultProfileId).toBe("codex");
    expect(connectAccount(codex, { agent: "claude" }, { email: "a@example.com" }, id).defaultProfileId).toBe("codex");
    expect(connectAccount(connected(), { agent: "codex" }, {}, id).defaultProfileId).toBe("claude");
  });

  it("keeps the same object when a check brings nothing new, and drops the plan of the person before", () => {
    const s = connected("/b");
    expect(noteIdentity(s, B, { email: "b@example.com", plan: "max" })).toBe(s);
    const other = noteIdentity(s, B, { email: "new@example.com" });
    expect(aiAccountsOf(other).find((a) => accountKey(a) === B)).toMatchObject({ email: "new@example.com" });
    expect(aiAccountsOf(other).find((a) => accountKey(a) === B)!.plan).toBeUndefined();
  });

  it("calls the profile Drift made like the account, and leaves one the user named alone", () => {
    const s = connected("/b");
    const mine = { ...on(s, B)[0]!, id: "mine", label: "리뷰용", model: "opus" };
    const r = renameAccount({ ...s, profiles: [...s.profiles, mine] }, B, " 업무 계정 ");
    expect(on(r, B).map((p) => p.label)).toEqual(["Claude Code · 업무 계정", "리뷰용"]);
  });
});

describe("the default account", () => {
  it("moves new work and automatic choice to it, and back, with the model where the account has it", () => {
    const s = connected("/b");
    const opusA: AgentProfile = { id: "opus-a", label: "Opus", agent: "claude", model: "opus", runtime: { kind: "local" } };
    const start = { ...s, profiles: [...s.profiles, opusA, { ...opusA, id: "opus-b", configDir: "/b" }], roles: { lead: "opus-a", review: "claude" } };
    const moved = kept(setDefaultAccount(start, B, id));
    expect(accountKey(defaultAccount(moved, "claude"))).toBe(B);
    expect(moved.roles).toEqual({ lead: "opus-b", review: "claude" });
    expect(accountKey(moved.profiles.find((p) => p.id === moved.defaultProfileId)!)).toBe(B);
    expect([A, B].map((k) => on(moved, k).find((p) => !p.model)!.auto)).toEqual([false, undefined]);
    const back = kept(setDefaultAccount(moved, A, id));
    expect(back.defaultProfileId).toBe("claude");
    expect(back.roles.lead).toBe("opus-a");
    expect([A, B].map((k) => on(back, k).find((p) => !p.model)!.auto)).toEqual([undefined, false]);
  });

  it("does not take over new work that another service does", () => {
    const s = setDefaultAccount({ ...connected("/b"), defaultProfileId: "codex" }, B, id);
    expect(s.defaultProfileId).toBe("codex");
    expect(accountKey(defaultAccount(s, "claude"))).toBe(B);
  });
});

describe("switching accounts at a limit", () => {
  it("goes on where the user switched it on, in that order, although tasks wait at a limit by default", () => {
    const s = kept(setSwitch(connected("/b", "/c"), "claude", true, id));
    expect(s.policy.handoff).toBe("wait");
    const from = on(s, A)[0]!;
    expect(accountKey(next(s, from)!)).toBe(B);
    expect(accountKey(next(s, from, "wait", "/p", { [B]: { at: 0, limitedUntil: 9 } })!)).toBe(C);
    const swapped = kept(moveSwitchTarget(s, C, -1));
    expect(switchTargets(swapped, "claude").map(accountKey)).toEqual([C, B]);
    expect(accountKey(next(swapped, from)!)).toBe(C);
    // Back to the default account once that one can work again.
    expect(accountKey(next(s, on(s, B)[0]!)!)).toBe(A);
    expect(next(kept(allowSwitchTo(allowSwitchTo(s, B, false), C, false)), from)).toBeUndefined();
  });

  it.each([
    ["the switch is off", (s: TaskSettings) => setSwitch(s, "claude", false), "auto"],
    ["the project allows only the first account", (s: TaskSettings) => ({ ...s, projects: { "/p": { allowedAccounts: [A] } } }), "wait"],
    ["the project stops at a limit", (s: TaskSettings) => ({ ...s, policy: { ...s.policy, handoff: "ask" as const }, projects: { "/p": { policy: { handoff: "ask" as const } } } }), "ask"],
    ["the task stops at a limit", (s: TaskSettings) => s, "ask"],
    ["the account is billed for what it uses", (s: TaskSettings) => noteIdentity(s, B, { metered: true }), "wait"],
  ] as const)("does not switch when %s", (_why, change, mode) => {
    const s = kept(change(setSwitch({ ...connected("/b"), handoffTo: [] }, "claude", true, id)));
    // The list of other AIs is no way around it either.
    const listed = { ...s, handoffTo: on(s, B).map((p) => p.id) };
    expect(next(listed, on(s, A)[0]!, mode)).toBeUndefined();
  });

  it("switches for a user whose general rule is to stop, since the switch is the later and closer choice", () => {
    const s = setSwitch({ ...connected("/b"), policy: { ...connected().policy, handoff: "ask" } }, "claude", true, id);
    expect(accountKey(next(s, on(s, A)[0]!, "ask")!)).toBe(B);
  });

  it("never brings in another service unless the user handed work over to it", () => {
    const codex = connectAccount(connected("/b"), { agent: "codex" }, {}, id);
    const s = kept({ ...setSwitch(codex, "claude", true, id), handoffTo: ["codex"], aiAccounts: aiAccountsOf(codex).map((a) => ({ ...a, allowSwitch: a.agent === "codex" })) });
    const out = { [B]: { at: 0, limitedUntil: 9 } };
    expect(next(s, on(s, A)[0]!, "wait", "/p", out)).toBeUndefined();
    expect(next(s, on(s, A)[0]!, "auto", "/p", out)?.id).toBe("codex");
  });

  it("offers no account that is billed for what it uses, and keeps a new one out until it is allowed", () => {
    const s = noteIdentity(connected("/b", "/c"), C, { metered: true });
    const started = setSwitch(s, "claude", true, id);
    expect(switchTargets(started, "claude").map(accountKey)).toEqual([B]);
    expect(allowSwitchTo(started, C, true, id)).toBe(started);
    const later = kept(connectAccount(started, { agent: "claude", configDir: "/d" }, {}, id));
    expect(switchTargets(later, "claude").map(accountKey)).toEqual([B]);
  });

  it("prefers the profile with the model of the work, else one that leaves the model open", () => {
    const s = setSwitch(connected("/b"), "claude", true, id);
    const own: AgentProfile = { ...on(s, B)[0]!, id: "haiku", model: "haiku" };
    const all = { ...s, profiles: [own, ...s.profiles] };
    const go = (model?: string) => accountSuccessor(all, { ...on(s, A)[0]!, model }, {}, 1, () => true, new Set())!;
    expect(go("haiku").id).toBe("haiku");
    expect(go("opus").model).toBeUndefined();
  });

  it("shows what settings from before the switch really do, and changes nothing by reading them", () => {
    const old = { profiles: [{ id: "b", label: "b", agent: "claude", configDir: "/b", runtime: { kind: "local" } }], aiAccounts: [{ agent: "claude", configDir: "/b", allowSwitch: true }] };
    expect(switchOn(normalizeSettings({ ...old, defaultProfileId: "claude", policy: { handoff: "auto" } }), "claude")).toBe(true);
    const waiting = normalizeSettings({ ...old, defaultProfileId: "claude" });
    expect(switchOn(waiting, "claude")).toBe(false);
    expect(waiting.accountSwitch).toBeUndefined();
    expect(next(waiting, on(waiting, A)[0]!)).toBeUndefined();
  });
});

describe("disconnecting an account", () => {
  it("hands its places to the account that stays, so nothing names a profile that is gone", () => {
    let s = connected("/b", "/c");
    s = setSwitch(setDefaultAccount(s, B, id), "claude", true, id);
    const [b] = on(s, B);
    s = { ...s, roles: { ...s.roles, review: b!.id }, handoffTo: [b!.id, "codex"], projects: { "/p": { roles: { lead: b!.id }, worktree: true } } };
    const left = disconnectAccount(s, B, id);
    expect(aiAccountsOf(left).map(accountKey)).not.toContain(B);
    expect(JSON.stringify(left)).not.toContain(b!.id);
    expect(accountKey(defaultAccount(left, "claude"))).toBe(A);
    expect(left.projects["/p"]).toEqual({ roles: { lead: "claude" }, worktree: true });
    expect(left.handoffTo).toEqual(["codex"]);
    expect(switchTargets(left, "claude").map(accountKey)).toEqual([C]);
    expect(kept(left)).toEqual(left);
  });

  it("keeps the CLI's own folder but forgets who used it", () => {
    const left = kept(disconnectAccount(connected("/b"), A, id));
    expect(aiAccountsOf(left).find((a) => accountKey(a) === A)).toEqual({ agent: "claude", label: "", preferred: false, allowSwitch: false, priority: 100 });
    expect(accountKey(defaultAccount(left, "claude"))).toBe(B);
    expect(left.profiles.some((p) => p.id === "claude")).toBe(true);
  });
});
