import { mergeProject, shared, fingerprint } from "../src/renderer/workspace-sync";
import type { MemoryNote } from "../src/shared/memory";
import { expect, it } from "vitest";
import type { TaskView } from "../electron/tasks/service";
import { normalizeSettings } from "../src/shared/task-core";
import { automaticFiles, combineSidebar, groupProjects, portableSettings, projectId, type Source } from "../src/renderer/workspace";
import type { SidebarInput } from "../src/renderer/tasks-sidebar";

const row = (id: string) => ({ id, path: id, name: "App", need: 1, live: 1 });
const pc: Source = { host: "", name: "PC", rows: [row("C:/app")], links: [] };
const linux: Source = { host: "lab", name: "Ubuntu", rows: [row("/app"), row("/app-2")],
  links: ["/app", "/app-2"].map((dir) => ({ local: "C:/app", dir, kind: "git", at: 1 })) };

it("전송한 여러 작업 복사본은 한 프로젝트에 묶고 같은 이름과 경로의 별도 서버는 분리한다", () => {
  const ssh = { ...linux, host: "other", links: [] };
  const groups = groupProjects([pc, linux, ssh]);
  expect(groups.size).toBe(3);
  expect(groups.get("C:/app")).toMatchObject({ name: "App", host: "", need: 3, live: 3 });
  expect(groups.get(projectId(ssh, "/app"))?.host).toBe("other");
  expect(projectId(ssh, "/app")).not.toBe(projectId(linux, "/app"));
});

it("같은 T1도 소유 환경과 검색 본문이 다르다", () => {
  const list = (dir: string, text: string): SidebarInput => ({
    projects: [{ dir, lastAt: 0, roots: [] }], name: () => "App", current: dir, open: "T1",
    writing: false, archived: false, closed: new Set(), all: new Set(), find: "item",
    chats: () => [{ x: { id: "T1", title: text } as TaskView, tone: "ok", status: "", on: false, said: "", line: "", at: 1 }],
    words: (x) => x.title,
  });
  const surfaces = new Map([["", { snapshot: () => list("C:/app", "local item") }]]);
  const tree = combineSidebar(list("/app", "remote item"), [pc, linux], "lab", surfaces);
  expect(tree.projects).toHaveLength(1);
  expect(tree.current).toBe("C:/app");
  expect(tree.owner).toBe("lab");
  expect(tree.chats(tree.current).map((c) => [c.owner, c.x.id, tree.words(c.x)])).toEqual([
    ["", "T1", "PC local item"], ["lab", "T1", "Ubuntu remote item"],
  ]);
});

it("계정·경로·실행 명령은 넘기지 않고 허용 계정 제한과 검수 설정은 유지한다", () => {
  const settings = normalizeSettings({});
  const copy = portableSettings({ name: "App", allowedAccounts: ["local-only"], also: ["C:/private"],
    env: { secret: "not-shared" } as never, policy: { qa: "always", permission: "auto" } }, settings);
  expect(copy.allowedAccounts).toEqual([]);
  expect(copy.policy?.qa).toBe("always");
  expect(copy.policy?.permission).toBe(settings.policy.permission);
  expect(copy).not.toHaveProperty("also");
  expect(copy).not.toHaveProperty("env");
});

it("자동 수신은 삭제·제외·충돌·실행 설정이 섞이면 모두 검토로 넘긴다", () => {
  const result = { ok: true, kind: "folder", staged: "x", into: "app", gone: [], left: [],
    files: [{ path: "readme.md", stand: "changed" }, { path: "same", stand: "same" }] } satisfies Parameters<typeof automaticFiles>[0];
  expect(automaticFiles(result)).toEqual(["readme.md"]);
  expect(automaticFiles({ ...result, gone: ["old"] })).toBeNull();
  expect(automaticFiles({ ...result, left: [".env"] })).toBeNull();
  expect(automaticFiles({ ...result, files: [{ path: "x", stand: "both" }] })).toBeNull();
  expect(automaticFiles({ ...result, files: [{ path: "package.json", stand: "new", influence: true }] })).toBeNull();
});

it("동기화는 바뀐 프로젝트 설정과 새 기억을 가져오고 양쪽에서 고친 기억과 권한은 보존한다", async () => {
  const original: MemoryNote = { id: "pc", text: "original", kind: "rule", at: 1, from: "user" };
  const settings = normalizeSettings({ projects: { local: { name: "App", policy: { permission: "ask" } } } });
  const remote = normalizeSettings({ projects: { remote: { name: "Next", policy: { permission: "cli" } } } });
  const mine = [{ ...original, text: "my edits" }];
  const incoming = [{ ...original, id: "remote", text: "their edits" }, { ...original, id: "new", text: "added" }];
  type Side = Parameters<typeof mergeProject>[0];
  const pc = {
    state: async () => ({ settings }), memory: async () => mine,
    saveSettings: async (s: typeof settings) => Object.assign(settings, s),
    editMemory: async (_dir: string, id: string | null, change: Partial<MemoryNote>) => {
      expect(id).toBeNull();
      mine.push({ ...original, ...change, id: "added" });
      return mine;
    },
  } as unknown as Side;
  const host = { state: async () => ({ settings: remote }), memory: async () => incoming } as unknown as Side;
  const before = { key: "local", here: shared({ name: "App" }), there: shared({ name: "App" }),
    notes: [{ local: "pc", remote: "remote", hash: await fingerprint(original) }] };
  expect(await mergeProject(pc, host, "local", "remote", before, () => false)).toBe(false);
  expect(settings.projects.local?.name).toBe("App");
  expect(await mergeProject(pc, host, "local", "remote", before, () => true)).toBe(false);
  expect(settings.projects.local).toMatchObject({ name: "Next", policy: { permission: "ask" } });
  expect(mine.map(n => n.text)).toEqual(["my edits", "added"]);
  await mergeProject(pc, host, "local", "remote", before, () => true);
  expect(mine).toHaveLength(2);
});
