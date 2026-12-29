/** Choosing an AI for new work: what the user reads must be the account the work really runs on. */
import { expect, it } from "vitest";
import { accountName } from "../src/renderer/account-format";
import { aiChoices, profileName } from "../src/renderer/ai-choice";
import { connectAccount, setDefaultAccount } from "../src/shared/account-policy";
import { accountKey, normalizeSettings, type AgentProfile } from "../src/shared/task-core";

const all = () => true;
const none = () => false;
function two() {
  let s = connectAccount(normalizeSettings({}), { agent: "claude" }, { email: "home@example.org" });
  s = connectAccount(s, { agent: "claude", configDir: "/work" }, { email: "work@example.org" });
  return s;
}
const on = (s: ReturnType<typeof two>, dir?: string) => s.profiles.find((p) => p.agent === "claude" && p.configDir === dir && !p.model)!;

it("lists a service once with its accounts, the default one first, and keeps only the user's own profiles apart", () => {
  const s = setDefaultAccount(two(), accountKey({ agent: "claude", configDir: "/work" }));
  const custom: AgentProfile = { ...on(s, "/work"), id: "mine", label: "Careful", model: "opus" };
  const c = aiChoices({ ...s, profiles: [...s.profiles, custom] }, all, none);
  expect(c.services.map((x) => x.name)).toEqual(["Claude Code", "Codex"]);
  expect(c.services[0]!.accounts.map((a) => [a.profileId, a.name, a.isDefault])).toEqual([
    [on(s, "/work").id, "work@example.org", true], [on(s).id, "home@example.org", false],
  ]);
  expect(c.own.map((x) => x.name)).toEqual(["Careful · opus"]);
});

it("does not offer an account the project closed, and says which one is signed out", () => {
  const s = two();
  const c = aiChoices(s, (p) => p.id !== on(s).id, (p) => p.id === on(s, "/work").id);
  expect(c.services[0]!.accounts).toMatchObject([{ profileId: on(s, "/work").id, out: true }]);
});

it("never shows two accounts under the same name", () => {
  const row = (configDir: string | undefined, plan?: string) => ({ agent: "claude" as const, configDir, email: "me@example.org", plan, label: "", preferred: false, allowSwitch: false, priority: 100 });
  for (const plans of [["pro", "max"], ["pro", "pro"], [undefined, undefined]]) {
    const rows = [row(undefined, plans[0]), row("/work", plans[1])];
    expect(new Set(rows.map((a) => accountName(a, rows))).size).toBe(2);
  }
});

it("names an account only where a service has several", () => {
  const s = two();
  expect(profileName(s, on(s, "/work"))).toBe("Claude Code · work@example.org");
  expect(profileName(s, s.profiles.find((p) => p.agent === "codex")!)).toBe("Codex");
});
