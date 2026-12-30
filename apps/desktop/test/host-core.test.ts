import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostCore, type HostCore } from "../electron/host/core";
import type { TasksState } from "../electron/tasks/service";
import { hostWorld, type HostWorld } from "./helpers/host-world";

// The host runs on Linux; a Mac behaves the same here. Windows opens its sessions through the app.
describe.skipIf(process.platform === "win32")("창이 없는 업무", () => {
  let w: HostWorld;
  let core: HostCore;
  beforeEach(async () => {
    w = hostWorld();
    for (const [k, v] of Object.entries(w.env)) vi.stubEnv(k, v);
    core = createHostCore({ dataDir: w.data, workFolder: w.root, locale: () => "ko", send: () => undefined });
    await core.ready();
  });
  afterEach(() => { core.dispose(); w.remove(); vi.unstubAllEnvs(); });
  const task = async (id: string) => ((await core.call("tasks:state")) as TasksState).tasks.find((t) => t.id === id)!;

  it("모의 CLI가 지시를 받아 결과를 내고 다른 세션이 검수해 끝난다", async () => {
    const r = (await core.call("tasks:create", { goal: "made.ts 파일을 만들어 줘", cwd: w.project, requestId: "r1" })) as { id: string };
    expect(r).toMatchObject({ ok: true });
    await expect.poll(async () => (await task(r.id)).status, { timeout: 25_000, interval: 100 }).toBe("done");
    expect(w.given("made.ts 파일을 만들어 줘")).toBeGreaterThan(0);
    expect(w.calls("tool").map((c) => c.text.split(" ")[0])).toEqual(["task_report", "qa_report"]);
    expect(new Set(w.calls("start").map((c) => c.session)).size).toBe(2);
  }, 30_000);
});
