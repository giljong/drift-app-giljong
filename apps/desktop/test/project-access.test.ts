import { it, expect } from "vitest";
import { accountKey, normalizeSettings, type AgentProfile } from "../src/shared/task-core";
import { identity, nextAllowed, permitted } from "../src/shared/project-access";

const personal: AgentProfile = { id: "personal", label: "개인", agent: "claude", runtime: { kind: "local" }, configDir: "개인 폴더" };
const office: AgentProfile = { ...personal, id: "office", label: "회사", configDir: "회사 폴더" };
const alt: AgentProfile = { ...office, id: "second", model: "other" };
const seed = () => normalizeSettings({ profiles: [personal, office, alt], aiAccounts: [{ ...office, allowSwitch: true }], policy: { handoff: "auto" } });

it("한도일 때만 허용한 계정으로 인계하고 다른 프로필로 순환하지 않는다", () => {
  const s = seed();
  const next = (limit: boolean, attempts: string[]) => nextAllowed(s, "/a", personal, {}, 1, () => true, new Set(attempts), limit);
  expect(next(true, [])?.profile.id).toBe(office.id);
  expect(next(false, [])).toBeUndefined();
  expect(next(true, [accountKey(office)])).toBeUndefined();
  expect(nextAllowed(s, "/a", personal, {}, 1, () => false, new Set(), true)).toBeUndefined();
});

it("기존 인계 목록을 복원하되 계정에서 해제하면 프로필 목록으로 우회하지 않는다", () => {
  const legacy = normalizeSettings({ profiles: [personal, office], handoffTo: [office.id], policy: { handoff: "auto" } });
  expect(nextAllowed(legacy, "/a", personal, {}, 1, () => true, new Set(), true)?.profile.id).toBe(office.id);
  const disabled = normalizeSettings({ ...legacy, aiAccounts: legacy.aiAccounts!.map(a => ({ ...a, allowSwitch: false })) });
  expect(nextAllowed(disabled, "/a", personal, {}, 1, () => true, new Set(), true)).toBeUndefined();
});

it("프로젝트별 허용 범위는 복원 후 연결 폴더와 새 프로필에도 적용된다", () => {
  const s = seed();
  const restored = normalizeSettings({ ...s, projects: { "/a": { also: ["/b"], allowedAccounts: [identity(s, personal)], transfer: "account" } } });
  expect(permitted(restored, "/a", personal)).toBe(true);
  expect(permitted(restored, "/b", alt)).toBe(false);
  expect(permitted(restored, "/other", office)).toBe(true);
  expect(nextAllowed(restored, "/a", personal, {}, 1, () => true, new Set(), true)).toBeUndefined();
});
